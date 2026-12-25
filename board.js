// The board: a screen in front of a class that shows what one phone sends it.
//
// It has no camera, and nobody has to touch it once it is started. It shows a
// code; the first phone that scans it takes the board, the code disappears, and
// pages arrive as pictures. No other phone can get in until that one is done.
import { openDoor, doorText, answerDoor } from './knock.js';
import { checkCode } from './link.js';
import { drawQR } from './screen.js';
import { T } from './lang.js';

const TURN = 120000, GRACE = 20000;        // a code lives two minutes, and a little longer for a phone that is just reading it
const WAIT_BACK = 60000;                   // how long a lost phone may take to come back
const IDLE = 300000;                       // a phone that connected but shows nothing
const MAX_PICTURE = 16 * 1048576, MAX_SIDE = 4096, KEEP = 8;
const KNOWN = 'beam-phones', MODE = 'beam-board';
const load = (key, other) => { try { return JSON.parse(localStorage.getItem(key)) ?? other; } catch { return other; } };
const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* it lasts until the page closes */ } };

export class Board {
  constructor({ $, el, base, onState, leave }) {
    Object.assign(this, { $, el, base, onState });
    this.on = false; this.doors = []; this.guest = null; this.pictures = new Map(); this.turn = 0;
    this.phones = load(KNOWN, []); this.only = load(MODE, 'any') === 'mine';
    $('boardAny').checked = !this.only; $('boardMine').checked = this.only;
    $('boardAny').onchange = $('boardMine').onchange = () => { this.only = $('boardMine').checked; save(MODE, this.only ? 'mine' : 'any'); this.paintSetup(); };
    $('boardGo').onclick = () => this.start();
    $('boardAdd').onclick = () => this.start(true);
    $('boardStop').onclick = () => this.stopGuest();
    $('boardLeave').onclick = () => { this.stop(); leave(); };
    $('boardFull').onclick = () => this.fill();
    $('board').addEventListener('pointermove', () => this.stir());
    $('board').addEventListener('pointerdown', () => this.stir());
    document.addEventListener('fullscreenchange', () => { this.paintFull(); this.drawCode(); });
    addEventListener('resize', () => { if (this.on) { this.drawCode(); this.tellSize(); } });
  }
  get busy() { return this.on && !!this.guest; }

  // ---- before the lesson
  paintSetup() {
    const { $, el } = this;
    $('boardPhones').hidden = !this.only;
    $('boardGo').disabled = this.only && !this.phones.length;
    $('boardKnown').replaceChildren(...this.phones.map(p => el('li', {}, el('span', { className: 'name', textContent: T`Phone ${p.letters}` }), el('span', { className: 'size', textContent: p.added }),
      el('button', { className: 'link', textContent: T('Remove'), ariaLabel: T`Remove ${T`Phone ${p.letters}`}`, onclick: () => { this.phones = this.phones.filter(x => x !== p); save(KNOWN, this.phones); this.paintSetup(); } }))));
    $('boardKnown').hidden = !this.phones.length;
  }

