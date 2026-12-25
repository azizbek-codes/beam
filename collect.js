// Many people hand files to one device: a class to its teacher.
//
// The device that takes the files shows a code. Every phone that scans it gets
// a connection of its own, so nobody sees what others hand in. A door lets in
// one phone, so a few are always ready and the screen shows them in turn: a class
// that points its phones at the same moment then reads different codes.
import { openDoor, doorText, answerDoor, knock } from './knock.js';
import { Outgoing, Incoming, describe, uniquePaths, isProgram, baseName } from './transfer.js';
import { hasRoom, dropAfterwards } from './store.js';
import { makeZip, zipFits } from './zip.js';
import { drawQR } from './screen.js';
import { T, plural, deviceName } from './lang.js';

const TURN = 120000, GRACE = 20000, AT_ONCE = 4, MAX_PEOPLE = 60;
const READY = 6, FLIP = 700;                // codes kept ready, and how long each is shown before the next
const DONE = ['done', 'stopped', 'lost', 'failed'];

export class Collect {
  constructor(ui) {
    Object.assign(this, ui); this.on = false; this.people = []; this.doors = [];
    const { $ } = this;
    $('collectMax').onchange = () => { for (const p of this.people) if (p.end.state === 'greeting') this.tellLimit(p); };
    $('collectAuto').onchange = () => { for (const p of this.people) this.consider(p); };
    $('collectClose').onclick = () => { if (this.on) this.shut(); else this.open(); };
    $('collectSave').onclick = () => this.saveAll();
    $('collectFull').onclick = () => $('collectStage').requestFullscreen().catch(() => { $('collectFull').hidden = true; });
    $('collectFull').hidden = !document.fullscreenEnabled;
    document.addEventListener('fullscreenchange', () => this.draw());
    addEventListener('resize', () => this.draw());
  }
  get busy() { return this.people.some(p => ['checking', 'receiving'].includes(p.end.state)); }
  get unsaved() { return this.people.filter(p => p.end.state === 'done' && !p.saved).length; }
  get max() { return +this.$('collectMax').value || Infinity; }

  open() {
    this.on = true; this.run = (this.run || 0) + 1; this.asked = false;
    if (!this.lock && navigator.locks) this.lock = navigator.locks.request('beam-collect', { mode: 'shared' }, () => new Promise(() => {})).catch(() => {});
    this.$('collectClose').textContent = T('Stop taking files'); this.$('collectStage').hidden = false;
    clearInterval(this.flip); this.flip = setInterval(() => { this.at = (this.at || 0) + 1; this.draw(); }, FLIP);
    this.paint(); this.fill(); this.onState();
  }
  // No new people. Those who are in the middle of sending can finish.
  shut() {
    this.on = false; this.run++; clearInterval(this.flip);
    for (const d of this.doors.splice(0)) { clearTimeout(d.old); d.pc.close(); }
    this.$('collectClose').textContent = T('Take more files'); this.$('collectStage').hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    for (const p of this.people.filter(p => p.end.state === 'greeting')) p.end.stop();
    this.paint(); this.onState();
  }
  // Leaving: nothing of anybody stays on this device, apart from what was saved.
  stop() {
    if (!this.run) return;
    if (this.on) this.shut();
    for (const p of this.people.splice(0)) {
      if (!DONE.includes(p.end.state)) p.end.stop();
      p.pc.close();
      if (p.end.manifest) { p.end.store?.end(); this.dropCopy(p.end.manifest.id); }
    }
    this.$('collectList').replaceChildren(); this.run = 0;
  }

