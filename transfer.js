// Moves files over an open data channel.
//
// The receiver drives: it asks for one file at a time from a given offset, so a
// broken transfer carries on where it stopped. Files travel in 1 MB pieces.
// Both sides hash every piece (SHA-256), and the hash over those hashes has to
// match before a file counts as received.

import { openStore, readNote, writeNote } from './store.js';

export const PIECE = 1048576;
const CHUNK = 65536;
const BUFFER_HIGH = 2 * 1048576, BUFFER_LOW = 524288;
const LANES = 8;                           // connections used at once, the first included
const WINDOW = 48 * 1048576;               // sent but not yet written to storage at the far end
const PROTOCOL = 1;
const SILENCE = 30000;                     // no news for this long mid-file counts as a lost connection
const MAX_FILES = 20000, MAX_LIST = 8 * 1048576, MAX_SIZE = 2 ** 50;

const sha = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
async function rootHash(hashes) {
  const all = new Uint8Array(hashes.length * 32);
  hashes.forEach((h, i) => all.set(h, i * 32));
  return hex(await sha(all));
}
// Hashes the part of a file that is already across, piece by piece.
async function hashUpTo(blob, end, alive, tick = () => {}) {
  const out = [];
  for (let at = 0; at < end; at += PIECE) {
    if (!alive()) return out;
    if (at % (64 * PIECE) === 0) tick();
    out.push(await sha(await blob.slice(at, Math.min(at + PIECE, end)).arrayBuffer()));
  }
  return out;
}

// ---- names. A sender chooses them, so the receiver cleans them: no folder
// tricks, and no invisible characters that make "exe.jpg" out of "gpj.exe".
export function cleanPath(path) {
  const parts = String(path).split(/[\\/]+/)
    .map(p => p.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim())
    .filter(p => p && p !== '.' && p !== '..')
    .map(p => (p.length > 180 ? p.slice(0, 140) + '\u2026' + p.slice(-39) : p));
  return parts.join('/') || 'file';
}
export const baseName = path => path.split('/').pop();

// Files that can run code when opened, going by the name, as the system that opens them does.
// The name says nothing about whether a file is safe; it only tells when to be careful.
const RUNS = new RegExp('\\.(' + ('exe|msi|msix|msixbundle|appx|appxbundle|appinstaller|application|bat|cmd|com|scr|pif|cpl|dll|sys|gadget|hta|jar|jnlp|js|jse|lnk|msc|ps1|psm1|reg|sct|vb|vbe|vbs|ws|wsf|wsh|xll'
  + '|apk|apkm|apks|xapk|aab|ipa|app|dmg|pkg|mpkg|command|workflow|scpt|terminal|mobileconfig|sh|bash|zsh|csh|run|desktop|deb|rpm|appimage|flatpakref|snap|py|pyw|iso|img|vhd|vhdx'
  + '|docm|dotm|xlsm|xltm|xlam|pptm|potm|ppsm|ppam') + ')[. ]*$', 'i');
export const isProgram = path => RUNS.test(path) || /\.app\//i.test(path);

// Two files may share a name once cleaned; inside one zip or folder they may not.
export function uniquePaths(paths) {
  const seen = new Set();
  return paths.map(path => {
    let out = path;
    for (let n = 2; seen.has(out.toLowerCase()); n++) {
      const cut = path.lastIndexOf('/') + 1, dot = path.lastIndexOf('.');
      out = dot > cut ? `${path.slice(0, dot)} (${n})${path.slice(dot)}` : `${path} (${n})`;
    }
    seen.add(out.toLowerCase());
    return out;
  });
}

