import { drawQR, ScreenSender, SCREEN_LIMIT, SPEEDS, screenSeconds } from './screen.js';
import { Scanner, openCamera } from './scanner.js';
import { makeOffer, takeReply, makeReply, moreLinks, checkCode, readCode, offerText, replyText, LinkError } from './link.js';
import { Outgoing, Incoming, describe, baseName, cleanPath, uniquePaths, isProgram, forget } from './transfer.js';
import { freeSpace, hasRoom, newStore, removeOld, removeStored, isStored, storedBytes, keepForOthers, carried, carriedFile, stopCarrying } from './store.js';
import { makeZip, zipFits } from './zip.js';
import { decodeFrame, crc32, Receiver } from './fountain.js';
import { seal, unseal, opens, isSealed, newKey } from './seal.js';
import { readDoor } from './knock.js';
import { Board } from './board.js';
import { Present } from './present.js';
import { maybeShown } from './pages.js';
import { Collect, HandIn } from './collect.js';
import { TryIt } from './try.js';
import { T, plural, lang, LANGS, setLang, translatePage, deviceName } from './lang.js';

// Another site must not be able to put Beam in a frame and lead people's clicks.
if (window.top !== window.self) {
  document.body.textContent = 'Open Beam in its own tab.';
  throw new Error('framed');
}

const $ = id => document.getElementById(id);
translatePage();
$('lang').append(...Object.entries(LANGS).map(([value, textContent]) => Object.assign(document.createElement('option'), { value, textContent, lang: value, selected: value === lang })));
$('lang').onchange = () => setLang($('lang').value);
const BASE = location.origin + location.pathname.replace(/index\.html$/, '');
const START_HASH = location.hash;

// ---- small helpers
const KB = 1024, MB = KB * 1024, GB = MB * 1024;
const num = (n, digits) => (lang === 'en' ? n.toFixed(digits) : n.toFixed(digits).replace('.', ','));
const fmtBytes = n => n < KB ? T`${n} B` : n < MB ? T`${num(n / KB, 1)} KB` : n < GB ? T`${num(n / MB, 1)} MB` : T`${num(n / GB, 2)} GB`;
const fmtTime = s => s < 1 ? T('under a second') : s < 90 ? T`${Math.ceil(s)} s` : s < 5400 ? T`${Math.round(s / 60)} min` : s < 172800 ? T`${Math.round(s / 3600)} hours` : T`${Math.round(s / 86400)} days`;
const percent = (part, whole) => (whole ? Math.min(100, Math.floor(part / whole * 100)) : 100);
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(k => k != null));
  return node;
}
let toastTimer;
function toast(text) {
  $('toast').textContent = text; $('toast').className = 'on';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').className = ''; }, 3500);
}
function note(id, text, kind = 'bad') { const n = $(id); n.hidden = !text; n.className = 'note ' + kind; n.textContent = text || ''; }
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast(T('Copied')); } catch { prompt(T('Copy this'), text); }
}
// A long list comes a page at a time: thousands of rows at once would freeze a phone.
const PAGE = 100;
function fillList(list, files, row, first = PAGE) {
  let shown = 0;
  const more = el('button', { className: 'link' }), last = el('li', {}, more);
  const next = upTo => {
    const from = shown, left = files.length - (shown = Math.min(files.length, upTo));
    last.remove();
    // The new rows are kept here and not looked up by number: rows that were removed since then shift the numbers.
    const added = files.slice(from, shown).map(row);
    list.append(...added);
    if (left) { more.textContent = T`Show ${Math.min(left, PAGE)} more, ${left} not shown`; list.append(last); }
    return added[0];
  };
  more.onclick = () => { const row = next(shown + PAGE); (row.querySelector('button') || (last.isConnected ? more : list)).focus({ preventScroll: true }); };
  list.replaceChildren(); next(first);
  return list;
}
const nameOf = f => el('span', { className: 'name' }, f.path + ' ', isProgram(f.path) ? el('b', { className: 'tag', textContent: T('Program') }) : null);
const sizeOf = size => el('span', { className: 'size', textContent: fmtBytes(size) });
// Arriving unchanged and being safe to open are two different things, so programs get their own words.
function programNote(files) {
  const some = files.filter(f => isProgram(f.path)), names = some.slice(0, 3).map(f => baseName(f.path)).join(', ');
  if (!some.length) return null;
  const what = files.length === 1 ? T('This file is a program or can run one.') : some.length === 1 ? T`One of these files is a program or can run one: ${names}.` : T`${some.length} of these files are programs or can run one: ${names}${some.length > 3 ? '…' : ''}.`;
  return el('p', { className: 'note bad', textContent: what + ' ' + T('Beam checks that nothing changed on the way, not that it is safe to run. Open it only if you know the sender and expected it.') });
}
const DEVICE = (() => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  return /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux computer' : 'Device';
})();

const ERRORS = {
  'no-network': T('These two devices are not linked yet. Turn on a phone’s hotspot and join it from the other device, or put both on the same Wi-Fi, then try again. Internet is not needed.'),
  'bad-code': T('That is not a complete Beam code. Scan or copy it again.'),
  'other-reply': T('That reply belongs to a different code. Ask them to scan the code now on your screen.'),
  version: T('The two devices have different versions of Beam. Open the page on both while online, reload, and try again.'),
  unsupported: T('This browser cannot connect directly to another device. Try a current Chrome, Safari, Edge or Firefox, or send a small file with the camera.'),
  'no-camera': T('No camera was found here. You can type the code instead.'),
  'camera-blocked': T('The camera is blocked for this page. Allow it in the browser’s site settings, or type the code instead.'),
  'no-camera-api': T('This browser only opens the camera on an https page. You can type the code instead.'),
  unreachable: T('The devices could not reach each other. Check that both are on the same Wi-Fi. Guest and school Wi-Fi often blocks this: turn on a hotspot on one device, join it from the other, and try again. If the browser asks to use the local network, allow it.'),
  damaged: T('A file did not match the original after two tries. Send it again.'),
  full: T('The receiving device ran out of space. Free some up, then connect again: what arrived is kept.'),
  space: T('There is not enough free space on this device to make the locked copy.'),
  other: T('Something went wrong and the transfer stopped. Connect again to carry on.'),
};
const explain = err => ERRORS[err instanceof LinkError ? err.code : 'other'];

// ---- file types. Without one, Android saves a photo as unknown data and opens it as text.
const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml',
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint', apk: 'application/vnd.android.package-archive',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const typeFor = name => TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream';

// ---- what is running
let items = [];                            // [{ file, path }] to send
let chosen = [];                           // the same as picked, before any locking
let manifest = null;
let offer = null;                          // the code on screen, waiting for a reply
let peers = [];                            // devices being sent to
let inbound = null;                        // the transfer being received
let round = 0;                             // goes up whenever pending async work should be dropped
const replyScan = new Scanner($('replyVid'), text => onReplyText(text), $('replyOther'));
const recvScan = new Scanner($('recvVid'), (text, bytes) => onRecvCode(text, bytes), $('recvOther'));
const screen_ = new ScreenSender($('qr'), s => {
  $('screenStat').textContent = s.file.name + ', ' + fmtBytes(s.file.size) + '. ' + (s.frame <= s.file.K
    ? T`Shown ${percent(s.frame, s.file.K)}%` : T('Repeating for anyone who missed a part'));
});
const showScan = new Scanner($('showVid'), text => present.onCode(text), $('showCam'));
const present = new Present({ $, el, scanner: showScan, show: () => show('show'), isOpen: () => view === 'show', note, onState: () => stayAwake() });
const board = new Board({ $, el, base: BASE, onState: () => stayAwake(), leave: () => { if (view === 'board') history.back(); } });
const LIVE = ['greeting', 'asking', 'offered', 'checking', 'sending', 'receiving'];
const busy = () => present.busy || board.busy || collect.busy || handIn.busy || peers.some(p => LIVE.includes(p.out.state)) || !!(inbound && inbound.end && LIVE.includes(inbound.end.state));