  // ---- on and off
  // One press starts it. It is also the person's agreement that a phone may show things here,
  // and the browser wants a press before it lets a page fill the screen.
  start(adding = false) {
    this.on = true; this.adding = adding;
    this.$('board').hidden = false;
    document.documentElement.classList.add('board-on');
    this.fill();
    this.free();
  }
  stop() {
    if (!this.on) return;
    this.on = false; this.turn++;
    this.tell({ t: 'end' }); this.wipe(); this.closeDoors(); this.drop();
    this.$('board').hidden = true;
    document.documentElement.classList.remove('board-on');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.paintSetup(); this.onState();
  }
  fill() {
    const box = this.$('board');
    if (box.requestFullscreen && !document.fullscreenElement) box.requestFullscreen().catch(() => {});
    this.paintFull();
  }
  paintFull() { this.$('boardFull').hidden = !document.fullscreenEnabled || !!document.fullscreenElement; }
  stir() {
    this.$('board').classList.add('stirred');
    clearTimeout(this.calm); this.calm = setTimeout(() => this.$('board').classList.remove('stirred'), 4000);
  }
  // state: code | linking | first | page | hidden | lost | ask
  set(state, text = '') {
    if (!this.on) return;
    this.state = state;
    const box = this.$('board'), code = state === 'code' || state === 'lost';
    box.dataset.state = state;
    this.$('boardCode').hidden = !code;
    this.$('boardPage').hidden = state !== 'page';
    this.$('boardSay').hidden = state !== 'linking' && state !== 'first' && state !== 'ask';
    this.$('boardSay').firstElementChild.textContent = text;
    this.$('boardAsk').hidden = state !== 'ask';
    this.$('boardStop').hidden = !this.guest;
    this.$('boardLeave').hidden = !!this.guest;
    this.$('boardLead').textContent = state === 'lost' ? T('Connection lost') : this.adding ? T('Add the teacher’s phone') : T('Choose a file in Beam and scan this code');
    this.$('boardMore').textContent = state === 'lost' ? T('The page is hidden. Only the same phone can continue: it reconnects by itself, or scan this code with it.')
      : this.adding ? T('On that phone, open Beam, press Receive and scan this code.') : T('On the phone: Show on a board, then the file. It appears here by itself.');
    if (code) this.drawCode();
    this.onState();
  }
  drawCode() {
    const box = this.$('boardQr');
    if (!this.on || this.$('boardCode').hidden || !this.code) { box.hidden = true; return; }
    box.hidden = false;
    drawQR(box, this.code, { level: 'M' });
  }

  // ---- the code on the screen
  closeDoors() { clearTimeout(this.rotate); for (const d of this.doors.splice(0)) d.pc.close(); this.code = null; }
  closeDoor(door) { this.doors = this.doors.filter(d => d !== door); door.pc.close(); }
  // Everything of the last phone is gone and the board waits for the next.
  free() {
    this.turn++; clearTimeout(this.timer); clearTimeout(this.idle);
    this.drop(); this.wipe(); this.closeDoors();
    this.set('code');
    this.hang();
  }
  async hang(again = false) {
    const mine = this.turn;
    let door = null;
    while (!door) {
      try { door = await openDoor(); } catch (err) {
        if (mine !== this.turn || !this.on) return;
        this.$('boardStatus').textContent = err.code === 'unsupported' ? T('This browser cannot be a board. Use a current Chrome or Edge.') : T('This screen is not on a network yet. Turn on the phone’s hotspot and join it from here. Internet is not needed.');
        await new Promise(done => setTimeout(done, 2500));
      }
      if (mine !== this.turn || !this.on) { if (door) door.pc.close(); return; }
    }
    const old = this.doors.slice();
    this.doors.push(door);
    this.code = doorText(door.code, this.base);
    this.$('boardStatus').textContent = this.guest ? '' : T('Ready');
    this.drawCode();
    this.listen(door);
    setTimeout(() => { for (const d of old) if (d !== this.spare) this.closeDoor(d); }, again ? GRACE : 0);
    this.rotate = setTimeout(() => { if (mine === this.turn && (this.state === 'code' || this.state === 'lost')) this.hang(true); }, TURN);
  }
  async listen(door) {
    const mine = this.turn;
    let slow;
    const print = await answerDoor(door, {
      onKnock: () => {
        if (this.state !== 'code' || mine !== this.turn) return;
        this.set('linking', T('Connecting'));
        // Somebody reached the door but never came in. A new code, then.
        slow = setTimeout(() => { if (mine === this.turn && this.state === 'linking' && !this.guest) this.free(); }, 9000);
      },
      pause: () => (door === this.spare && this.state !== 'lost' ? 600 : 180),
    }).catch(() => null);
    clearTimeout(slow);
    if (!print || !this.on || !this.doors.includes(door)) return;
    if (this.guest && this.guest.print !== print) return this.refuse(door, 'taken');
    if (!this.guest && this.only && !this.adding && !this.phones.some(p => p.print === print)) return this.refuse(door, 'stranger');
    this.enter(door, print);
  }
  // The phone is told why, over the encrypted link, and the board goes on as before.
  async refuse(door, why) {
    this.doors = this.doors.filter(d => d !== door);
    const { dc, pc } = door;
    await opened(dc);
    try { dc.send(JSON.stringify({ t: 'no', why })); } catch { /* it has gone */ }
    setTimeout(() => pc.close(), 700);
    if (!this.on) return;
    if (this.guest) { if (door === this.spare) this.makeSpare(); else if (this.state === 'lost') this.hang(); } else this.free();
  }

