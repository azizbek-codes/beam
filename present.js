// The phone's side of a board: choose a file, scan the board's code once, and
// the first page is on the board. From then on the phone is the remote control.
import { readDoor, knock } from './knock.js';
import { openDeck, kindOf, PageError } from './pages.js';
import { openCamera } from './scanner.js';
import { LinkError } from './link.js';
import { T } from './lang.js';

const CHUNK = 65536, HIGH = 1048576;       // bytes in one message, and how much may wait to leave
const ZOOMS = [1, 1.5, 2, 3, 4], KEEP = 5; // the board holds one more
const WHOLE = { zoom: 1, x: .5, y: .5 };
const COME_BACK = 50000;
const wait = ms => new Promise(done => setTimeout(done, ms));

const TROUBLE = {
  'other-format': () => T('A board can show PDF, JPG, PNG and PowerPoint (.pptx) files. Choose one of those.'),
  'old-slides': () => T('This is an old PowerPoint file. Open it in PowerPoint, save it as PDF and choose the PDF.'),
  password: () => T('This PDF asks for a password. Save a copy without one and choose that.'),
  broken: () => T('This file could not be read. It may be damaged. For slides, save the presentation as PDF and choose the PDF.'),
  unreadable: () => T('The phone could not open this file. Choose it again.'),
  'too-big': () => T('This file is over 200 MB. Save a smaller copy, or send it as a file instead.'),
  'not-saved': () => T('The part of Beam that opens this kind of file is not on this phone yet. Open Beam once with internet.'),
  memory: () => T('This page is too big for the phone to draw.'),
  'no-screen': () => T('The board cannot be reached. The phone and the board must be on the same Wi-Fi, or the board must join this phone’s hotspot. Internet is not needed. School Wi-Fi sometimes keeps devices apart: a hotspot does not. If the board has no network at all, use a computer connected to it, or a USB stick.'),
  'no-answer': () => T('The board did not let this phone in. Its code may be old, or another phone was first. Scan the code that is on the board now.'),
  taken: () => T('Another phone is using this board. Ask them to press End, or press Stop on the board.'),
  stranger: () => T('This board only takes phones its owner has added.'),
  unsupported: () => T('This browser cannot connect to a board. Use a current Chrome, Safari or Edge.'),
  'no-camera': () => T('No camera was found here.'),
  'camera-blocked': () => T('The camera is blocked for this page. Allow it in the browser’s site settings.'),
  'no-camera-api': () => T('This browser only opens the camera on an https page.'),
};
const explain = err => (TROUBLE[err.code] || TROUBLE.broken)();