let lock = null;
async function stayAwake() {
  const want = busy() || !!screen_.timer || !!recvScan.stream || !!replyScan.stream || !!showScan.stream || board.on || collect.on || handIn.busy || tryIt.on;
  document.body.classList.toggle('live', busy() || !!screen_.timer || !!optical || tryIt.on);
  try {
    if (want && !lock && document.visibilityState === 'visible') {
      lock = await navigator.wakeLock.request('screen');
      lock.onrelease = () => { lock = null; };
    } else if (!want && lock) await lock.release();
  } catch { lock = null; }
}
document.addEventListener('visibilitychange', stayAwake);
addEventListener('beforeunload', e => { if (busy() || collect.unsaved) e.preventDefault(); });

// ---- views
const VIEWS = ['home', 'files', 'direct', 'screen', 'seal', 'bag', 'open', 'recv', 'show', 'board', 'collect', 'hand', 'text', 'try', 'help'];
const STEPS = ['direct', 'screen', 'seal', 'show', 'text'];           // reached from the list of files, and Back returns to it
let view = 'home', level = (history.state && history.state.beam) || 0;
const deeper = () => history.pushState({ beam: ++level }, '');
function show(name) {
  if ((view === 'home' && name !== 'home') || (view === 'files' && STEPS.includes(name))) deeper();
  view = name;
  for (const v of VIEWS) $('v-' + v).hidden = v !== name;
  $('back').hidden = name === 'home'; $('howLink').hidden = name !== 'home'; $('lang').hidden = name !== 'home' && name !== 'help';
  document.body.dataset.view = name;
  scrollTo(0, 0);
  if (name !== 'home') $('v-' + name).querySelector('h1').focus({ preventScroll: true });
  if (name === 'help') drawPageCode();
}
function stopAll() {
  round++;
  replyScan.stop(); recvScan.stop(); screen_.stop();
  present.stop(); board.stop(); collect.stop(); handIn.stop(); tryIt.stop();
  if (offer) { offer.pc.close(); offer = null; }
  for (const p of peers) { if (LIVE.includes(p.out.state)) p.out.stop(); closeSoon(p.pc); }
  peers = [];
  dropInbound();
  locked = null; toOpen = null;
  stayAwake();
}
const closeSoon = pc => pc && setTimeout(() => pc.close(), 500);
function dropInbound() {
  if (!inbound) return;
  if (inbound.end && LIVE.includes(inbound.end.state)) inbound.end.stop();
  closeSoon(inbound.pc);
  inbound = null;
}
function leave() {
  if (busy() && !confirm(present.busy || board.busy ? T('Stop showing on the board?') : T('Stop the transfer? What has already arrived is kept for a day.'))) return false;
  if (collect.unsaved && !confirm(T`${plural(collect.unsaved, 'person')} handed in files you have not saved. Remove them from this device?`)) return false;
  if (view === 'seal' && locked && !confirm(T`Did you write the key down? Beam does not keep it: ${locked.key}`)) return false;
  stopAll();
  manifest = null;
  for (const id of ['peers', 'incoming', 'opened', 'openBar', 'sealBar']) $(id).replaceChildren();
  return true;
}
function goHome() {
  if (!leave()) return false;
  items = chosen = []; wayChosen = false;
  $('files').value = ''; $('folder').value = ''; $('text').value = '';
  show('home');
  removeOld().then(showStored); paintBag();
  return true;
}
// Back from a way of sending: the files stay chosen, so another way can be tried.
function goFiles() {
  if (!leave()) return false;
  items = chosen;
  show('files'); paintFiles();
  return true;
}
const toStart = () => history.go(-level);
$('back').onclick = () => history.back();
$('howLink').onclick = $('keepLink').onclick = () => show('help');
$('brand').onclick = e => { e.preventDefault(); if (view !== 'home') toStart(); };
addEventListener('popstate', () => {
  const from = level, to = (history.state && history.state.beam) || 0;
  level = to;
  if (view === 'home' || to > from) return;
  const up = to === from - 1 && STEPS.includes(view) && chosen.length;
  if (!(up ? goFiles() : goHome())) while (level < from) deeper();          // they chose to stay
  else if (!up && to) history.go(-to);
});

// ---- progress
class Meter {
  constructor() { this.marks = []; this.began = 0; }
  add(bytes) {
    const now = performance.now();
    if (!this.began) { this.began = now; this.first = bytes; }
    this.last = now;
    this.marks.push([now, bytes]);
    while (this.marks.length > 2 && now - this.marks[0][0] > 4000) this.marks.shift();
  }
  get rate() {
    if (this.marks.length < 2) return 0;
    const [t0, b0] = this.marks[0], [t1, b1] = this.marks[this.marks.length - 1];
    return t1 - t0 > 400 ? Math.max(0, (b1 - b0) / (t1 - t0) * 1000) : 0;
  }
  get seconds() { return (this.last - this.began) / 1000; }
}
class Progress {
  constructor() {
    this.pct = el('b', { className: 'pct' }); this.rate = el('span'); this.left = el('span', { className: 'soft' }); this.now = el('p', { className: 'now' });
    this.fill = el('div'); this.track = el('div', { className: 'bar' }, this.fill);
    this.node = el('div', { className: 'progress' }, el('div', { className: 'figures' }, this.pct, el('div', {}, this.rate, this.left)), this.track, this.now);
    this.track.setAttribute('role', 'progressbar');
    this.track.setAttribute('aria-valuemin', 0); this.track.setAttribute('aria-valuemax', 100);
  }
  paint(part, whole, rate, now) {
    const pct = percent(part, whole);
    this.pct.textContent = pct + '%';
    this.fill.style.width = (whole ? part / whole * 100 : 100) + '%';
    this.track.setAttribute('aria-valuenow', pct);
    this.rate.textContent = rate ? T`${fmtBytes(rate)}/s` : '';
    this.left.textContent = rate && part < whole ? T`${fmtTime((whole - part) / rate)} left` : T`${fmtBytes(part)} of ${fmtBytes(whole)}`;
    this.now.textContent = now || '';
  }
}
// Repaints at most once a frame, however many chunks arrive.
function throttled(paint) {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    const run = () => { if (queued) { queued = false; paint(); } };
    requestAnimationFrame(run); setTimeout(run, 250);      // the timer covers a hidden tab
  };
}

// Reports a dropped connection, giving a short dip in the Wi-Fi time to recover.
function watch(pc, onState) {
  let timer;
  pc.addEventListener('connectionstatechange', () => {
    clearTimeout(timer);
    if (pc.connectionState === 'failed') onState('lost');
    else if (pc.connectionState === 'disconnected') { onState('shaky'); timer = setTimeout(() => onState('lost'), 12000); }
    else if (pc.connectionState === 'connected') onState('fine');
  });
}