  // ---- the phone that has the board
  async enter(door, print) {
    const back = !!this.guest, mine = ++this.turn;
    clearTimeout(this.timer); clearTimeout(this.rotate);
    this.doors = this.doors.filter(d => d !== door);
    if (back) { const old = this.guest.pc; old.onconnectionstatechange = null; old.close(); }
    this.guest = { print, pc: door.pc, dc: door.dc, coming: null };
    this.closeDoors(); this.spare = null;
    if (!back) this.set('linking', T('Connecting'));
    const { pc, dc } = door;
    dc.onmessage = e => { if (this.guest && this.guest.dc === dc) this.hear(e.data); };
    dc.onclose = () => { if (this.guest && this.guest.dc === dc) this.lost(); };
    pc.onconnectionstatechange = () => {
      if (!this.guest || this.guest.pc !== pc) return;
      if (pc.connectionState === 'connected' && this.state === 'lost') this.found();
      else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') this.lost();
    };
    if (!await opened(dc)) { if (mine === this.turn) this.free(); return; }
    if (mine !== this.turn) return;
    if (this.adding) return this.askToAdd(print, pc, mine);
    this.tellSize(true);
    if (back) this.found();
    else { this.set('first', T('Preparing the first page')); this.idle = setTimeout(() => this.free(), IDLE); }
    this.makeSpare();
  }
  async askToAdd(print, pc, mine) {
    const letters = await checkCode(pc);
    if (mine !== this.turn) return;
    this.tell({ t: 'adding', letters });
    this.set('ask', T`Add this phone? It should show ${letters}`);
    this.$('boardYes').onclick = () => {
      this.phones = this.phones.filter(p => p.print !== print).concat({ print, letters, added: new Date().toLocaleDateString() }); save(KNOWN, this.phones);
      this.only = this.$('boardMine').checked = true; save(MODE, 'mine');
      this.tell({ t: 'added' });
      setTimeout(() => { if (mine === this.turn) this.stop(); }, 500);
    };
    this.$('boardNo').onclick = () => { this.tell({ t: 'end' }); setTimeout(() => { if (mine === this.turn) this.stop(); }, 500); };
    this.$('boardYes').focus();
  }
  // A second door, whose address goes to the phone over the encrypted link. If the
  // connection breaks, the phone comes back through it without a new scan.
  async makeSpare() {
    const mine = this.turn, door = await openDoor().catch(() => null);
    if (!door) return;
    if (mine !== this.turn || !this.guest) return door.pc.close();
    this.spare = door; this.doors.push(door);
    this.tell({ t: 'spare', code: doorText(door.code, this.base) });
    this.listen(door);
  }
  lost() {
    if (this.state === 'lost') return;
    this.before = this.state;
    this.set('lost');
    this.hang();
    this.timer = setTimeout(() => this.free(), WAIT_BACK);
  }
  found() {
    clearTimeout(this.timer); clearTimeout(this.rotate);
    for (const d of this.doors.slice()) if (d !== this.spare) this.closeDoor(d);
    this.code = null;
    if (this.state !== 'lost') return;
    const { before } = this;
    if (before === 'page' && !this.pictures.has(this.shown)) this.set('first', T('Preparing the first page')); else this.set(before === 'lost' || !before ? 'first' : before, before === 'first' ? T('Preparing the first page') : '');
  }
  stopGuest() {
    this.tell({ t: 'end' });
    const { guest } = this;
    this.guest = null;
    if (guest) { guest.pc.onconnectionstatechange = null; guest.dc.onclose = null; setTimeout(() => guest.pc.close(), 400); }
    this.free();
  }
  drop() {
    const { guest } = this;
    this.guest = null; this.spare = null; this.adding = this.adding && !guest;
    if (guest) { guest.pc.onconnectionstatechange = null; guest.dc.onclose = null; setTimeout(() => guest.pc.close(), 400); }
  }
  wipe() {
    for (const p of this.pictures.values()) p.close();
    this.pictures.clear(); this.shown = this.wanted = this.before = null;
    const page = this.$('boardPage');
    page.width = page.height = 1;          // an empty canvas forgets what was on it
  }
  tell(message) { const dc = this.guest && this.guest.dc; try { if (dc && dc.readyState === 'open') dc.send(JSON.stringify(message)); } catch { /* it has gone */ } }
  tellSize(first = false) {
    if (!this.guest) return;
    const dpr = devicePixelRatio || 1, w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
    // Full screen arrives a moment after the press, and turning a tablet changes the size as well.
    if (first || w !== this.w || h !== this.h) { this.w = w; this.h = h; this.tell({ t: 'board', w, h }); }
  }