  // ---- doors
  async fill() {
    const run = this.run;
    while (this.on && run === this.run && this.doors.filter(d => !d.used).length < READY) {
      const door = await openDoor().catch(() => null);
      if (run !== this.run || !this.on) { if (door) door.pc.close(); return; }
      // A phone that makes the hotspot itself shows its address to the page only once the camera was allowed.
      if (!door && !this.asked) { this.asked = true; await this.unlock(); continue; }
      if (!door) { this.$('collectSay').textContent = T('This device is not on a network yet. Turn on a phone’s hotspot and join it from here. Internet is not needed.'); this.draw(); await new Promise(done => setTimeout(done, 2500)); continue; }
      this.doors.push(door); this.listen(door, run); this.draw();
    }
  }
  async listen(door, run) {
    const pass = () => { if (door.used) return; door.used = true; clearTimeout(door.old); this.draw(); this.fill(); };
    door.old = setTimeout(() => { pass(); setTimeout(() => { if (this.doors.includes(door)) this.away(door); }, GRACE); }, TURN);
    const print = await answerDoor(door, { onKnock: () => { pass(); setTimeout(() => { if (this.doors.includes(door)) this.away(door); }, 12000); } }).catch(() => null);
    if (!print || run !== this.run || !this.doors.includes(door)) return;
    this.doors = this.doors.filter(d => d !== door);
    if (this.people.filter(p => !DONE.includes(p.end.state)).length >= MAX_PEOPLE) return door.pc.close();
    this.welcome(door);
  }
  away(door) { this.doors = this.doors.filter(d => d !== door); door.pc.close(); }
  draw() {
    const free = this.doors.filter(d => !d.used), door = free[(this.at || 0) % free.length], qr = this.$('collectQr');
    qr.hidden = !door || this.$('collectStage').hidden;
    if (qr.hidden) return;
    this.$('collectSay').textContent = '';
    if (door === this.shown && qr.width === this.wide) return;
    this.shown = door;
    this.code = doorText(door.code, this.base, 'd');
    drawQR(qr, this.code, { level: 'M' }); this.wide = qr.width;
  }

  // ---- people
  welcome({ pc, dc }) {
    const p = { pc, dc, card: this.el('article', { className: 'card' }), meter: new this.Meter(), saved: false };
    const repaint = this.throttled(() => this.paintOne(p));
    p.end = new Incoming(dc, this.device, end => {
      if (end.state === 'receiving') p.meter.add(end.got);
      if (end.state !== p.last) {
        p.last = end.state;
        if (end.state === 'offered') this.consider(p);
        if (DONE.includes(end.state)) { setTimeout(() => pc.close(), 500); this.moveUp(); if (end.state !== 'done' && !end.manifest) this.people = this.people.filter(x => x !== p); }
        this.paint(); this.onState();
      }
      repaint();
    });
    this.people.push(p);
    pc.onconnectionstatechange = () => {
      clearTimeout(p.dip);
      if (pc.connectionState === 'failed') p.end.end('lost');
      else if (pc.connectionState === 'disconnected') p.dip = setTimeout(() => p.end.end('lost'), 12000);
    };
    if (dc.readyState === 'open') this.tellLimit(p); else dc.addEventListener('open', () => this.tellLimit(p), { once: true });
    setTimeout(() => { if (p.end.state === 'greeting' && dc.readyState !== 'open') p.end.end('lost'); }, 15000);
    this.paint();
  }
  tellLimit(p) { if (p.dc.readyState === 'open') p.dc.send(JSON.stringify({ t: 'limit', max: Number.isFinite(this.max) ? this.max : 0, device: this.device })); }
  // Programs always wait for a person's yes, also when everything else is taken without asking.
  consider(p) {
    if (p.end.state !== 'offered' || p.yes) return;
    if (p.end.manifest.total > this.max) { p.tooBig = true; return p.end.decline(); }
    if (this.$('collectAuto').checked && !p.end.manifest.files.some(f => isProgram(f.path))) this.accept(p);
  }
  accept(p) { p.yes = true; this.moveUp(); this.paintOne(p); }
  async moveUp() {
    for (const p of this.people.filter(x => x.yes && x.end.state === 'offered')) {
      if (this.people.filter(x => ['checking', 'receiving'].includes(x.end.state) || x.going).length >= AT_ONCE) return;
      p.going = true;
      if (!await hasRoom(p.end.manifest.total)) { p.full = true; p.end.decline(); } else { p.end.accept(); dropAfterwards(p.end.manifest.id); }
      p.going = false;
    }
  }