// ---- choosing files
function addFiles(list) {
  const known = new Set(items.map(i => i.path + '|' + i.file.size + '|' + i.file.lastModified));
  for (const { file, path } of list) {
    const p = cleanPath(path);
    if (!known.has(p + '|' + file.size + '|' + file.lastModified)) items.push({ file, path: p });
  }
  const paths = uniquePaths(items.map(i => i.path));
  items = items.map((it, i) => ({ file: it.file, path: paths[i] }));
  if (items.length) { show('files'); paintFiles(); }
}
let wayChosen = false;
const LOCKED = /\.beam$/;
for (const r of document.querySelectorAll('[name=way]')) r.onchange = () => { wayChosen = true; paintGo(); };
const total = () => items.reduce((n, i) => n + i.file.size, 0);
const allLocked = () => items.length > 0 && items.every(i => LOCKED.test(i.path));
const withKey = () => way() === 'screen' && !allLocked() && $('whoKey').checked;
function paintFiles() {
  fillList($('fileList'), items, it => {
    const li = el('li', {}, nameOf(it), sizeOf(it.file.size), el('button', { className: 'link', textContent: T('Remove'), ariaLabel: T`Remove ${it.path}`, onclick: () => {
      items = items.filter(x => x !== it);
      if (!items.length) return history.back();
      const next = li.nextElementSibling || li.previousElementSibling;
      li.remove(); paintWays();
      if (next) next.querySelector('button').focus({ preventScroll: true });
    } }));
    return li;
  });
  paintWays();
}
const BIG = 100 * MB;
function paintWays() {
  $('fileTotal').textContent = `${plural(items.length, 'file')}, ${fmtBytes(total())}`;
  const size = total(), fits = size > 0 && size <= SCREEN_LIMIT && !(items.length > 1 && items.every(i => LOCKED.test(i.path))), radio = $('wayScreen').querySelector('input');
  radio.disabled = !fits;
  $('waySeal').parentElement.hidden = $('who').hidden = allLocked();
  $('wayBoardBox').hidden = !items.every(i => maybeShown(i.path));
  if ($('wayBoardBox').hidden && way() === 'board') wayChosen = false;
  // How much room it takes is known now, so say it now and not when the transfer stops.
  $('directNote').textContent = size < BIG ? T('Big files too') : T`Needs ${fmtBytes(2 * size)} free there`;
  $('sealNote').textContent = size < BIG ? T('Big files too') : T`Needs ${fmtBytes(3 * size)} free there`;
  // Pick the camera unless it would mean minutes of filming; a choice made by hand stays.
  if (!fits || !wayChosen) (fits && size <= 700 * KB ? radio : $('wayDirect').querySelector('input')).checked = true;
  // A camera misses some codes, so allow a quarter more than the bare minimum.
  $('screenNote').textContent = fits ? T`About ${fmtTime(Math.max(3, 1.25 * screenSeconds(size, ...SPEEDS[speed])))}` : T('Only up to 5 MB');
  paintGo();
  note('goError', '');
}
const way = () => document.querySelector('[name=way]:checked').value;
function paintGo() { $('go').textContent = way() === 'board' ? T('Scan the board’s code') : way() === 'seal' ? T('Lock the files') : way() === 'direct' ? T('Connect') : withKey() ? T('Lock and continue') : allLocked() ? T('Show the code') : T('Show to everyone here'); }
$('whoAll').onchange = $('whoKey').onchange = paintGo;
$('pick').onclick = $('addMore').onclick = () => $('files').click();
$('pickFolder').onclick = () => $('folder').click();
// Words instead of a file. They travel as a small text file, so every way of sending works for them.
$('addText').onclick = $('sendText').onclick = () => { chosen = items; show('text'); note('textNote', ''); $('text').focus(); };
$('textPaste').onclick = async () => {
  try { $('text').setRangeText(await navigator.clipboard.readText(), $('text').selectionStart, $('text').selectionEnd, 'end'); $('text').focus(); } catch { note('textNote', T('The browser did not let Beam read what you copied. Hold the box and choose Paste.')); }
};
$('textDone').onclick = () => {
  const text = $('text').value;
  if (!text.trim()) return $('text').focus();
  const names = new Set(items.map(i => i.path)); let name = 'text.txt';
  for (let n = 2; names.has(name); n++) name = `text ${n}.txt`;
  $('text').value = '';
  const it = { file: new File([text], name, { type: 'text/plain' }), path: name };
  if (chosen.length) { chosen = [...chosen, it]; history.back(); } else addFiles([it]);
};
$('files').onchange = e => { addFiles([...e.target.files].map(file => ({ file, path: file.name }))); e.target.value = ''; };
$('folder').onchange = e => {
  const files = [...e.target.files];
  if (!files.length) toast(T('That folder has no files in it'));
  addFiles(files.map(file => ({ file, path: file.webkitRelativePath || file.name }))); e.target.value = '';
};
async function readEntry(entry, out) {
  if (entry.isFile) out.push({ file: await new Promise((ok, no) => entry.file(ok, no)), path: entry.fullPath });
  else {
    const reader = entry.createReader();
    for (;;) {
      const some = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!some.length) break;
      for (const e of some) await readEntry(e, out);
    }
  }
}
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', async e => {
  e.preventDefault(); document.body.classList.remove('over');
  if (view !== 'home' && view !== 'files') return;
  const entries = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean), out = [];
  try { for (const en of entries) await readEntry(en, out); } catch { toast(T('Some of those files could not be read')); }
  addFiles(out);
});
$('go').onclick = async () => {
  $('go').disabled = true;
  try {
    // Reading one byte of each file finds the ones that have moved or been
    // deleted before anyone starts scanning.
    for (const it of items.slice(0, 500)) await it.file.slice(0, 1).arrayBuffer().catch(() => { throw new Error('unreadable:' + it.path); });
    chosen = items;
    if (way() === 'board') present.begin(items.map(i => i.file));
    else if (way() === 'screen' && !withKey()) await startScreen();
    else if (way() !== 'direct') await startSeal();
    else {
      manifest = await describe(items);
      show('direct'); await startOffer();
    }
  } catch (err) {
    const m = String(err.message || err);
    note('goError', m.startsWith('unreadable:') ? T`“${m.slice(11)}” could not be read. Choose it again.` : ERRORS[m] || ERRORS.other);
  }
  $('go').disabled = false;
};