export function readManifest(text) {
  const m = JSON.parse(text);
  if (!/^[0-9a-f]{16}$/.test(m.id) || !Array.isArray(m.files) || !m.files.length || m.files.length > MAX_FILES) throw new Error('bad list');
  const files = m.files.map(f => {
    if (!Number.isSafeInteger(f.size) || f.size < 0 || f.size > MAX_SIZE) throw new Error('bad list');
    return {
      path: cleanPath(f.path), size: f.size,
      type: /^[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(f.type) ? f.type : '',
      mtime: Number.isFinite(f.mtime) ? f.mtime : 0,
    };
  });
  uniquePaths(files.map(f => f.path)).forEach((p, i) => { files[i].path = p; });
  return { id: m.id, files, total: files.reduce((n, f) => n + f.size, 0) };
}

// items: [{ file: File, path }]. The id depends only on what is being sent, so
// picking the same files again after a reload continues the same transfer.
export async function describe(items) {
  const files = items.map(({ file, path }) => ({ path, size: file.size, type: file.type || '', mtime: file.lastModified || 0 }));
  const id = hex(await sha(new TextEncoder().encode(JSON.stringify(files)))).slice(0, 16);
  return { id, files, total: files.reduce((n, f) => n + f.size, 0) };
}

// ---- shared by both ends
//
// A browser connection slows down sharply whenever the radio drops a packet,
// so on a phone's hotspot one connection uses only a small part of the link.
// Files therefore travel over several at once ("lanes"). The first carries the
// messages; every lane carries pieces, each announced by its number.
class Lane {
  constructor(dc, pc = null) { this.dc = dc; this.pc = pc; this.wake = null; this.reset(); }
  reset() { this.held = []; this.busy = false; this.piece = null; this.fill = 0; this.n = -1; }
  get open() { return this.dc.readyState === 'open'; }
}

class End {
  constructor(dc, onChange, links) {
    this.dc = dc; this.onChange = onChange; this.links = links; this.over = false; this.device = '';
    this.lanes = [new Lane(dc)]; this.pcs = [];
    dc.bufferedAmountLowThreshold = BUFFER_LOW;
    dc.onmessage = e => { this.heard = Date.now(); if (!this.over) this.receive(e.data, this.lanes[0]); };
    dc.onclose = () => this.end('lost');
    this.guard = setInterval(() => {
      if ((this.state === 'sending' || this.state === 'receiving') && Date.now() - this.heard > SILENCE) this.end('lost');
    }, 5000);
  }
  say(msg) { if (this.dc.readyState === 'open') this.dc.send(JSON.stringify(msg)); }
  set(state, extra) { Object.assign(this, extra); this.state = state; this.heard = Date.now(); this.onChange(this); }
  addLane(dc, pc) {
    if (this.over) return pc.close();
    const lane = new Lane(dc, pc);
    this.lanes.push(lane);
    dc.bufferedAmountLowThreshold = BUFFER_LOW;
    dc.onmessage = e => { this.heard = Date.now(); if (!this.over) this.data(e.data, lane); };
    const gone = () => {
      if (!this.lanes.includes(lane)) return;
      this.lanes = this.lanes.filter(l => l !== lane);
      if (!this.over) this.laneLost(lane);
      pc.close();
    };
    dc.onclose = gone;
    // A silent lane holds up the pieces behind it, so give it a few seconds, not the browser's half minute.
    let quiet;
    pc.addEventListener('connectionstatechange', () => {
      clearTimeout(quiet);
      if (pc.connectionState === 'failed') gone();
      else if (pc.connectionState === 'disconnected') quiet = setTimeout(gone, 5000);
    });
    return lane;
  }
  wakeAll() { for (const l of this.lanes) if (l.wake) l.wake(); }
  // Every way a transfer can finish goes through here, once.
  end(state, extra) {
    if (this.over) return;
    this.over = true;
    clearInterval(this.guard);
    this.wakeAll();
    setTimeout(() => { for (const pc of this.pcs) pc.close(); }, 500);
    this.set(state, extra);
  }
  stop() { this.say({ t: 'stop' }); this.end('stopped', { byMe: true }); setTimeout(() => this.dc.close(), 300); }
}

// ---- sender. States: greeting, asking, sending, then done, declined, stopped, lost or failed.
export class Outgoing extends End {
  constructor(dc, manifest, items, device, onChange, links = null) {
    super(dc, onChange, links);
    this.manifest = manifest; this.items = items;
    this.sent = 0;                         // bytes the other end has stored
    this.base = 0; this.skipped = []; this.prints = []; this.offers = new Map(); this.run = null; this.spare = LANES;
    this.set('greeting');
    const hello = () => {
      this.say({ t: 'hi', v: PROTOCOL, device, lanes: links ? LANES : 1 });
      const text = JSON.stringify(manifest), STEP = 16000;
      for (let i = 0; i < text.length; i += STEP) this.say({ t: 'list', part: text.slice(i, i + STEP), last: i + STEP >= text.length });
    };
    if (dc.readyState === 'open') hello(); else dc.addEventListener('open', hello, { once: true });
  }
  get total() { return this.manifest.total; }

  data() { /* nothing but pieces travels on the other lanes, and only outwards */ }
  receive(data) {
    let m;
    try { m = Object(JSON.parse(data)); } catch { return; }
    if (m.t === 'hi') {
      if (m.v !== PROTOCOL) return this.end('failed', { reason: 'version' });
      this.set('asking', { device: String(m.device || '').slice(0, 40) });
      this.numbered = m.lanes > 0;         // an older Beam takes one lane and pieces in order
      if (this.links && m.lanes > 1) for (let k = 1; k < Math.min(LANES, m.lanes); k++) this.openLane();
    } else if (m.t === 'laned') {
      const link = this.offers.get(m.k);
      this.offers.delete(m.k);
      if (link) this.links.take(link, String(m.code)).catch(() => link.pc.close());
    } else if (m.t === 'get') {
      const item = this.items[m.i];
      if (!item || !Number.isSafeInteger(m.offset) || m.offset < 0 || m.offset > item.file.size || m.offset % PIECE) return;
      this.base = Number(m.before) || 0;
      this.stream(m.i, m.offset, m.g).catch(err => this.end('failed', { reason: 'other', detail: String(err.message || err) }));
    } else if (m.t === 'ack') {
      this.acked = m.offset; this.sent = this.base + m.offset;
      this.wakeAll();
      this.onChange(this);
    } else if (m.t === 'done') { this.sent = this.total; this.end('done'); }
    else if (m.t === 'no') this.end('declined');
    else if (m.t === 'full') this.end('failed', { reason: 'full' });
    else if (m.t === 'stop') this.end('stopped');
  }

  // An extra lane is a bonus: if it cannot be opened, the others carry on without it.
  async openLane() {
    const k = this.lastLane = (this.lastLane || 0) + 1;
    try {
      const link = await this.links.offer();
      this.pcs.push(link.pc);
      if (this.over) return link.pc.close();
      this.offers.set(k, link);
      const ready = () => { const lane = this.addLane(link.dc, link.pc); if (lane && this.run) this.drive(lane, this.run); };
      if (link.dc.readyState === 'open') ready(); else link.dc.addEventListener('open', ready, { once: true });
      this.say({ t: 'lane', k, code: link.code });
    } catch { /* see above */ }
  }
  laneLost(lane) {
    if (lane.wake) lane.wake();
    if (this.run) this.giveBack(lane, this.run);
    if (this.spare-- > 0) this.openLane();  // replace it, a few times at most
  }
  giveBack(lane, run) {
    run.again.push(...lane.held.filter(n => n * PIECE >= this.acked));
    lane.held = [];
    for (const l of this.lanes) this.drive(l, run);
  }

  async stream(i, offset, g) {
    const { file } = this.items[i], count = Math.ceil(file.size / PIECE);
    const run = this.run = { i, g, file, count, next: offset / PIECE, again: [], hashes: [], unsent: count - offset / PIECE };
    const alive = () => !this.over && run === this.run;
    this.acked = offset; this.sent = this.base + offset;
    this.set('sending', { index: i });
    for (const l of this.lanes) l.held = [];
    try {
      run.hashes = await hashUpTo(file, offset, alive, () => { this.heard = Date.now(); this.say({ t: 'busy' }); });
      if (!alive()) return;
      await new Promise((ok, no) => {
        run.ok = ok; run.no = no;
        if (!run.unsent) return ok();
        for (const l of this.lanes) this.drive(l, run);
      });
    } catch (err) {
      if (!alive()) return;
      // The file was moved, edited or its permission ran out. The rest can still go.
      if (this.dc.readyState !== 'open') return;
      this.run = null;
      this.skipped.push(i);
      return this.say({ t: 'skip', i });
    }
    const hash = await rootHash(run.hashes);
    if (alive()) { this.prints[i] = hash; this.say({ t: 'end', i, hash }); }
  }

  // Keeps one lane busy with whichever piece is needed next.
  async drive(lane, run) {
    const alive = () => !this.over && run === this.run;
    if (lane.busy === run || !run.ok || !alive()) return;
    lane.busy = run;
    const claim = () => {
      const n = run.again.length ? run.again.shift() : run.next < run.count ? run.next++ : -1;
      if (n < 0) return null;
      lane.held.push(n);
      const data = run.file.slice(n * PIECE, (n + 1) * PIECE).arrayBuffer();
      data.catch(() => {});
      return { n, data };
    };
    try {
      for (let now = claim(), later; now; now = later || claim()) {
        const at = now.n * PIECE, buffer = await now.data;
        if (buffer.byteLength !== Math.min(PIECE, run.file.size - at)) throw new Error('changed');
        const first = !run.hashes[now.n], hashed = first ? sha(buffer) : null;
        later = this.lanes.length < 3 ? claim() : null;      // with few lanes, read ahead
        const full = () => lane.dc.bufferedAmount > BUFFER_HIGH || at + PIECE - this.acked > WINDOW;
        for (let c = 0; c < buffer.byteLength; c += CHUNK) {
          while (alive() && lane.open && full()) await this.room(lane);
          if (!alive() || !lane.open) break;
          // Announce the piece only once the other end has room for it.
          if (!c && this.numbered) lane.dc.send(JSON.stringify({ t: 'p', n: now.n, g: run.g }));
          lane.dc.send(new Uint8Array(buffer, c, Math.min(CHUNK, buffer.byteLength - c)));
        }
        if (!alive() || !lane.open) break;
        if (first) { run.hashes[now.n] = await hashed; if (--run.unsent === 0) run.ok(); }
      }
    } catch (err) { if (alive() && lane.open) run.no(err); }
    if (lane.busy === run) lane.busy = false;
    if (alive() && !lane.open) this.giveBack(lane, run);
  }
  room(lane) {
    return new Promise(done => { lane.wake = done; lane.dc.onbufferedamountlow = done; });
  }
}

// ---- receiver. States: greeting, offered, checking, receiving, then done, stopped, lost or failed.
const stores = new Map();                  // survives a reconnect within the page
export class Incoming extends End {
  constructor(dc, device, onChange, links = null) {
    super(dc, onChange, links);
    this.listText = ''; this.got = 0; this.done = []; this.skipped = []; this.saved = 0;
    this.myDevice = device; this.work = Promise.resolve(); this.g = 0; this.opened = 0;
    this.set('greeting');
  }
  get total() { return this.manifest ? this.manifest.total : 0; }

  receive(data, lane) {
    if (typeof data !== 'string') return this.bytes(new Uint8Array(data), lane);
    let m;
    try { m = Object(JSON.parse(data)); } catch { return; }
    if (m.t === 'p') this.header(m, lane);
    else if (m.t === 'hi') {
      this.say({ t: 'hi', v: PROTOCOL, device: this.myDevice, lanes: this.links ? LANES : 1 });
      if (m.v !== PROTOCOL) return this.end('failed', { reason: 'version' });
      this.device = String(m.device || '').slice(0, 40);
      this.numbered = m.lanes > 0;
    } else if (m.t === 'lane') this.openLane(m);
    else if (m.t === 'list' && !this.manifest) {
      this.listText += String(m.part);
      if (this.listText.length > MAX_LIST) return this.fail('other', 'list too long');
      if (m.last) this.offered().catch(err => this.fail('other', err));
    } else if (this.state !== 'receiving') { if (m.t === 'stop') this.close('stopped'); }
    else if (m.t === 'end' && m.i === this.index) { this.expected = String(m.hash); this.finishFile(); }
    else if (m.t === 'skip' && m.i === this.index) { this.skipped.push(this.index); this.next(this.index + 1); }
    else if (m.t === 'stop') this.close('stopped');
  }
  data(data, lane) {
    if (typeof data !== 'string') return this.bytes(new Uint8Array(data), lane);
    let m;
    try { m = Object(JSON.parse(data)); } catch { return; }
    if (m.t === 'p') this.header(m, lane);
  }
  async openLane({ k, code }) {
    if (!this.links || !Number.isInteger(k) || ++this.opened > 2 * LANES) return;
    try {
      const link = await this.links.reply(String(code));
      this.pcs.push(link.pc);
      if (this.over) return link.pc.close();
      link.channel.then(dc => this.addLane(dc, link.pc));
      this.say({ t: 'laned', k, code: link.code });
    } catch { /* the other lanes carry on */ }
  }
  laneLost(lane) { lane.piece = null; lane.fill = 0; this.recount(); }

  async offered() {
    this.manifest = readManifest(this.listText);
    this.listText = '';
    const { id } = this.manifest;
    const mine = stores.get(id);
    this.again = !!mine;                   // same page, same files: a reconnect, already agreed to
    this.store = mine || await openStore(id);
    const note = readNote(id);
    const ok = mine ? mine.ok : new Set(this.store.onDisk && note ? note.ok : []);
    this.store.ok = ok;
    let saved = 0;
    for (const [i, f] of this.manifest.files.entries()) {
      if (this.over) return;
      // Asking storage about thousands of files one by one is slow, so only
      // look past the finished ones as far as the first that has nothing.
      if (ok.has(i)) { saved += f.size; continue; }
      saved += Math.min(await this.store.size(i), f.size);
      break;
    }
    this.set('offered', { saved });
  }

  accept() {
    if (this.state !== 'offered') return;
    stores.set(this.manifest.id, this.store);
    writeNote(this.manifest.id, [...this.store.ok]);
    this.next(0);
  }
  decline() { this.say({ t: 'no' }); this.end('stopped', { byMe: true }); setTimeout(() => this.dc.close(), 300); }
  stop() { this.say({ t: 'stop' }); this.close('stopped', { byMe: true }); setTimeout(() => this.dc.close(), 300); }
  close(state, extra) { if (this.store && !this.over) this.store.close().catch(() => {}); this.end(state, extra); }
  end(state, extra) { if (!this.over && state === 'lost' && this.store) this.store.close().catch(() => {}); super.end(state, extra); }
  fail(reason, err) {
    this.say(reason === 'full' ? { t: 'full' } : { t: 'stop' });
    this.close('failed', { reason, detail: String((err && err.message) || err || '') });
  }
  problem(err) { if (!this.over) this.fail(err && err.name === 'QuotaExceededError' ? 'full' : 'other', err); }

  next(i) { this.start(i).catch(err => this.problem(err)); }
  async start(i, fresh = false) {
    const { files, id } = this.manifest, ok = this.store.ok;
    let before = 0;
    for (let k = 0; k < i; k++) before += files[k].size;
    while (i < files.length && ok.has(i)) { this.done.push(i); before += files[i].size; i++; }
    if (i === files.length) {
      await this.store.close();
      this.got = this.total;
      this.say({ t: 'done' });
      return this.end('done');
    }
    this.index = i; this.before = before; this.retry = fresh;
    const { size } = files[i];
    let offset = fresh ? 0 : Math.min(await this.store.size(i), size);
    offset -= offset % PIECE;
    if (offset) {
      this.got = before; this.set('checking');
      this.hashes = await hashUpTo(await this.store.file(i), offset, () => !this.over);
    } else this.hashes = [];
    if (this.over) return;
    await this.store.open(i, offset);
    this.at = offset;                      // everything before this is written, in order
    this.early = new Map(); this.expected = null; this.g++;
    for (const l of this.lanes) { l.piece = null; l.fill = 0; }
    this.recount();
    this.set('receiving');
    this.say({ t: 'get', i, offset, before, g: this.g });
  }
  recount() {
    if (this.state === 'offered' || !this.early) return;
    let n = this.before + this.at;
    for (const p of this.early.values()) n += p.length;
    for (const l of this.lanes) if (l.piece) n += l.fill;
    this.got = n;
  }

  // Makes room on a lane for piece n of the current file.
  expect(n, lane) {
    const { size } = this.manifest.files[this.index], at = n * PIECE;
    if (!Number.isSafeInteger(n) || n < 0 || at >= size) return this.fail('other', 'more data than announced');
    if (at - this.at > WINDOW + PIECE) return this.fail('other', 'a piece from too far ahead');
    lane.n = n; lane.fill = 0; lane.piece = new Uint8Array(Math.min(PIECE, size - at));
  }
  header(m, lane) {
    lane.piece = null; lane.fill = 0;
    if (this.state === 'receiving' && m.g === this.g) this.expect(m.n, lane);
  }
  bytes(chunk, lane) {
    if (this.state !== 'receiving') return;
    while (chunk.length && !this.over) {
      if (!lane.piece) {
        if (this.numbered) return;         // left over from an earlier attempt
        this.expect(this.at / PIECE, lane);
        if (this.over) return;
      }
      const n = Math.min(chunk.length, lane.piece.length - lane.fill);
      lane.piece.set(chunk.subarray(0, n), lane.fill);
      lane.fill += n; chunk = chunk.subarray(n);
      if (lane.fill === lane.piece.length) this.landed(lane);
    }
    this.recount();
    this.onChange(this);
  }
  landed(lane) {
    const { n, piece } = lane;
    lane.piece = null; lane.fill = 0;
    if (n * PIECE >= this.at && !this.early.has(n)) this.early.set(n, piece);
    for (let p; (p = this.early.get(this.at / PIECE)); ) { this.early.delete(this.at / PIECE); this.commit(p); }
    if (this.expected) this.finishFile();
  }
  commit(piece) {
    const { buffer } = piece, hashed = sha(buffer), slot = this.hashes.length;
    const hashes = this.hashes, end = this.at + piece.length;
    hashes.push(null);
    this.at = end;
    // digest() has already copied the bytes, so the buffer can move to the worker.
    const written = this.store.write(buffer);
    this.work = Promise.all([this.work, written, hashed]).then(([, , h]) => {
      hashes[slot] = h;
      if (!this.over && hashes === this.hashes) this.say({ t: 'ack', offset: end });
    });
    this.work.catch(err => this.problem(err));
  }

  async finishFile() {
    const i = this.index, { size } = this.manifest.files[i], hash = this.expected;
    // Pieces on other lanes may still be on their way when the hash arrives.
    if (this.at < size && this.numbered) return;
    this.expected = null;
    try {
      await this.work;
      await this.store.close();
      const mine = await rootHash(this.hashes);
      if (this.over) return;
      if (this.at !== size || mine !== hash) {
        // Try once more from the start; a second mismatch is a real fault.
        if (this.retry) return this.fail('damaged');
        return await this.start(i, true);
      }
      this.manifest.files[i].hash = mine;
      this.store.ok.add(i);
      writeNote(this.manifest.id, [...this.store.ok]);
      this.done.push(i);
      this.next(i + 1);
    } catch (err) { this.problem(err); }
  }

  // The finished file, with the sender's type so the phone opens it properly.
  async file(i, typeFor) {
    const f = this.manifest.files[i];
    return new File([await this.store.file(i)], baseName(f.path), { type: f.type || typeFor(f.path), lastModified: f.mtime || undefined });
  }
}
export function forget(id) { stores.delete(id); }