// The phone's key. A board that was told to remember this phone knows it by the
// key, so then it has to stay the same; otherwise it is a new one every time.
const vault = work => new Promise((done, no) => {
  const ask = indexedDB.open('beam-phone', 1);
  ask.onupgradeneeded = () => ask.result.createObjectStore('keys');
  ask.onerror = () => no(ask.error);
  ask.onsuccess = () => {
    const db = ask.result, t = db.transaction('keys', 'readwrite'), got = work(t.objectStore('keys'));
    t.oncomplete = () => { db.close(); done(got.result); }; t.onerror = t.onabort = () => { db.close(); no(t.error); };
  };
});
let identity = null;
async function myKey() {
  if (identity) return identity;
  const kept = await vault(s => s.get('me')).catch(() => null);
  if (kept && kept.expires > Date.now() + 86400000) return identity = kept;
  return identity = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256', expires: 365 * 86400000 })
    .catch(() => RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' }));
}
const rememberMe = async () => { await vault(s => s.put(identity, 'me')); return (await vault(s => s.get('me'))).expires === identity.expires; };

export class Present {
  constructor({ $, el, scanner, show, isOpen, note, onState }) {
    Object.assign(this, { $, el, scanner, show, isOpen, note, onState });
    this.state = 'off'; this.turn = 0;
    $('showFile').onchange = e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) this.begin(files); };
    $('showAgain').onclick = () => this.scan();
    for (const id of ['showOther', 'showNew', 'showPickFile']) $(id).onclick = () => this.choose();
    $('showPrev').onclick = () => this.go(this.page - 1);
    $('showNext').onclick = () => this.go(this.page + 1);
    $('showPageNo').onchange = () => this.go($('showPageNo').value - 1);
    $('showPageNo').onfocus = () => $('showPageNo').select();
    $('zoomIn').onclick = () => this.zoom(1);
    $('zoomOut').onclick = () => this.zoom(-1);
    $('showHide').onclick = () => this.veil(!this.veiled);
    $('showEnd').onclick = () => { this.say({ t: 'end' }); this.finish(T('Finished. Nothing of it is left on the board.')); };
    this.touch($('showPage'));
    document.addEventListener('keydown', e => {
      if (this.state !== 'on' || !this.isOpen() || /INPUT|SELECT/.test(e.target.tagName)) return;
      const step = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[e.key];
      if (step) { e.preventDefault(); this.go(this.page + step); }
    });
  }
  get busy() { return this.state === 'on' || this.state === 'back'; }
  choose() { this.$('showFile').click(); }

  // ---- the file
  // Everything that takes time is done before the scan: the document is opened
  // and its first page drawn while the person is still walking to the board.
  async begin(files) {
    const live = this.state === 'on', mine = ++this.files;
    for (const file of files) {
      const kind = await kindOf(file).catch(err => err.code);
      const bad = kind === 'ppt' ? 'old-slides' : kind === 'unreadable' ? kind : kind ? null : 'other-format';
      if (bad) { if (!live) this.pick(); return this.note('showNote', files.length > 1 ? `${file.name}: ${explain({ code: bad })}` : explain({ code: bad })); }
    }
    const deck = openDeck(files);
    deck.catch(() => {});
    if (live) this.note('showNote', T('Opening the file…'), 'info');
    else {
      this.name = files.length > 1 ? T`${files.length} files` : files[0].name;
      this.prepare(deck, mine);
      if (this.linked) this.open();
      else if (this.joining) this.set('linking', T('Connecting to the board'));
      else this.scan();
      return;
    }
    // The board keeps the old page until the first page of the new file is there.
    try {
      const next = await deck;
      if (mine !== this.files || this.state !== 'on') return next.close();
      const old = this.deck;
      this.deck = next; this.keys.clear(); this.first = null;
      if (old) old.close();
      this.note('showNote', this.softly(next), 'info');
      this.page = 0; this.view = WHOLE; this.put();
    } catch (err) { this.note('showNote', explain(err)); }
  }
  files = 0;
  prepare(deck, mine) {
    this.dropDeck();
    this.first = deck.then(async d => {
      if (mine !== this.files) { d.close(); throw new PageError('left'); }
      this.deck = d;
      const picture = await d.picture(0, 1920, 1080);
      if (mine === this.files && this.state === 'scan') this.$('showWhat').textContent = this.promise();
      return picture;
    });
    this.first.catch(err => {
      if (mine !== this.files || err.code === 'left') return;
      this.scanner.stop(); this.hangUp(true); this.pick(); this.note('showNote', explain(err));
    });
  }
  promise() { return T`“${this.name}” appears on the board right after the scan.` + (this.deck && this.deck.slides ? ' ' + this.softly(this.deck) : ''); }
  softly(deck) { return deck.slides ? T('Fonts and tables can look a little different, and nothing is animated. For an exact look, save the slides as PDF and choose that.') : ''; }
  dropDeck() { if (this.deck) this.deck.close(); this.deck = this.first = null; }

  // ---- what is on the phone's screen: pick | scan | linking | on | back | off
  set(state, title) {
    this.state = state;
    this.$('showScan').hidden = state !== 'scan';
    this.$('showPick').hidden = state !== 'pick';
    this.$('showRemote').hidden = state !== 'on' && state !== 'back';
    this.$('showLinking').hidden = state !== 'linking';
    this.$('showAgain').hidden = true;
    for (const b of this.$('showRemote').querySelectorAll('button, input')) if (b !== this.$('showEnd')) b.disabled = state === 'back';
    if (!this.isOpen()) this.show();
    this.$('showTitle').textContent = title;
    this.onState();
  }
  pick(text = '') { this.set('pick', T('Show on a board')); this.$('showPickText').textContent = text; this.note('showNote', ''); }
  async scan() {
    const mine = ++this.turn;
    this.joining = false; this.hangUp(true);
    this.set('scan', T('Point at the code on the board'));
    this.$('showWhat').textContent = this.promise(); this.note('showNote', '');
    try {
      const stream = await openCamera();
      if (mine !== this.turn) return stream.getTracks().forEach(t => t.stop());
      await this.scanner.start(stream);
    } catch (err) {
      if (mine !== this.turn) return;
      this.note('showNote', explain(err) + ' ' + T('You can also scan the board’s code with the phone’s own camera app and choose the file on the page that opens.'));
      this.$('showAgain').hidden = false;
    }
    this.onState();
  }
  onCode(text) {
    if (this.state !== 'scan') return;
    const door = readDoor(text);
    if (!door || door.kind !== 'b') return this.note('showNote', T('That is not a board’s code. On the board, open Beam and press Board mode.'));
    if (navigator.vibrate) navigator.vibrate(60);
    this.link(door, true);
  }
  // The board's code was opened from the phone's own camera app. The board is
  // taken at once, so its code cannot run out while the person looks for the file.
  arrive(door) {
    this.dropDeck(); this.files++;
    this.link(door);
    this.set('pick', T('The board is ready')); this.$('showPickText').textContent = T('Choose the file. It appears on the board by itself.');
  }

  // ---- the connection
  async link(door, camera = false) {
    const mine = ++this.turn;
    // The camera stays on until the link stands: while it does, the browser lets
    // the page know the phone's own address, which some networks need.
    const stream = camera ? this.scanner.stream : null;
    if (camera) this.scanner.stream = null; else this.scanner.stop();
    this.joining = true;
    this.set('linking', T('Connecting to the board'));
    this.note('showNote', '');
    try {
      const line = await knock(door, { certificate: await myKey() });
      if (mine !== this.turn) return line.pc.close();
      this.joining = false;
      this.attach(line);
    } catch (err) {
      if (mine !== this.turn) return;
      this.joining = false;
      const pick = !this.first;            // no file yet: choosing one leads to the camera
      if (pick) this.pick(); else this.set('linking', T('Not connected'));
      this.$('showLinking').hidden = true;
      this.note('showNote', explain(err instanceof LinkError ? err : { code: 'unsupported' }));
      this.$('showAgain').hidden = pick;
    } finally {
      if (stream) { stream.getTracks().forEach(t => t.stop()); this.$('showVid').srcObject = null; }
    }
  }
  attach({ pc, dc, early }) {
    const again = this.state === 'back';
    this.pc = pc; this.dc = dc; this.keys = new Map(); this.sending = Promise.resolve();
    dc.onmessage = e => { if (this.dc === dc) this.hear(e.data); };
    dc.onclose = () => { if (this.dc === dc) this.comeBack(); };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const s = pc.connectionState;
      clearTimeout(this.dip);
      if (s === 'failed') this.comeBack();
      else if (s === 'disconnected') { this.status(T('Weak connection…')); this.dip = setTimeout(() => this.comeBack(), 5000); }
      else if (s === 'connected') this.status('');
    };
    if (!again) { this.page = 0; this.view = WHOLE; this.key = 0; this.veiled = this.adding = false; this.shown = this.size = this.spare = null; }
    for (const data of early) if (this.dc === dc) this.hear(data);
    if (this.dc !== dc) return;            // refused
    if (again) { this.set('on', T('On the board')); if (this.veiled) this.say({ t: 'hide', on: true }); return this.put(); }
    if (this.adding) return;
    if (this.first) this.open(); else { this.set('pick', T('The board is ready')); this.$('showPickText').textContent = T('Choose the file. It appears on the board by itself.'); this.linked = true; }
  }
  // The first page is already drawn, so it goes at once. What the board says about its size comes later.
  async open() {
    this.linked = false;
    this.set('on', T('On the board')); this.paint(); this.status(T('Preparing the first page'));
    const { dc } = this;
    try {
      const picture = await this.first;
      if (this.dc !== dc) return;
      this.paint();
      await this.deliver(0, WHOLE, picture);
      this.note('showNote', this.softly(this.deck), 'info');
    } catch { /* prepare() has said what is wrong */ }
  }
  hear(data) {
    let m;
    try { m = JSON.parse(typeof data === 'string' && data.length < 4000 ? data : ''); } catch { return; }
    if (m.t === 'board' && m.w > 0 && m.h > 0) {
      const old = this.size || [1920, 1080];
      this.size = [Math.min(m.w, 4096), Math.min(m.h, 4096)];
      const fit = ([w, h]) => Math.min(w / 16, h / 9);
      // Drawn again only if the board is clearly sharper than what it was drawn for, or another shape.
      if (fit(this.size) > 1.2 * fit(old) || Math.abs(this.size[0] / this.size[1] - old[0] / old[1]) > .4) { this.stale = true; if (this.shown) this.redraw(); }
    } else if (m.t === 'shown') this.wasShown(m.key);
    else if (m.t === 'spare') this.spare = readDoor(String(m.code));
    else if (m.t === 'no') { this.hangUp(); this.set('linking', T('Not connected')); this.$('showLinking').hidden = true; this.note('showNote', explain({ code: m.why === 'stranger' ? 'stranger' : 'taken' })); this.$('showAgain').hidden = false; }
    else if (m.t === 'end') this.finish(T('The board has ended this. Nothing of it is left there.'));
    else if (m.t === 'adding') { this.adding = true; this.set('linking', T('Adding this phone')); this.$('showLinking').hidden = true; this.note('showNote', T`The board should show the same letters: ${m.letters}. Then press Add there.`, 'info'); }
    else if (m.t === 'added') rememberMe().catch(() => false).then(ok => this.finish(ok ? T('This phone is added. The board now takes it with one scan.') : T('This browser cannot keep the key, so the board will not know this phone again. Use Chrome, or let the board take any phone.')));
  }
  // The board vanished: a dip in the Wi-Fi, or the phone slept. Try the spare
  // door for a while; after that a person has to scan again.
  async comeBack() {
    if (this.state !== 'on') return this.busy || this.state === 'linking' || this.linked ? this.finish(T('The connection to the board was lost.')) : undefined;
    const mine = ++this.turn, door = this.spare, until = Date.now() + COME_BACK;
    this.hangUp();
    this.set('back', T('Connection lost')); this.status(T('Reconnecting by itself. The board hides the page until then.'));
    while (door && Date.now() < until) {
      const line = await knock(door, { certificate: await myKey() }).catch(() => null);
      if (mine !== this.turn) { if (line) line.pc.close(); return; }
      if (line) return this.attach(line);
      await wait(700);
      if (mine !== this.turn) return;
    }
    this.set('linking', T('Connection lost')); this.$('showLinking').hidden = true;
    this.note('showNote', T('The phone and the board did not find each other again. Check that both are on the same Wi-Fi or hotspot, then scan the code on the board.'));
    this.$('showAgain').hidden = false;
    this.first = this.deck.picture(this.page, 1920, 1080); this.first.catch(() => {});
  }
  hangUp(quiet) {
    const { pc, dc } = this;
    clearTimeout(this.dip);
    this.pc = this.dc = null; this.linked = false;
    if (dc) dc.onclose = dc.onmessage = null;
    if (pc) { pc.onconnectionstatechange = null; setTimeout(() => pc.close(), quiet ? 0 : 400); }
  }
  finish(text) {
    this.turn++; this.files++;
    this.hangUp(); this.scanner.stop(); this.dropDeck(); this.wipe(); this.joining = false;
    this.set('pick', T('Show on a board')); this.$('showPickText').textContent = text; this.note('showNote', '');
  }
  // Leaving the page altogether.
  stop() {
    if (this.state === 'off') return;
    this.say({ t: 'end' });
    this.turn++; this.files++; this.hangUp(); this.scanner.stop(); this.dropDeck(); this.wipe(); this.joining = false; this.state = 'off';
  }
  wipe() {
    const img = this.$('showPage');
    if (img.src) { URL.revokeObjectURL(img.src); img.removeAttribute('src'); }
    if (this.keys) this.keys.clear();
    this.name = ''; this.shown = null; this.$('showWhat').textContent = '';
  }
  say(message) { try { if (this.dc && this.dc.readyState === 'open') this.dc.send(JSON.stringify(message)); } catch { /* it has gone */ } }

  // ---- pages
  go(n) {
    if (this.state !== 'on' || !this.deck) return;
    n = Math.max(0, Math.min(this.deck.count - 1, Math.round(n) || 0));
    if (n === this.page) return this.paint();
    this.page = n; this.view = WHOLE; this.put();
  }
  zoom(step) {
    const at = ZOOMS.indexOf(this.view.zoom) + step;
    if (this.state !== 'on' || at < 0 || at >= ZOOMS.length) return;
    this.view = ZOOMS[at] === 1 ? WHOLE : { ...this.view, zoom: ZOOMS[at] }; this.put();
  }
  veil(on) { this.veiled = on; this.say({ t: 'hide', on }); this.paint(); }
  redraw() { this.stale = false; this.keys.clear(); this.put(); }
  idOf = (page, v) => [page, v.zoom, v.x.toFixed(3), v.y.toFixed(3)].join();
  // Only the newest wish counts: pressing Next five times draws the page they end on.
  async put() {
    const mine = this.wish = Symbol('wish'), { page, view, deck, dc } = this;
    this.paint();
    const kept = this.keys.get(this.idOf(page, view));
    if (kept) return this.say({ t: 'show', key: kept.key });
    this.status(T('Drawing the page…'));
    try {
      const picture = await deck.picture(page, ...(this.size || [1920, 1080]), view);
      if (mine !== this.wish || this.dc !== dc) return;
      await this.deliver(page, view, picture);
    } catch (err) { if (mine === this.wish && this.dc === dc) { this.status(''); this.note('showNote', explain(err)); } }
  }
  async deliver(page, view, picture, showIt = true) {
    const { dc } = this, key = ++this.key, id = this.idOf(page, view);
    this.keys.set(id, { key, picture });
    for (const old of this.keys.keys()) if (this.keys.size > KEEP && old !== id && this.keys.get(old).key !== this.shown) this.keys.delete(old);
    const keep = [...this.keys.values()].map(k => k.key);
    if (showIt) this.say({ t: 'show', key });
    this.sending = this.sending.catch(() => {}).then(async () => {
      if (this.dc !== dc || dc.readyState !== 'open') return;
      const bytes = await picture.blob.arrayBuffer();
      dc.send(JSON.stringify({ t: 'picture', key, size: bytes.byteLength, keep }));
      for (let at = 0; at < bytes.byteLength; at += CHUNK) {
        while (dc.bufferedAmount > HIGH) await wait(5);
        if (dc.readyState !== 'open') return;
        dc.send(bytes.slice(at, at + CHUNK));
      }
    });
    return this.sending;
  }
  wasShown(key) {
    const hit = [...this.keys].find(([, k]) => k.key === key);
    this.shown = key;
    if (!hit) return;
    const img = this.$('showPage'), old = img.src;
    this.part = hit[1].picture.part;
    img.src = URL.createObjectURL(hit[1].picture.blob);
    if (old) URL.revokeObjectURL(old);
    img.style.transform = '';
    if (hit[0] === this.idOf(this.page, this.view)) { this.status(''); if (this.stale) this.redraw(); else this.ahead(); }
  }
  // The next page is drawn and sent while the teacher speaks, so that Next is immediate.
  async ahead() {
    const { deck, dc, page } = this, wish = this.wish, next = page + 1;
    if (next >= deck.count || this.keys.has(this.idOf(next, WHOLE))) return;
    await wait(250);
    if (wish !== this.wish || this.dc !== dc) return;
    const picture = await deck.picture(next, ...(this.size || [1920, 1080]), WHOLE).catch(() => null);
    if (picture && this.dc === dc && this.deck === deck && !this.keys.has(this.idOf(next, WHOLE))) this.deliver(next, WHOLE, picture, false);
  }

  // ---- the remote
  status(text) { this.$('showStatus').textContent = text; }
  paint() {
    const { $, page, view, deck } = this, count = deck ? deck.count : 1;
    $('showPageNo').value = page + 1; $('showPageNo').max = count; $('showCount').textContent = T`of ${count}`;
    $('showPrev').disabled = page === 0; $('showNext').disabled = page >= count - 1;
    $('zoomOut').disabled = view.zoom === 1; $('zoomIn').disabled = view.zoom === ZOOMS[ZOOMS.length - 1];
    $('zoomNow').textContent = Math.round(view.zoom * 100) + '%';
    $('showHide').textContent = this.veiled ? T('Show page') : T('Hide page');
    $('showHide').setAttribute('aria-pressed', this.veiled); $('showVeil').hidden = !this.veiled;
    $('showPage').classList.toggle('zoomed', view.zoom > 1);
  }
  // A swipe turns the page. When zoomed in, a drag moves the page on the board.
  touch(img) {
    let from = null;
    img.draggable = false;
    img.onpointerdown = e => { if (this.state === 'on') { from = [e.clientX, e.clientY]; img.setPointerCapture(e.pointerId); } };
    img.onpointermove = e => { if (from && this.view.zoom > 1) img.style.transform = `translate(${e.clientX - from[0]}px, ${e.clientY - from[1]}px)`; };
    img.onpointercancel = () => { from = null; img.style.transform = ''; };
    img.onpointerup = e => {
      if (!from) return;
      const dx = e.clientX - from[0], dy = e.clientY - from[1], box = img.getBoundingClientRect(); from = null;
      if (this.view.zoom === 1) { if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) this.go(this.page - Math.sign(dx)); return; }
      const move = (middle, by, whole, part) => Math.max(part / 2, Math.min(1 - part / 2, Math.max(part / 2, Math.min(1 - part / 2, middle)) - by / whole * part));
      if (Math.hypot(dx, dy) < 8) { img.style.transform = ''; return; }
      this.view = { zoom: this.view.zoom, x: move(this.view.x, dx, box.width, this.part[0]), y: move(this.view.y, dy, box.height, this.part[1]) };
      this.put();
    };
  }
}