// ---- sending directly
async function startOffer(replacing = null) {
  const mine = ++round;
  if (offer) { offer.pc.close(); offer = null; }
  $('pairing').hidden = false; $('directActions').hidden = $('verify').hidden = true;
  $('directTitle').textContent = replacing ? T('Reconnect the device') : peers.length ? T('Connect one more device') : T('Connect the other device');
  note('pairNote', ''); $('replyText').value = '';
  $('offerQr').hidden = true; $('replyView').hidden = false;
  // The camera comes first on purpose. While it is allowed, the browser also
  // reveals the addresses that hotspots and offline networks need.
  let stream = null, trouble = null;
  try { stream = await openCamera(); } catch (err) { trouble = err; }
  if (mine !== round) { if (stream) stream.getTracks().forEach(t => t.stop()); return; }
  $('replyView').hidden = !stream;
  $('byText').open = !stream;
  $('replyHint').textContent = stream ? '' : explain(trouble);
  try {
    const link = await makeOffer();
    if (mine !== round) { link.pc.close(); if (stream) stream.getTracks().forEach(t => t.stop()); return; }
    offer = Object.assign(link, { replacing, text: offerText(link.code, BASE) });
    $('offerQr').hidden = false;
    drawQR($('offerQr'), offer.text, { level: 'M' });
    if (stream) await replyScan.start(stream);
  } catch (err) {
    if (stream) stream.getTracks().forEach(t => t.stop());
    pairingFailed(explain(err));
  }
  stayAwake();
}
function pairingFailed(text) {
  $('pairing').hidden = true; replyScan.stop();
  note('pairNote', text);
  $('pairNote').append(' ', el('button', { className: 'btn', textContent: T('Try again'), onclick: () => startOffer() }));
  if (peers.length) $('directActions').hidden = false;
}
$('copyOffer').onclick = () => offer && copy(offer.text);
$('replyForm').onsubmit = e => {
  e.preventDefault();
  if (!onReplyText($('replyText').value.trim(), true)) note('pairNote', ERRORS['bad-code']);
};
function onReplyText(text, typed) {
  // The other device has no camera, or collects files from many: its code is enough.
  const door = readDoor(text);
  if (door && door.kind === 'd') {
    const mine = items, now = round, found = () => { replyScan.stop(); stopAll(); };
    if (typed) { found(); handIn.arrive(door, mine); } else handIn.follow(text, door, { say: (words, kind) => now === round && note('pairNote', words, kind), found, items: mine });
    return true;
  }
  const got = readCode(text);
  if (!got || !offer || offer.taken) return false;
  if (got.kind === 'offer') {
    if (typed || text !== offer.text) note('pairNote', T('That is a sending code. Their reply appears after they scan yours.'));
    return true;
  }
  connectPeer(got, typed);
  return true;
}
async function connectPeer(reply, typed) {
  const link = offer;
  link.taken = true;
  try { await takeReply(link, reply); } catch (err) { link.taken = false; return note('pairNote', explain(err)); }
  if (navigator.vibrate) navigator.vibrate(60);
  replyScan.stop(); offer = null;
  note('pairNote', T('Code read. Connecting…'), 'ok');
  $('pairing').hidden = true;
  const { pc, dc, replacing } = link;
  const slow = setTimeout(() => { if (dc.readyState !== 'open') { pc.close(); pairingFailed(ERRORS.unreachable); } }, 20000);
  const mine = round;
  const opened = async () => {
    clearTimeout(slow);
    note('pairNote', '');
    const check = await checkCode(pc);
    // A scanned reply came from the device in front of the camera. A typed one may have been
    // changed on its way here, so nothing is said to the other side until a person has compared.
    if (typed && !await sameLetters(check, dc)) { pc.close(); if (mine === round) pairingFailed(T('Stopped. Nothing was sent.')); return; }
    if (mine !== round) return pc.close();
    $('directTitle').textContent = T('Sending');
    $('directActions').hidden = false; $('sendOther').hidden = true;
    addPeer(pc, dc, replacing, link.hosts, check);
    stayAwake();
  };
  // On a busy device the channel can open before takeReply() has returned.
  if (dc.readyState === 'open') opened(); else dc.addEventListener('open', opened, { once: true });
}
function sameLetters(check, dc) {
  $('directTitle').textContent = T('Check the connection');
  $('verify').hidden = false; $('verifyCode').textContent = check;
  return new Promise(done => {
    $('verifyYes').onclick = () => done(true);
    $('verifyNo').onclick = () => done(false);
    dc.addEventListener('close', () => done(false));
  }).finally(() => { $('verify').hidden = true; });
}
function addPeer(pc, dc, replacing, hosts, check) {
  const peer = replacing || { n: peers.length + 1, card: el('article', { className: 'card' }) };
  if (!replacing) { peers.push(peer); $('peers').append(peer.card); }
  peer.pc = pc; peer.check = check; peer.meter = new Meter(); peer.shaky = false; peer.bar = null;
  const repaint = throttled(() => paintPeer(peer));
  peer.out = new Outgoing(dc, manifest, items, DEVICE, out => {
    if (out.state === 'sending') peer.meter.add(out.sent);
    if (!LIVE.includes(out.state)) {
      if (!offer && peers.every(p => p.out.state === 'done')) $('directTitle').textContent = T('Sent');
      $('sendOther').hidden = busy();
      stayAwake(); if (out.state !== 'stopped') closeSoon(pc);
    }
    repaint();
  }, moreLinks(hosts));
  watch(pc, s => { if (s === 'lost') peer.out.end('lost'); peer.shaky = s === 'shaky'; repaint(); });
}
function paintPeer(peer) {
  const { out, card, meter } = peer, who = deviceName(out.device) || T`Device ${peer.n}`;
  const head = (text, kind = '') => el('h2', { className: 'state ' + kind, textContent: text });
  if (out.state === 'sending') {
    if (!peer.bar) {
      peer.bar = new Progress();
      card.replaceChildren(peer.title = head(''), peer.bar.node, el('button', { className: 'link', textContent: T('Stop'), onclick: () => peer.out.stop() }));
    }
    peer.title.textContent = peer.shaky ? T`Weak connection to ${who}, waiting for it to return` : T`Sending to ${who}`;
    return peer.bar.paint(out.sent, out.total, meter.rate, items[out.index].path);
  }
  peer.bar = null;
  const again = el('button', { className: 'btn', textContent: T('Reconnect'), onclick: () => { peer.card.replaceChildren(head(T`Waiting to reconnect ${who}`)); startOffer(peer); } });
  const pct = percent(out.sent, out.total);
  const body = {
    greeting: () => [head(T('Connected'))],
    asking: () => [head(T`Connected to ${who}`), el('p', { textContent: T('Waiting for them to accept.') }), lettersNote(peer.check)],
    done: () => [head(out.skipped.length ? T`Sent, with files missing, to ${who}` : T`Delivered to ${who}`, out.skipped.length ? 'bad' : 'ok'),
      el('p', { textContent: fmtBytes(out.total) + took(meter, out.total) + '. ' + (out.skipped.length ? '' : T('Their copy is identical to yours.')) }),
      missing(out.skipped, items)],
    declined: () => [head(T`${who} declined the files`, 'bad')],
    stopped: () => [head(out.byMe ? T('You stopped this transfer') : T`${who} stopped the transfer`, 'bad'), again],
    lost: () => [head(T`Connection lost at ${pct}%`, 'bad'), el('p', { textContent: T('What arrived is kept. Reconnect and it carries on from there.') }), again],
    failed: () => [head(T('Transfer stopped'), 'bad'), el('p', { textContent: ERRORS[out.reason] || ERRORS.other }), again],
  }[out.state];
  card.replaceChildren(...body().filter(Boolean));
}
// " in 12 s, 8.1 MB/s on average", once there is something to measure
const took = (meter, total) => (meter.seconds >= 1 ? T` in ${fmtTime(meter.seconds)}, ${fmtBytes((total - (meter.first || 0)) / meter.seconds)}/s on average` : '');
const lettersNote = check => el('p', { className: 'soft', textContent: check && T`Both screens should show ${check}` });
const missing = (skipped, list) => (skipped.length ? el('p', { className: 'note bad', textContent: T`Could not be read on the sending device: ${skipped.map(i => list[i].path).join(', ')}` }) : null);
$('another').onclick = () => startOffer();
$('sendOther').onclick = toStart;

// ---- sending by screen only
async function startScreen() {
  let name = baseName(items[0].path), blob = items[0].file;
  if (items.length > 1) { name = 'beam-files.zip'; blob = await makeZip(items.map(i => ({ path: i.path, data: i.file, mtime: i.file.lastModified }))); }
  screen_.source = { name, bytes: new Uint8Array(await blob.arrayBuffer()) };
  $('screenWho').textContent = allLocked() ? T('Anyone can film it, but only the key opens it.') : T('Anyone who can see this screen can take the file.');
  show('screen'); runScreen(true);
}
// The speed that worked last time is the best guess for next time.
let speed = 'normal';
try { const s = localStorage.getItem('beam-speed'); if (SPEEDS[s]) speed = s; } catch { /* storage is blocked */ }
function runScreen(reload) {
  const [blockSize, fps] = SPEEDS[speed];
  if (reload) screen_.load(screen_.source.name, screen_.source.bytes, blockSize);
  screen_.start(fps);
  $('screenToggle').textContent = T('Stop');
  stayAwake();
}
for (const r of document.querySelectorAll('[name=speed]')) {
  r.checked = r.value === speed;
  r.onchange = () => { speed = r.value; try { localStorage.setItem('beam-speed', speed); } catch { /* storage is blocked */ } runScreen(true); };
}
$('screenToggle').onclick = () => {
  if (screen_.timer) { screen_.stop(); $('screenToggle').textContent = T('Start again'); stayAwake(); } else runScreen(true);
};
$('full').hidden = !document.fullscreenEnabled;
$('full').onclick = () => $('stage').requestFullscreen().catch(() => { $('full').hidden = true; });