  // ---- what the phone says. Only these few things are understood, and only pictures are accepted.
  hear(data) {
    const { guest } = this;
    if (typeof data !== 'string') return this.take(data);
    let m;
    try { m = JSON.parse(data.length < 4000 ? data : ''); } catch { return this.stopGuest(); }
    if (m.t === 'picture') {
      if (guest.coming || !Number.isInteger(m.key) || !(m.size > 0 && m.size <= MAX_PICTURE)) return this.stopGuest();
      guest.coming = { key: m.key, size: m.size, parts: [], got: 0 };
      if (Array.isArray(m.keep)) for (const [key, p] of this.pictures) if (!m.keep.includes(key) && key !== this.shown) { p.close(); this.pictures.delete(key); }
    } else if (m.t === 'show') { this.wanted = m.key; this.paint(); }
    else if (m.t === 'hide') { if (this.state === 'page' || this.state === 'hidden') this.set(m.on ? 'hidden' : 'page'); this.veiled = !!m.on; }
    else if (m.t === 'end') this.free();
  }
  async take(bytes) {
    const { guest } = this, c = guest.coming;
    if (!c || c.got + bytes.byteLength > c.size) return this.stopGuest();
    c.parts.push(bytes); c.got += bytes.byteLength;
    if (c.got < c.size) return;
    guest.coming = null;
    const blob = new Blob(c.parts, { type: 'image/jpeg' }), head = new Uint8Array(c.parts[0].slice(0, 3));
    if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return this.stopGuest();
    const picture = await createImageBitmap(blob).catch(() => null);
    if (!picture || picture.width > MAX_SIDE || picture.height > MAX_SIDE) return this.guest === guest && this.stopGuest();
    if (this.guest !== guest) return picture.close();
    this.pictures.set(c.key, picture);
    for (const [key, p] of this.pictures) if (this.pictures.size > KEEP && key !== this.shown && key !== c.key) { p.close(); this.pictures.delete(key); }
    this.paint();
  }
  paint() {
    const picture = this.pictures.get(this.wanted), page = this.$('boardPage');
    if (!picture || this.state === 'lost' || this.state === 'ask') return;
    clearTimeout(this.idle);
    const key = this.wanted;
    if (key !== this.shown) {
      page.width = picture.width; page.height = picture.height;
      page.getContext('2d').drawImage(picture, 0, 0);
      this.shown = key;
    }
    const target = this.veiled ? 'hidden' : 'page';
    if (this.state !== target) this.set(target);
    // Two frames later the picture is really on the screen, which is what the phone wants to know.
    const done = () => { if (this.shown === key) this.tell({ t: 'shown', key }); };
    requestAnimationFrame(() => requestAnimationFrame(done));
  }
}
const opened = (dc, ms = 9000) => new Promise(done => {
  if (dc.readyState === 'open') return done(true);
  dc.addEventListener('open', () => done(true), { once: true });
  dc.addEventListener('close', () => done(false), { once: true });
  setTimeout(() => done(dc.readyState === 'open'), ms);
});