  // ---- what the teacher sees
  paint() {
    const { $ } = this, listed = this.people.filter(p => p.end.manifest), got = listed.filter(p => p.end.state === 'done');
    $('collectCount').textContent = got.length ? T`${plural(got.length, 'person')} handed in, ${plural(got.reduce((n, p) => n + p.end.done.length, 0), 'file')}` : T('Nothing has arrived yet');
    $('collectStageCount').textContent = got.length ? T`${got.length} handed in` : '';
    $('collectSave').hidden = !got.length;
    for (const p of listed) if (!p.card.isConnected) $('collectList').prepend(p.card);
    for (const p of listed) this.paintOne(p);
  }
  paintOne(p) {
    const { el } = this, { end, card, meter } = p;
    if (!end.manifest) return;
    const { files, total } = end.manifest, who = deviceName(end.device) || T('A device'), head = (text, kind = '') => el('h2', { className: 'state ' + kind, textContent: text });
    const what = `${plural(files.length, 'file')}, ${this.fmtBytes(total)}`;
    if (end.state === 'receiving' || end.state === 'checking') {
      if (!p.bar) { p.bar = new this.Progress(); card.replaceChildren(head(who), p.bar.node, el('button', { className: 'link', textContent: T('Stop'), onclick: () => end.stop() })); }
      return p.bar.paint(end.got, end.total, meter.rate, files[end.index].path);
    }
    const now = end.state + !!p.yes + p.saved;
    if (p.shown === now) return;
    p.shown = now; p.bar = null;
    const list = this.fillList(el('ul', { className: 'files' }), files, (f, i) => el('li', {}, this.nameOf(f), this.sizeOf(f.size),
      end.state === 'done' && end.done.includes(files.indexOf(f)) ? el('button', { className: 'btn small quiet', textContent: T('Save'), ariaLabel: T`Save ${f.path}`, onclick: () => this.saveOne(p, files.indexOf(f)) }) : null), 5);
    const remove = el('button', { className: 'link', textContent: T('Remove'), onclick: () => { this.people = this.people.filter(x => x !== p); this.dropCopy(end.manifest.id); card.remove(); this.paint(); } });
    card.replaceChildren(...({
      offered: () => (p.yes ? [head(who), el('p', { textContent: `${what}. ${T('Waiting in line')}` })] : [head(who), el('p', { textContent: what }), list, this.programNote(files),
        el('p', { className: 'row' }, el('button', { className: 'btn', textContent: T('Accept'), onclick: () => this.accept(p) }), el('button', { className: 'link', textContent: T('Decline'), onclick: () => end.decline() }))]),
      done: () => [head(who, 'ok'), el('p', { textContent: p.saved ? `${what}. ${T('Saved')}` : what }), list, this.programNote(files), remove],
      stopped: () => [head(who, 'bad'), el('p', { textContent: p.tooBig ? T`Turned away: ${what} is over the limit.` : p.full ? T('Turned away: there is not enough free space here.') : end.byMe ? T('You declined these files.') : T('They stopped.') }), remove],
      lost: () => [head(who, 'bad'), el('p', { textContent: T('The connection was lost before everything arrived. They can scan the code and send again.') }), remove],
      failed: () => [head(who, 'bad'), el('p', { textContent: T('Something went wrong. They can scan the code and send again.') }), remove],
    }[end.state] || (() => []))().filter(Boolean));
  }
  async saveOne(p, i) { if (!this.allowed([p.end.manifest.files[i]])) return; this.saveBlob(await p.end.file(i, this.typeFor), baseName(p.end.manifest.files[i].path)); if (p.end.done.length === 1) { p.saved = true; this.paintOne(p); } }
  // One zip with a folder for each person, so that files with the same name stay apart.
  async saveAll() {
    const btn = this.$('collectSave'), got = this.people.filter(p => p.end.state === 'done'), files = [];
    if (!this.allowed(got.flatMap(p => p.end.done.map(i => p.end.manifest.files[i])))) return;
    btn.disabled = true;
    try {
      const folders = uniquePaths(got.map((p, i) => (deviceName(p.end.device) || T`Person ${i + 1}`).replace(/[\\/:*?"<>|]/g, ' ').trim()));
      for (const [k, p] of got.entries()) for (const i of p.end.done) { const f = p.end.manifest.files[i]; files.push({ path: `${folders[k]}/${f.path}`, data: await p.end.file(i, this.typeFor), mtime: f.mtime }); }
      if (!zipFits(files)) this.toast(T('Together they are over 4 GB. Save them one by one.'));
      else { this.saveBlob(await makeZip(files), 'beam-collected.zip'); for (const p of got) p.saved = true; this.paint(); }
    } catch { this.toast(T('Packing failed. Save the files one by one')); }
    btn.disabled = false;
  }
}

// ---- the person who hands something in
export class HandIn {
  constructor(ui) {
    Object.assign(this, ui); this.state = 'off'; this.turn = 0;
    const { $ } = this;
    $('handFile').onchange = e => { this.items = [...e.target.files].map(file => ({ file, path: file.name })); e.target.value = ''; this.paintFiles(); };
    $('handPick').onclick = () => $('handFile').click();
    try { $('handName').value = localStorage.getItem('beam-name') || ''; } catch { /* storage is blocked */ }
    $('handGo').onclick = () => this.send();
    $('handAgain').onclick = () => this.scanAgain();
  }
  get busy() { return this.state === 'sending'; }
  // Reads codes from the camera until one lets this phone in. When somebody else
  // was quicker the camera is still on, and the next code follows by itself.
  async follow(text, door, { say, found, items }) {
    if (this.trying || text === this.missed || performance.now() < this.rest) return;
    this.trying = true; const mine = ++this.turn;
    say(T('Code read. Connecting…'), 'ok');
    const link = await knock(door, { turns: 1, patience: 700 + 500 * Math.min(6, this.late || 0) }).catch(err => err);
    this.trying = false;
    if (mine !== this.turn) return link.pc && link.pc.close();
    // Everybody who lost tries again after a different while, or they would all meet at the next code too.
    if (link.code === 'no-answer') { this.missed = text; this.late = (this.late || 0) + 1; this.rest = performance.now() + Math.random() * 900; return say(T('Someone else was quicker. Keep pointing at the screen.'), 'info'); }
    this.late = 0; found(); this.arrive(door, items, link);
  }
  // Connects at once, so the code cannot run out while the files are being chosen.
  async arrive(door, items = [], link = null) {
    const mine = ++this.turn;
    this.hangUp(); this.items = items; this.limit = 0; this.set('joining');
    this.show(); this.note('handNote', ''); this.paintFiles();
    this.$('handTitle').textContent = T('Connecting');
    try {
      if (link && link.code) throw link;
      const { pc, dc, early } = link || await knock(door);
      if (mine !== this.turn) return pc.close();
      this.pc = pc; this.dc = dc;
      const hear = data => {
        let m; try { m = Object(JSON.parse(data)); } catch { return; }
        if (m.t === 'limit') { this.limit = +m.max || 0; this.$('handTitle').textContent = T`Send files to ${deviceName(String(m.device || '').slice(0, 40)) || T('this device')}`; this.paintFiles(); }
      };
      dc.onmessage = e => hear(e.data); early.forEach(hear);
      dc.onclose = () => { if (this.dc === dc && this.state === 'ready') this.lost(T('The other device stopped taking files, or the connection was lost.')); };
      this.set('ready'); this.paintFiles();
    } catch (err) { if (mine === this.turn) this.lost(err.code === 'no-answer' ? T('Someone else was quicker with this code. Scan the new one.') : this.unreachable()); }
  }
  lost(text) { this.hangUp(); this.set('off'); this.$('handTitle').textContent = T('Not connected'); this.note('handNote', text); this.$('handAgain').hidden = false; }
  set(state) { this.state = state; this.$('handAgain').hidden = true; this.$('handForm').hidden = state === 'sending' || state === 'over' || state === 'off'; this.$('handCard').hidden = state !== 'sending' && state !== 'over'; this.onState(); }
  paintFiles() {
    const { $, items } = this, size = items.reduce((n, i) => n + i.file.size, 0), over = this.limit && size > this.limit;
    this.fillList($('handList'), items, it => this.el('li', {}, this.nameOf(it), this.sizeOf(it.file.size)), 8);
    $('handPick').textContent = items.length ? T('Choose other files') : T('Choose files'); $('handPick').classList.toggle('quiet', !!items.length);
    $('handLimit').textContent = this.limit ? T`Up to ${this.fmtBytes(this.limit)} for one person.` : '';
    $('handLimit').classList.toggle('bad', !!over);
    $('handGo').disabled = !items.length || over || this.state !== 'ready';
  }
  async send() {
    const name = this.$('handName').value.trim().slice(0, 24), items = uniquePaths(this.items.map(i => i.path)).map((path, k) => ({ file: this.items[k].file, path }));
    try { localStorage.setItem('beam-name', name); } catch { /* storage is blocked */ }
    this.$('handGo').disabled = true;
    try { for (const it of items.slice(0, 500)) await it.file.slice(0, 1).arrayBuffer(); } catch { this.items = []; this.paintFiles(); return this.note('handNote', T('One of these files could not be read. Choose them again.')); }
    // The usual number of a transfer comes from its names and sizes. Two people can have the same, so here it is random.
    const manifest = { ...await describe(items), id: Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('') };
    const { pc, dc } = this, meter = new this.Meter(), card = this.$('handCard');
    let bar = null, last = '';
    this.note('handNote', ''); this.set('sending');
    const paint = this.throttled(() => {
      const { el } = this, head = (text, kind = '') => el('h2', { className: 'state ' + kind, textContent: text });
      if (out.state === 'sending') { if (!bar) { bar = new this.Progress(); card.replaceChildren(head(T('Sending')), bar.node, el('button', { className: 'link', textContent: T('Stop'), onclick: () => out.stop() })); } return bar.paint(out.sent, out.total, meter.rate, items[out.index].path); }
      if (last === out.state) return;
      last = out.state;
      card.replaceChildren(...{
        greeting: [head(T('Connected'))], asking: [head(T('Waiting for them to accept'))],
        done: [head(T('Handed in'), 'ok'), el('p', { textContent: `${plural(items.length, 'file')}, ${this.fmtBytes(out.total)}. ${T('Their copy is identical to yours.')}` })],
        declined: [head(T('They did not take these files'), 'bad')], stopped: [head(out.byMe ? T('You stopped') : T('They did not take these files'), 'bad')],
        lost: [head(T('Connection lost'), 'bad'), el('p', { textContent: T('Scan the code again and send once more.') })], failed: [head(T('Transfer stopped'), 'bad')],
      }[out.state]);
    });
    const out = new Outgoing(dc, manifest, items, name ? `${name} (${this.device})` : this.device, o => {
      if (o.state === 'sending') meter.add(o.sent);
      if (['done', 'declined', 'stopped', 'lost', 'failed'].includes(o.state) && this.state === 'sending') { this.set('over'); this.$('handAgain').hidden = false; setTimeout(() => pc.close(), 500); }
      queueMicrotask(paint);
    });
    this.out = out; paint();
  }
  hangUp() {
    if (this.out && !DONE.includes(this.out.state) && this.out.state !== 'declined') this.out.stop();
    const { pc } = this; this.pc = this.dc = this.out = null;
    if (pc) setTimeout(() => pc.close(), 500);
  }
  stop() { this.turn++; this.trying = false; if (this.state === 'off') return; this.hangUp(); this.items = []; this.state = 'off'; }
}