// ---- locked files, for someone else to carry
let locked = null, toOpen = null;
async function startSeal() {
  const mine = ++round, key = newKey(), bar = new Progress(), meter = new Meter(), size = total(), crowd = way() === 'screen';
  if (!await hasRoom(size * 1.01)) throw new Error('space');
  locked = null;
  show('seal'); $('sealTitle').textContent = T('Locking the files'); $('sealed').hidden = true; $('sealBar').replaceChildren(bar.node);
  bar.paint(0, size, 0);
  const store = await newStore();
  let blob;
  try {
    blob = await seal(items, key, store, part => {
      if (mine !== round) throw new Error('left');
      meter.add(part * size); bar.paint(part * size, size, meter.rate);
    });
  } catch (err) {
    store.discard();
    if (mine !== round) return;
    show('files'); paintFiles();
    throw new Error(err.name === 'QuotaExceededError' ? 'space' : 'other');
  }
  store.end();
  // The real names stay inside. Outside is only what the sender wants carriers to read.
  const to = crowd ? '' : $('sealFor').value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim();
  const name = `${to ? T`For ${to}` : 'locked-' + newKey().slice(0, 4)}.beam`;
  locked = { key, file: new File([blob], name, { type: 'application/octet-stream' }) };
  $('sealBar').replaceChildren(); $('sealed').hidden = false; $('sealTitle').textContent = crowd ? T('Write this key down') : T('The receiver needs both of these');
  $('keyTitle').hidden = crowd;
  $('keyText').textContent = crowd ? T('It opens the file after they have filmed it. Tell it only to the people who may open it. Beam does not keep it.')
    : T('Tell it to the receiver separately. It only opens the file, it does not bring it. Write it down: Beam does not keep it.');
  $('sealCode').textContent = key; $('sealInfo').textContent = `${name}, ${fmtBytes(blob.size)}`;
  $('sealShow').hidden = !crowd; $('sealCarry').hidden = crowd;
  $('smsCode').hidden = crowd || !/phone/i.test(DEVICE); $('smsCode').href = 'sms:?&body=' + encodeURIComponent(keyMessage());
}
const takeLocked = () => { items = [{ file: locked.file, path: locked.file.name }]; locked = null; };
// The person who gets the key may never have seen Beam, so the message says what to do with it.
// Plain letters and under 160 of them, to fit one SMS: that way a key arrives where there is no internet.
const keyMessage = () => T`Beam key: ${locked.key}\nIt opens the .beam file you get separately: ${BASE}#open`;
$('copyCode').onclick = () => copy($('sealCarry').hidden ? locked.key : keyMessage());
$('saveSealed').onclick = () => saveBlob(locked.file, locked.file.name);
$('sealShow').onclick = () => { takeLocked(); startScreen(); };
$('handOver').onclick = () => {
  if (!confirm(T`Write this key down first. Beam does not keep it: ${locked.key}`)) return;
  takeLocked(); chosen = items; wayChosen = false;
  history.back();                          // to the list, which now holds the locked file
};
// ---- carrying locked files for other people
function paintBag() {
  const all = carried();
  $('bagLink').hidden = !all.length;
  $('bagLink').textContent = T`${plural(all.length, 'locked file')} here`;
  $('bagTitle').textContent = T`${plural(all.length, 'locked file')} here`;
  $('bagList').replaceChildren(...all.map(f => el('li', {},
    el('span', { className: 'name', textContent: f.name.replace(LOCKED, '') }), el('span', { className: 'size', textContent: fmtBytes(f.size) }),
    el('button', { className: 'link', textContent: T('Open'), ariaLabel: T`Open ${f.name}`, onclick: async () => openSealed(await carriedFile(f)) }),
    el('button', { className: 'link', textContent: T('Save'), ariaLabel: T`Save ${f.name}`, onclick: async () => saveBlob(await carriedFile(f), f.name) }),
    el('button', { className: 'link', textContent: T('Remove'), ariaLabel: T`Remove ${f.name}`, onclick: async () => {
      if (!confirm(T`Remove “${f.name}” from this device? If nobody else carries it, it will not arrive.`)) return;
      await stopCarrying(f); paintBag(); if (!carried().length && view === 'bag') history.back();
    } }))));
}
$('bagLink').onclick = () => { paintBag(); show('bag'); };
$('bagPass').onclick = async () => {
  try { items = []; addFiles((await Promise.all(carried().map(carriedFile))).map(file => ({ file, path: file.name }))); } catch { toast(T('One of these files is no longer stored here')); }
};

// Finds a key in whatever was pasted, such as the whole message it came in.
const findKey = text => (/(?:^|[^0-9A-Z])((?:[0-9A-Z]{4}[-\u2013 ]){3}[0-9A-Z]{4})(?![0-9A-Z])/i.exec(text) || /^\s*([0-9A-Z]{16})\s*$/i.exec(text) || [])[1];
$('openSealed').onclick = () => startOpen();
$('pickSealed').onclick = () => $('sealedFile').click();
$('sealedFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openSealed(f, view === 'open' ? $('openCode').value : ''); };
function startOpen(file = null, key = '') {
  round++; recvScan.stop(); stayAwake(); toOpen = file;
  if (view !== 'open') show('open');
  $('openTitle').textContent = T('Open a locked file'); $('openPick').hidden = $('openForm').hidden = false; $('openCode').value = key;
  $('openName').hidden = !file; $('openName').textContent = file ? `${file.name}, ${fmtBytes(file.size)}` : '';
  $('pickSealed').textContent = file ? T('Choose another file') : T('Choose the locked file'); $('pickSealed').classList.toggle('quiet', !!file);
  $('opened').replaceChildren(); $('openBar').replaceChildren(); note('openNote', '');
  if (file) $('openCode').focus();
}
async function openSealed(file, key) {
  if (!await isSealed(file).catch(() => false)) return toast(T('That is not a file locked by Beam. Its name ends in .beam'));
  startOpen(file, key);
}
$('openForm').onsubmit = async e => {
  e.preventDefault();
  if (!toOpen) return note('openNote', T('Choose the locked file first. If you only have a key, ask the sender for the file too: the key does not bring it.'));
  const mine = ++round, bar = new Progress(), meter = new Meter(), { size } = toOpen, key = findKey($('openCode').value) || $('openCode').value;
  $('openGo').disabled = true; note('openNote', '');
  const store = await newStore();
  try {
    if (!await hasRoom(size)) throw new Error('space');
    const files = await unseal(toOpen, key, store, part => {
      if (mine !== round) throw new Error('left');
      if (!bar.node.isConnected) $('openBar').replaceChildren(bar.node);
      meter.add(part * size); bar.paint(part * size, size, meter.rate);
    });
    store.end();
    if (mine !== round) return;
    $('openForm').hidden = $('openPick').hidden = true; $('openTitle').textContent = T('Opened');
    const card = el('article', { className: 'card' });
    $('opened').replaceChildren(card);
    await paintFinished(card, files.map((f, i) => ({ ...f, file: async () => new File([await store.file(i)], baseName(f.path), { type: f.type || typeFor(f.path), lastModified: f.mtime || undefined }) })),
      `${plural(files.length, 'file')}, ${fmtBytes(files.reduce((n, f) => n + f.size, 0))}` + '. ' + T('Nothing was changed on the way.'), null, false, store.onDisk && store.id);
  } catch (err) {
    store.discard();
    if (mine === round) note('openNote', SEAL_ERRORS[err.name === 'QuotaExceededError' ? 'space' : err.message] || T('This file could not be opened.'));
  } finally { $('openBar').replaceChildren(); $('openGo').disabled = false; }
};
const SEAL_ERRORS = {
  'wrong-key': T('This key does not open the file. Check it with the sender.'),
  space: T('There is not enough free space on this device to open the file.'),
  damaged: T('The file was damaged or cut short on the way. Ask for another copy.'),
  version: T('This file was locked by a newer Beam. Open Beam once with internet to update it.'),
};

// ---- receiving
let optical = null, joinCode = null;
function openRecv() { show('recv'); startRecvScan(); }
function recvPanel(name) { for (const p of ['Join', 'Scan', 'Reply']) $('recv' + p).hidden = p !== name; }
async function startRecvScan() {
  const mine = ++round;
  optical = null;
  recvPanel('Scan'); note('recvNote', '');
  $('recvTitle').textContent = T('Point at the sender’s screen');
  $('recvVid').parentElement.hidden = $('recvMore').hidden = $('recvPaste').hidden = false; $('offerForm').hidden = $('recvCam').hidden = true;
  try {
    const stream = await openCamera();
    if (mine !== round) return stream.getTracks().forEach(t => t.stop());
    await recvScan.start(stream);
  } catch (err) {
    if (mine !== round) return;
    typeCode();
    note('recvNote', explain(err));
  }
  stayAwake();
}
$('recv').onclick = openRecv;
$('rescan').onclick = () => { dropInbound(); startRecvScan(); };
function typeCode() {
  recvScan.stop();
  $('recvTitle').textContent = T('Type the code');
  $('recvVid').parentElement.hidden = $('recvPaste').hidden = true; $('offerForm').hidden = $('recvCam').hidden = $('recvMore').hidden = false;
}
$('recvCam').onclick = () => startRecvScan();
$('recvPaste').onclick = () => { round++; typeCode(); note('recvNote', ''); $('offerInput').focus(); };
$('offerForm').onsubmit = async e => {
  e.preventDefault();
  const text = $('offerInput').value.trim(), got = readCode(text), key = findKey(text);
  if (key && !got) {
    // The locked file may have come earlier. Then the key alone is enough.
    const mine = ++round, kept = carried();
    if (kept.length) note('recvNote', T('Looking for the file this key opens…'), 'info');
    for (const f of kept.reverse()) {
      const file = await carriedFile(f).catch(() => null), fits = file && await opens(file, key).catch(() => false);
      if (mine !== round) return;
      if (fits) { startOpen(file, key); return $('openForm').requestSubmit(); }
    }
    startOpen(null, key);
    return note('openNote', T('That is a key. The locked file it opens is not on this device yet. Choose it if you saved it elsewhere, or ask the sender for it: a key does not bring the file.'), 'info');
  }
  if (!got || got.kind !== 'offer') return note('recvNote', ERRORS['bad-code']);
  answer(got);
};

function onRecvCode(text, bytes) {
  const frame = decodeFrame(bytes);
  if (frame) return takeFrame(frame);
  const door = readDoor(text);
  if (door && door.kind === 'd') { const mine = round; return handIn.follow(text, door, { say: (words, kind) => mine === round && note('recvNote', words, kind), found: () => { recvScan.stop(); round++; } }); }
  if (door) { recvScan.stop(); round++; return present.arrive(door); }
  const got = readCode(text);
  if (got && got.kind === 'offer') return answer(got);
  if (got) return note('recvNote', T('That is a reply code. Scan the code on the device that is sending.'));
  if (text === BASE || text === BASE + '#receive') return note('recvNote', T('That code only opens this page. Ask the sender to choose files and show the next code.'), 'ok');
  if (!optical) note('recvNote', T('That is not a Beam code.'));
}

async function answer(code) {
  const mine = ++round;
  note('recvNote', T('Code read. Preparing a reply…'), 'ok');
  if (navigator.vibrate) navigator.vibrate(60);
  // Keep the camera open until the reply is ready: see startOffer.
  const stream = recvScan.stream;
  recvScan.stream = null;                  // stops reading, leaves the camera on
  try {
    const link = await makeReply(code);
    if (mine !== round) return link.pc.close();
    dropInbound();
    inbound = { pc: link.pc, hosts: link.hosts, meter: new Meter(), card: el('article', { className: 'card' }) };
    note('recvNote', '');
    recvPanel('Reply');
    $('recvTitle').textContent = T('Hold this up to the sender’s camera');
    const text = replyText(link);
    drawQR($('replyQr'), text, { level: 'M' });
    $('copyReply').onclick = () => copy(text);
    const here = inbound;
    link.channel.then(dc => {
      if (inbound !== here) return;
      here.letters = lettersNote('');
      checkCode(link.pc).then(check => here.letters.replaceWith(here.letters = lettersNote(check)));
      attach(here, dc);                    // at once: the sender may already be talking
    });
  } catch (err) {
    if (mine === round) { recvPanel('Scan'); typeCode(); note('recvNote', explain(err)); $('recvNote').append(' ', retryScan(T('Try again'))); }
  } finally {
    if (stream) stream.getTracks().forEach(t => t.stop());
    $('recvVid').srcObject = null;
  }
}
const retryScan = text => el('button', { className: 'btn', textContent: text, onclick: () => { $('incoming').replaceChildren(); startRecvScan(); } });

function attach(here, dc) {
  $('recvReply').hidden = true;
  $('recvTitle').textContent = T('Receiving');
  $('incoming').replaceChildren(here.card);
  const repaint = throttled(() => paintIncoming(here));
  let last = '';
  here.end = new Incoming(dc, DEVICE, end => {
    if (end.state === 'receiving') here.meter.add(end.got);
    if (end.state === 'offered' && end.again) return end.accept();
    if (end.state !== last) { last = end.state; stayAwake(); if (!LIVE.includes(end.state) && end.state !== 'stopped') closeSoon(here.pc); }
    repaint();
  }, moreLinks(here.hosts));
  watch(here.pc, s => { if (s === 'lost') here.end.end('lost'); here.shaky = s === 'shaky'; repaint(); });
  stayAwake();
}

function paintIncoming(here) {
  const { end, card, meter } = here, who = deviceName(end.device) || T('the other device');
  const head = (text, kind = '') => el('h2', { className: 'state ' + kind, textContent: text });
  if (end.state === 'receiving' || end.state === 'checking') {
    if (!here.bar) {
      here.bar = new Progress();
      card.replaceChildren(here.title = head(''), here.bar.node, el('button', { className: 'link', textContent: T('Stop'), onclick: () => end.stop() }));
    }
    here.title.textContent = here.shaky ? T('Connection is weak, waiting for it to return')
      : end.state === 'checking' ? T('Checking what already arrived') : T`Receiving from ${who}`;
    return here.bar.paint(end.got, end.total, meter.rate, end.manifest.files[end.index].path);
  }
  if (here.shown === end.state) return;     // keep buttons and previews in place
  here.shown = end.state; here.bar = null;
  const again = retryScan(T('Scan again'));
  if (end.state === 'greeting') return card.replaceChildren(head(T('Connected')), here.letters);
  if (end.state === 'offered') return paintOffered(here, head);
  if (end.state === 'done') {
    const time = took(meter, end.total);
    const got = end.done.map(i => ({ ...end.manifest.files[i], file: () => end.file(i, typeFor), place: end.store.onDisk && (async () => ({ id: end.manifest.id, i })) }));
    $('recvTitle').textContent = T('Received');
    return paintFinished(card, got, `${plural(got.length, 'file')}, ${fmtBytes(got.reduce((n, f) => n + f.size, 0))}` + time + '. ' + (got.length ? T('Identical to the original.') : ''),
      missing(end.skipped, end.manifest.files), true, end.store.onDisk && end.manifest.id);
  }
  card.replaceChildren(...({
    stopped: () => [head(end.byMe ? T('You stopped this transfer') : T`${who} stopped the transfer`, 'bad'), again],
    lost: () => [head(T`Connection lost at ${percent(end.got, end.total)}%`, 'bad'),
      el('p', { textContent: T('What arrived is kept. Ask the sender to tap Reconnect, then scan their new code to carry on.') }), again],
    failed: () => [head(T('Transfer stopped'), 'bad'), el('p', { textContent: ERRORS[end.reason] || ERRORS.other }), again],
  }[end.state])());
}

async function paintOffered(here, head) {
  const { end, card } = here, { files, total: size } = end.manifest, need = size - end.saved;
  const accept = el('button', { className: 'btn big', textContent: end.saved ? T('Continue receiving') : T('Accept'), onclick: async () => {
    accept.disabled = true;
    // Browsers that hold back space give more once the person agrees to keep it.
    if (!warn.hidden && navigator.storage && navigator.storage.persist) await navigator.storage.persist().catch(() => {});
    end.accept();
  } });
  const warn = el('p', { className: 'note bad', hidden: true });
  card.replaceChildren(...[head(T`${deviceName(end.device) || T('A device')} wants to send ${plural(files.length, 'file')}, ${fmtBytes(size)}`),
    fillList(el('ul', { className: 'files', tabIndex: -1 }), files, f => el('li', {}, nameOf(f), sizeOf(f.size)), 8), programNote(files), here.letters,
    size >= BIG && end.store.onDisk ? el('p', { textContent: T`It needs ${fmtBytes(2 * size)} free here: once while it arrives and once when you save it.` }) : null,
    end.saved ? el('p', { textContent: T`${fmtBytes(end.saved)} arrived earlier and is still here.` }) : null, warn,
    el('p', { className: 'row' }, accept, el('button', { className: 'link', textContent: T('Decline'), onclick: () => end.decline() }))].filter(Boolean));
  const space = await freeSpace(), room = await hasRoom(need);
  if (space < need) warn.textContent = T`This needs ${fmtBytes(need)}, but the browser only has ${fmtBytes(Math.max(0, space))} free for it. Free up space first.`;
  else if (!room && end.store.onDisk) warn.textContent = T`This needs ${fmtBytes(need)}, and the browser does not have that much room here. Free up space first.`;
  else if (!end.store.onDisk && size > 300 * MB) warn.textContent = T('This window keeps files in memory, often because it is a private window. A file this large may not fit. Use a normal window.');
  warn.hidden = !warn.textContent;
  if (!warn.hidden) accept.textContent = T('Try anyway');
}

// ---- finished files
// A program gets a question of its own before it lands among the downloads.
function allowed(files) {
  const some = files.filter(f => isProgram(f.path)).map(f => baseName(f.path));
  return !some.length || confirm(T`This can run code on your device: ${some.slice(0, 5).join(', ')}${some.length > 5 ? '…' : ''}. Save it only if you know the sender and expected it.`);
}
function saveBlob(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
}
function preview(file) {
  const kind = file.type.split('/')[0], src = URL.createObjectURL(file);
  const m = kind === 'image' ? el('img', { src, alt: '' }) : el(kind, { src, controls: true, preload: 'metadata' });
  m.onerror = () => m.remove();
  return m;
}
async function paintFinished(card, files, summary, extra, more = true, stored = null) {
  const save = async (f, btn) => {
    if (!allowed([f])) return;
    btn.disabled = true;
    try { saveBlob(await f.file(), baseName(f.path)); btn.textContent = T('Save again'); unsaved.delete(f); } catch { toast(T('That file is no longer stored here')); }
    btn.disabled = false;
  };
  const unsaved = new Set(files), rows = new Map();
  const row = f => {
    const isLocked = LOCKED.test(f.path), btn = el('button', { className: 'btn small' + (isLocked ? ' quiet' : ''), textContent: T('Save'), ariaLabel: T`Save ${f.path}` });
    btn.onclick = () => save(f, btn);
    const unlock = isLocked ? el('button', { className: 'btn small', textContent: T('Open'), onclick: async () => openSealed(await f.file()) }) : null;
    return el('li', {}, nameOf(f), sizeOf(f.size), btn, unlock);
  };
  const keep = f => rows.get(f) || rows.set(f, row(f)).get(f);        // a row remembers that it was saved
  const list = fillList(el('ul', { className: 'files' }), files, keep);
  const find = files.length > PAGE ? el('input', { type: 'search', autocomplete: 'off', oninput: throttled(() => {
    const word = find.value.trim().toLowerCase(), hits = word ? files.filter(f => f.path.toLowerCase().includes(word)) : files;
    fillList(list, hits, keep);
    if (!hits.length) list.append(el('li', { textContent: T('No file with that name') }));
  }) }) : null;
  const shown = el('div', { className: 'previews' });
  let all = null;
  const fitsZip = zipFits(files.map(f => ({ path: f.path, data: f })));
  if (files.length > 1 && fitsZip) {
    all = el('button', { className: 'btn big', textContent: T('Save all as one .zip') });
    all.onclick = async () => {
      if (!allowed(files)) return;
      all.disabled = true;
      try {
        const blobs = [], size = files.reduce((n, f) => n + f.size, 0);
        for (const f of files) blobs.push({ path: f.path, data: await f.file(), mtime: f.mtime });
        let done = 0;
        saveBlob(await makeZip(blobs, n => { done += n; all.textContent = T`Packing ${percent(done, size)}%`; }), 'beam-files.zip');
        unsaved.clear();
      } catch { toast(T('Packing failed. Save the files one by one')); }
      all.textContent = T('Save all as one .zip'); all.disabled = false;
    };
  }
  let carry = null;
  if (files.every(f => LOCKED.test(f.path) && f.place)) {
    const take = el('button', { className: 'btn quiet', textContent: T('Keep it') });
    carry = el('div', { className: 'stack' }, el('p', { textContent: T('No key yet, or is it for someone else? Keep it in Beam, also after you close it. The key opens it later, and you can pass it on.') }), take);
    take.onclick = async () => {
      take.disabled = true;
      try {
        const places = new Map();
        for (const f of files) { const { id, i } = await f.place(); places.set(id, [...(places.get(id) || []), { i, name: baseName(f.path), size: f.size }]); }
        for (const [id, list] of places) if (!keepForOthers(id, list)) throw new Error('full');
        take.textContent = T('Kept'); if (copy_) copy_.remove(); paintBag(); toast(T('Kept. You will find it on the start page'));
      } catch { take.disabled = false; toast(T('It could not be kept here. Save it instead')); }
    };
  }
  // The browser's own copy: how long it stays, and a way to be rid of it now.
  const again = more && el('button', { className: 'link', textContent: T('Receive more'), onclick: () => { $('incoming').replaceChildren(); startRecvScan(); } });
  const wipe = stored && el('button', { className: 'link', textContent: T('Remove it now'), onclick: async () => {
    const left = unsaved.size;
    if (left && !confirm((left === files.length ? T('Nothing is saved yet.') : T`Not saved yet: ${plural(left, 'file')}.`) + ' ' + T('Remove the copy anyway?'))) return;
    wipe.disabled = true;
    if (!await dropCopy(stored)) { wipe.disabled = false; return toast(T('It could not be removed. Close other Beam tabs and try again')); }
    card.replaceChildren(...[el('h2', { className: 'state ok', textContent: T('Removed from this browser') }), el('p', { textContent: T('Files you saved are still in your downloads.') }), again].filter(Boolean));
  } });
  const copy_ = el('p', { className: 'soft copy', textContent: stored ? T('Beam also keeps a copy in this browser for a day.') : T('Save it before you leave this page. Beam keeps no copy here.') }, wipe ? ' ' : null, wipe || null);
  card.replaceChildren(...[el('h2', { className: 'state ' + (extra ? 'bad' : 'ok'), textContent: extra ? T('Arrived, with files missing') : files.length > 1 ? T('All files arrived') : T('Your file arrived') }),
    el('p', { textContent: summary }), extra, programNote(files), all,
    !fitsZip && files.length > 1 ? el('p', { textContent: T('They do not fit in one .zip, which holds up to 4 GB. Save them one by one.') }) : null,
    find && el('label', { className: 'field', textContent: T('Find a file by name') }, find), list, carry, copy_, shown, again].filter(Boolean));
  // A short text can be read and copied right here. It is shown as plain letters: an address in it is not a link.
  for (const f of files.filter(x => /\.txt$/i.test(x.path) && x.size <= 64 * KB).slice(0, 4)) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await (await f.file()).arrayBuffer());
      shown.append(el('div', { className: 'text' }, el('pre', { textContent: text, tabIndex: 0 }), el('button', { className: 'btn small quiet', textContent: T('Copy the text'), onclick: () => copy(text) })));
    } catch { /* not a text in UTF-8: it is saved like any file */ }
  }
  for (const f of files.filter(x => /^(image|video|audio)\//.test(x.type || typeFor(x.path))).slice(0, 4)) {
    try { shown.append(preview(await f.file())); } catch { /* no preview */ }
  }
}

// ---- receiving by screen only
function takeFrame(frame) {
  if (!optical) {
    optical = { rx: new Receiver(), meter: new Meter(), bar: new Progress(), card: el('article', { className: 'card' }) };
    optical.card.append(optical.bar.node);
    $('incoming').replaceChildren(optical.card);
    $('recvTitle').textContent = T('Hold still'); $('recvMore').hidden = true;
    note('recvNote', '');
  }
  const { rx, meter, bar, card } = optical, dec = rx.take(frame), { meta } = dec;
  clearTimeout(optical.quiet); note('recvNote', '');
  optical.quiet = setTimeout(() => { if (optical && optical.rx === rx) note('recvNote', T('No codes for a few seconds. Move closer until the code fills the picture, hold still and avoid glare. If it keeps stopping, ask them for a slower speed.'), 'info'); }, 4000);
  if (!meta) return bar.paint(0, 1, 0, '');
  const got = Math.min(meta.fileSize, dec.solved * meta.blockSize);
  meter.add(got);
  bar.paint(got, meta.fileSize, meter.rate, cleanPath(meta.fileName));
  if (!dec.complete) return;
  clearTimeout(optical.quiet); recvScan.stop(); stayAwake(); recvPanel(''); optical = null;
  const bytes = dec.assemble(), name = baseName(cleanPath(meta.fileName));
  if (crc32(bytes) !== meta.crc) {
    return card.replaceChildren(el('h2', { className: 'state bad', textContent: T('The file came through damaged') }), retryScan(T('Scan again')));
  }
  if (navigator.vibrate) navigator.vibrate(60);
  $('recvTitle').textContent = T('Received');
  const file = new File([bytes], name, { type: typeFor(name) });
  paintFinished(card, [{ path: name, size: bytes.length, type: file.type, file: async () => file, place: async () => {
    const store = await newStore();
    if (!store.onDisk) throw new Error('memory only');
    await store.open(0, 0); await store.write(bytes.slice().buffer); await store.close(); store.end();
    return { id: store.id, i: 0 };
  } }],
    T`${fmtBytes(bytes.length)} in ${fmtTime(meter.seconds)}.` + ' ' + T('Identical to the original.'));
}

// ---- opened from a scanned code
function openFromLink() {
  const got = readCode(location.href), door = readDoor(location.href);
  const open = location.hash === '#open';
  if (location.hash === '#board') return view === 'board' || (view !== 'home' && busy()) ? undefined : openBoard();
  if (location.hash === '#shared') { history.replaceState(null, '', BASE); return takeShared(); }
  if (got || door || open || location.hash === '#receive') history.replaceState(null, '', BASE);
  if (door) return view !== 'home' && busy() ? toast(T('Finish the current transfer first, then scan again')) : door.kind === 'd' ? handIn.arrive(door) : present.arrive(door);
  if (open) return view !== 'home' && busy() ? toast(T('Finish the current transfer first')) : startOpen();
  if (location.hash === '' && START_HASH === '#receive' && !got) return openRecv();
  if (!got || got.kind !== 'offer') return;
  joinCode = got;
  if (view !== 'home' && busy()) return toast(T('Finish the current transfer first, then scan again'));
  round++; show('recv'); recvPanel('Join'); note('recvNote', '');
  $('recvTitle').textContent = T('Connect to the sender');
}
$('joinBtn').onclick = async () => {
  $('joinBtn').disabled = true;
  try { recvScan.stream = await openCamera(); } catch { /* it may still connect on ordinary Wi-Fi */ }
  await answer(joinCode);
  $('joinBtn').disabled = false;
};
addEventListener('hashchange', openFromLink);

// Files that another app handed over with Share. They are read into the page and not kept.
async function takeShared() {
  if (view !== 'home' && busy()) return toast(T('Finish the current transfer first'));
  try {
    const cache = await caches.open('beam-shared'), list = [];
    for (const key of await cache.keys()) {
      const r = await cache.match(key), name = decodeURIComponent(r.headers.get('x-name')), blob = await r.blob();
      list.push({ path: name, file: new File([blob], name, { type: blob.type, lastModified: +r.headers.get('x-modified') || Date.now() }) });
    }
    await caches.delete('beam-shared');
    if (list.length) { items = []; addFiles(list); } else toast(T('Nothing was shared'));
  } catch { toast(T('The shared files could not be read')); }
}
if ('caches' in window && START_HASH !== '#shared') caches.delete('beam-shared').catch(() => {});       // left behind if the app closed too early

// ---- many people hand in files
const kit = { $, el, base: BASE, device: DEVICE, Meter, Progress, throttled, fmtBytes, fillList, nameOf, sizeOf, programNote, saveBlob, allowed, typeFor, toast, note, dropCopy, onState: () => stayAwake() };
const collect = new Collect({ ...kit, unlock: () => openCamera().then(s => s.getTracks().forEach(t => t.stop()), () => {}) });
const handIn = new HandIn({ ...kit, show: () => show('hand'), unreachable: () => ERRORS.unreachable, scanAgain: () => { handIn.stop(); openRecv(); } });

// ---- both parts on one device
const tryIt = new TryIt({ ...kit, fmtTime });
$('tryIt').onclick = () => { show('try'); tryIt.start(); };

// ---- a phone and a board
$('toBoard').onclick = () => present.choose();
$('beBoard').onclick = () => openBoard();
$('collectLink').onclick = () => { stopAll(); show('collect'); collect.open(); };
// The address of this page can be bookmarked, so that the board opens ready to start.
function openBoard() {
  if (view !== 'home' && !leave()) return;
  if (location.hash) history.replaceState(history.state, '', BASE);
  show('board'); board.paintSetup();
  history.replaceState(history.state, '', BASE + '#board');
}

// ---- the start page
function drawPageCode() { drawQR($('pageQr'), BASE, { level: 'M' }); }
async function showStored() {
  const n = await storedBytes();
  $('stored').hidden = n < 1;
  $('storedText').textContent = T`Copies in this browser now: ${fmtBytes(n)}.`;
}
// Removes one transfer's copy, unless a locked file in it is being kept.
async function dropCopy(id) {
  if (carried().some(f => f.id === id)) return false;
  forget(id);
  await removeStored(name => name === id);
  return !await isStored(id);
}
$('clearStored').onclick = async () => {
  if (!confirm(T('Remove these copies now? Files you saved, and locked files you chose to keep, stay.'))) return;
  const mine = new Set(carried().map(f => f.id));
  await removeStored(id => { if (mine.has(id)) return false; forget(id); return true; });
  showStored();
};
addEventListener('resize', throttled(() => {
  if (view === 'help') drawPageCode();
  if (offer && !$('pairing').hidden) drawQR($('offerQr'), offer.text, { level: 'M' });
}));

// How to get back here with no internet, for the browser this is.
let installer = null, installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; paintKeep(); });
addEventListener('appinstalled', () => { installer = null; installed = true; paintKeep(); });
// Links in chats often open in the chat app's own browser, which keeps things apart from the real one.
const inside = !installed && (/; wv\)|Telegram|FBAN|FBAV|Instagram|Line\//.test(navigator.userAgent) || (/iPhone|iPad|iPod/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent)));
function paintKeep() {
  const ua = navigator.userAgent, apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const forgets = T('Without the icon, Safari may forget Beam after a week without use.');
  const text = t => el('p', { textContent: t });
  $('install').hidden = !installer || inside;
  $('keepLink').hidden = installed || !!installer;
  $('keepLink').textContent = apple || /Android/.test(ua) ? T('Add to home screen') : T('How to reopen it');
  $('keepHow').replaceChildren(...(
    installed ? [text(T('Beam is installed here. Open it from its icon, with or without internet.'))]
    : inside ? [text(T('You opened this page inside another app. Open it in Chrome or Safari instead, so that it is kept there.')),
      el('button', { className: 'btn quiet', textContent: T('Copy the link'), onclick: () => copy(BASE) })]
    : installer ? [el('button', { className: 'btn', textContent: T('Install Beam'), onclick: () => installer.prompt() }), text(T('This adds an icon, so there is no address to remember.'))]
    : apple ? [text(T('Tap Share, then Add to Home Screen. Open Beam from the new icon once while you still have internet.') + ' ' + forgets)]
    : /Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrom|Edg/.test(ua) ? [text(T('In the menu bar choose File, then Add to Dock. Open Beam from the new icon once while you still have internet.') + ' ' + forgets)]
    : /Android/.test(ua) ? [text(T('To add an icon, open the browser’s menu and tap Add to Home screen.'))]
    : [text(T('Bookmark this page. With no internet, open the bookmark or type the same address.'))]));
}

$('install').onclick = () => installer.prompt();

async function goOffline() {
  const say = text => { $('offline').textContent = text; };
  if (!('serviceWorker' in navigator)) return say(T('This window cannot keep Beam for offline use'));
  const had = !!navigator.serviceWorker.controller;
  // A new version takes over at once, unless something is going on.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && view === 'home') location.reload(); });
  try {
    await navigator.serviceWorker.register('sw.js');
    const { active } = await navigator.serviceWorker.ready;
    // "Ready" is only said after every file has been found in the store.
    const kept = what => new Promise(done => { const { port1, port2 } = new MessageChannel(); port1.onmessage = e => done(e.data); active.postMessage(what, [port2]); });
    if (!await kept('app')) throw new Error('not saved');
    // Ask not to be cleared when space runs low. Firefox would show a question for this, so not there.
    if (navigator.storage && navigator.storage.persist && !/Firefox/.test(navigator.userAgent)) navigator.storage.persist().catch(() => {});
    const ready = inside ? T('Open this page in Chrome or Safari to keep it') : T('Ready to open offline');
    if (navigator.connection && navigator.connection.saveData) return say(ready);        // the rest comes when it is needed
    say(inside ? ready : T('Ready to open offline. Saving what opens PDFs and slides…'));
    await kept('viewers');
    say(ready);
  } catch { say(T('Not saved for offline use yet. Reload while online')); }
}

// ---- begin
openFromLink();
removeOld().then(showStored);
paintBag();
paintKeep();
goOffline();
