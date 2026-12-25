// Drives the real pages in Chromium: node test/e2e.mjs [scenario ...]
// Needs Playwright (npm i -g playwright). The camera is replaced by a canvas
// showing a picture of the other page's screen, so every QR code is really
// drawn, filmed and read. The network is this computer talking to itself, or
// with BEAM_NETNS=one,two a link between two network namespaces: the sender's
// browser runs in the first and the receivers' in the second.
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(execFileSync('npm', ['root', '-g']).toString().trim() + '/playwright')); }

const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-e2e-'));
const MIME = { '.wasm': 'application/wasm', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
let asked = 0;                             // requests the site has answered
const serve = () => http.createServer((q, r) => {
  asked++;
  const p = path.join(ROOT, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) { r.statusCode = 404; return r.end(); }
  r.setHeader('content-type', MIME[path.extname(p)] || 'text/plain'); fs.createReadStream(p).pipe(r);
});
const listen = async s => { await new Promise(ok => s.listen(0, ok)); return `http://localhost:${s.address().port}/`; };
if (process.argv[2] === '--serve') { serve().listen(8400); await new Promise(() => {}); }
const NETNS = (process.env.BEAM_NETNS || '').split(',').filter(Boolean);
const server = serve(), URL_ = NETNS.length ? 'http://localhost:8400/' : await listen(server);
// With a profile folder the browser keeps files on the disk, as a person's own does. Without one it is a private window.
const launch = (ns, profile, more) => {
  const start = o => (profile ? chromium.launchPersistentContext(profile, { ...o, ...more }) : chromium.launch(o));
  const options = { env: { ...process.env, LANG: 'C.UTF-8' }, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] };
  if (!ns) return start({ channel: 'chromium', ...options });
  const run = path.join(TMP, 'chromium-' + ns);
  fs.writeFileSync(run, `#!/bin/sh\nexec nsenter --net=/run/netns/${ns} ${process.env.CHROMIUM || '/opt/pw-browsers/chromium'} "$@"\n`, { mode: 0o755 });
  return start({ executablePath: run, ...options, args: [...options.args, '--headless=new'] });
};
const sites = NETNS.map(ns => spawn('nsenter', [`--net=/run/netns/${ns}`, process.execPath, import.meta.filename, '--serve'], { stdio: 'ignore' }));
if (NETNS.length) await new Promise(ok => setTimeout(ok, 700));
const browsers = NETNS.length ? await Promise.all(NETNS.map(ns => launch(ns))) : [await launch()];
const profiles = [];
let made = 0;                              // in each scenario the first device is the sender

const sleep = ms => new Promise(ok => setTimeout(ok, ms));
const sha = f => new Promise(ok => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))); });
function assert(ok, what) { if (!ok) throw new Error(what); }
function make(name, size) {
  const f = path.join(TMP, name); fs.mkdirSync(path.dirname(f), { recursive: true });
  const fd = fs.openSync(f, 'w');
  for (let left = size; left > 0; left -= 16777216) fs.writeSync(fd, crypto.randomBytes(Math.min(left, 16777216)));
  fs.closeSync(fd); return f;
}

async function device({ camera = true, viewport = { width: 390, height: 844 }, sw = 'block', url = URL_, profile = false, ...more } = {}) {
  const n = made++ ? browsers.length - 1 : 0, options = { viewport, acceptDownloads: true, serviceWorkers: sw, permissions: camera ? ['camera'] : [], ...more };
  const ctx = profile ? await launch(NETNS[n], path.join(TMP, 'profile-' + made), options) : await browsers[n].newContext(options);
  if (profile) { profiles.push(ctx); ctx.profile = path.join(TMP, 'profile-' + made); }
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') page.errors.push(m.text()); });
  await page.addInitScript(camera => {
    if (!navigator.mediaDevices) return;    // about:blank
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const cv = document.createElement('canvas'); cv.width = 1280; cv.height = 720;
    const c = cv.getContext('2d'); let img = null;
    setInterval(() => { c.fillStyle = '#556'; c.fillRect(0, 0, 1280, 720); if (img) { c.save(); c.translate(640, 360); c.rotate(0.05); c.drawImage(img, -270, -270, 540, 540); c.restore(); } }, 40);
    window.film = src => new Promise(ok => { const i = new Image(); i.onload = () => { img = i; ok(); }; i.src = src; });
    window.lookAway = () => { img = null; };
    navigator.mediaDevices.getUserMedia = async o => {
      if (!camera) throw new DOMException('no', 'NotAllowedError');
      await real(o);                       // the permission is what unlocks local addresses
      return cv.captureStream(25);
    };
  }, camera);
  page.setDefaultTimeout(20000);
  await page.goto(url);
  return page;
}
const picture = (page, id) => page.$eval('#' + id, c => c.toDataURL());
const heading = (page, box, text, timeout = 25000) => page.waitForFunction(([b, t]) => [...document.querySelectorAll(b + ' h2')].some(h => h.textContent.includes(t)), [box, text], { timeout });
async function choose(page, files) { await page.setInputFiles('#files', files); await page.click('#wayDirect'); await page.click('#go'); }
// Both people point their cameras: the receiver at the offer, the sender at the reply.
async function introduce(from, to, { open = true } = {}) {
  await from.waitForSelector('#offerQr:visible');
  if (open) await to.click('#recv');
  await to.evaluate(s => film(s), await picture(from, 'offerQr'));
  await to.waitForSelector('#recvReply:visible');
  await from.evaluate(s => film(s), await picture(to, 'replyQr'));
  await from.waitForSelector('#pairing', { state: 'hidden' });
  for (const p of [from, to]) await p.evaluate(() => lookAway());
}
async function saved(page, button) {
  const [d] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return { name: d.suggestedFilename(), path: await d.path() };
}
const clean = (...pages) => { for (const p of pages) assert(!p.errors.length, 'page errors: ' + p.errors.join(' | ')); };

// ---- a board: a screen without a camera, and a phone
const sample = name => path.join(ROOT, 'test/samples', name);
async function classroom({ start = true, profile = false } = {}) {
  const phone = await device({ profile }), board = await device({ camera: false, viewport: { width: 1366, height: 768 }, url: URL_ + '#board' });
  await board.evaluate(() => { window.asks = 0; navigator.mediaDevices.getUserMedia = async () => { window.asks++; throw new DOMException('no', 'NotAllowedError'); }; });
  await board.addScriptTag({ url: 'vendor/jsQR.js' });
  await board.evaluate(() => { window.jsqr = c => jsQR(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height).data; });
  if (start) { await board.click('#boardGo'); await board.waitForSelector('#boardStatus:text("Ready")'); }
  return { board, phone };
}
async function scanBoard(phone, board, code) { await phone.waitForSelector('#showVid:visible'); await phone.evaluate(s => film(s), code || await picture(board, 'boardQr')); }
const boardState = b => b.evaluate(() => document.querySelector('#board').dataset.state);
// The middle of the page on the board, as a colour. The five pages of lesson.pdf each have their own.
const COLOURS = { red: [255, 0, 0], green: [0, 153, 0], blue: [0, 0, 255], orange: [230, 153, 0], yellow: [255, 200, 40], white: [252, 252, 252] };
const onBoard = (b, colour, timeout = 20000) => b.waitForFunction(want => {
  const c = document.querySelector('#boardPage'); if (c.hidden || document.querySelector('#board').dataset.state !== 'page' || c.width < 9) return false;
  const p = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height * .53), 1, 1).data; return want.every((v, i) => Math.abs(v - p[i]) < 12);
}, COLOURS[colour], { timeout }).catch(() => { throw new Error(`${colour} did not come to the board`); });
// All processes of the browser that uses this profile.
function family(profile) {
  const all = fs.readdirSync('/proc').filter(n => /^\d+$/.test(n)).map(n => { try { return { id: +n, up: +/\) \S (\d+)/.exec(fs.readFileSync(`/proc/${n}/stat`, 'utf8'))[1], line: fs.readFileSync(`/proc/${n}/cmdline`, 'utf8') }; } catch { return null; } }).filter(Boolean);
  const mine = new Set(all.filter(x => x.line.includes(profile)).map(x => x.id));
  for (let n = 0; n !== mine.size;) { n = mine.size; for (const x of all) if (mine.has(x.up)) mine.add(x.id); }
  return [...mine];
}

const scenarios = {
  async formats() {
    const png = path.join(ROOT, 'icons/icon-192.png');
    const files = [png, ...['photo.jpg', 'report.pdf', 'notes.docx', 'table.xlsx', 'song.mp3', 'clip.mp4', 'pack.zip', 'no-extension', 'Ўзбекча 日本語 😀.bin'].map((n, i) => make('f/' + n, 1000 + i * 333333)), make('f/empty.txt', 0)];
    const a = await device(), b = await device();
    await choose(a, files); await introduce(a, b);
    await heading(b, '#incoming', 'wants to send 11 files');
    const letters = (await a.textContent('#peers :text("should show")')).slice(-9); await b.waitForSelector('text=should show ' + letters);
    await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'All files arrived'); await heading(a, '#peers', 'Delivered');
    for (const [i, f] of files.slice(0, 9).entries()) {       // browsers ask before a tenth download
      const s = await saved(b, b.locator('#incoming .files').first().locator('button').nth(i));
      assert(s.name === path.basename(f), 'name ' + s.name); assert(await sha(s.path) === await sha(f), 'content of ' + s.name);
    }
    assert(await b.locator('.previews img').count() === 1, 'the photo has a preview');
    const zip = await saved(b, b.getByText('Save all as one .zip')), out = path.join(TMP, 'unzipped');
    execFileSync('python3', ['-I', '-c', 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nz.extractall(sys.argv[2])', zip.path, out]);
    for (const f of files) assert(await sha(path.join(out, path.basename(f))) === await sha(f), 'zip content');
    clean(a, b); return '11 files of 11 types, names and bytes identical, singly and as zip';
  },
  async folder() {
    const dir = path.join(TMP, 'Lesson 4'); make('Lesson 4/a/same.txt', 10); make('Lesson 4/b/same.txt', 20); for (let i = 0; i < 300; i++) make(`Lesson 4/many/${i}.dat`, 50 + i);
    const a = await device({ viewport: { width: 1280, height: 800 } }), b = await device();
    await a.setInputFiles('#folder', dir); await a.click('#wayDirect'); await a.click('#go'); await introduce(a, b);
    await heading(b, '#incoming', '302 files'); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'All files arrived');
    const zip = await saved(b, b.getByText('Save all as one .zip'));
    const names = execFileSync('python3', ['-I', '-c', 'import sys,zipfile\nprint("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', zip.path]).toString().trim().split('\n');
    assert(names.length === 302 && names.includes('Lesson 4/a/same.txt') && names.includes('Lesson 4/b/same.txt'), 'folder structure'); clean(a, b);
    return '302 files, folder structure kept in the zip';
  },
  async pages() {
    // More files than one page of the list, and no zip to fall back on: each one can still be found and saved.
    const names = Array.from({ length: 250 }, (_, i) => make(`pages/file-${String(i + 1).padStart(3, '0')}.dat`, 40 + i)), a = await device(), b = await device({ url: 'about:blank' });
    await b.route('**/zip.js', async r => { const res = await r.fetch(), body = (await res.text()).replace('ZIP_LIMIT = 0xffffffff', 'ZIP_LIMIT = 1000'); assert(body.includes('= 1000'), 'zip limit not changed'); r.fulfill({ response: res, body }); }); await b.goto(URL_);
    const all = async (p, box) => { const more = p.locator(box + ' button', { hasText: /^Show \d+ more/ }); while (await more.count()) await more.click(); return p.locator(box + ' li').count(); };
    await a.setInputFiles('#files', names); assert(await all(a, '#fileList') === 250, 'the sender cannot see every file');
    await a.click('[aria-label="Remove file-240.dat"]'); assert(/^249 files/.test(await a.textContent('#fileTotal')) && await a.locator('#fileList li').count() === 249, 'removing one'); await a.click('#wayDirect'); await a.click('#go'); await introduce(a, b);
    await heading(b, '#incoming', '249 files'); assert(await all(b, '#incoming .files') === 249, 'not every offered file is listed'); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'All files arrived');
    assert(!await b.getByText('Save all as one').count() && await b.isVisible('text=do not fit in one .zip'), 'zip is on');
    const save201 = b.locator('[aria-label="Save file-201.dat"]'); assert(!await save201.count(), 'already on the first page');
    await b.fill('#incoming input[type=search]', 'FILE-201'); const s = await saved(b, save201); assert(await sha(s.path) === await sha(names[200]), 'content of 201'); await b.fill('#incoming input[type=search]', '');
    await b.waitForFunction(() => document.querySelectorAll('#incoming .files li').length === 101); assert(await all(b, '#incoming .files') === 249, 'not every arrived file is listed'); assert(await save201.textContent() === 'Save again', 'forgot that 201 was saved');
    const last = await saved(b, b.locator('[aria-label="Save file-250.dat"]')); assert(await sha(last.path) === await sha(names[249]), 'content of 250'); clean(a, b); return '249 files without a zip: all listed, the 201st found by name and saved, the last one too';
  },
  async lists() {
    // Remove the first file, then open the rest of the list: 99, 100, 101, 200, 201 and 1000 files.
    const dir = path.join(TMP, 'lists'), all = Array.from({ length: 1000 }, (_, i) => make(`lists/${String(i).padStart(4, '0')}.txt`, 40 + i)), a = await device();
    const names = () => a.$$eval('#fileList .name', l => l.map(x => x.textContent.trim()));
    const more = '#fileList li > .link:only-child', focus = () => a.evaluate(() => { const f = document.activeElement; return f.closest('#fileList') ? f.getAttribute('aria-label') || f.textContent : 'lost: ' + f.tagName; });
    for (const n of [99, 100, 101, 200, 201, 1000]) {
      if (await a.isHidden('#v-home')) { await a.click('#back'); await a.waitForSelector('#v-home:visible'); }
      await a.setInputFiles('#files', all.slice(0, n)); await a.waitForSelector(`#fileTotal:has-text("${n} files")`);
      await a.click('#fileList li:first-child button'); await a.waitForSelector(`#fileTotal:has-text("${n - 1} files")`);
      assert(await focus() === 'Remove 0001.txt', `${n}: after Remove the focus is on ${await focus()}`);
      for (let had = Math.min(99, n - 1); await a.locator(more).count(); had = Math.min(had + 100, n - 1)) {
        await a.click(more); const now = await names(); assert(now.length === Math.min(had + 100, n - 1), `${n}: ${now.length} rows after ${had}`);
        const first = `Remove ${String(had + 1).padStart(4, '0')}.txt`; assert(await focus() === first, `${n}: focus on ${await focus()}, not ${first}`);
      }
      const now = await names(); assert(now.length === n - 1 && new Set(now).size === n - 1 && !now.includes('0000.txt') && now.at(-1) === `${String(n - 1).padStart(4, '0')}.txt`, `${n}: the list has ${now.length}`);
      if (n === 201) {                      // several removed on different pages, among them the last
        for (const k of ['0100', '0200', '0150']) await a.click(`[aria-label="Remove ${k}.txt"]`);
        assert((await names()).length === 197 && await a.textContent('#fileTotal') .then(t => t.startsWith('197 files')), 'removing on later pages');
      }
    }
    // 201 chosen, one removed: exactly the other 200 arrive, and the last can be saved by itself.
    await a.click('#back'); const b = await device(); await a.setInputFiles('#files', all.slice(0, 201)); await a.click('#fileList li:first-child button'); await a.click('#wayDirect'); await a.click('#go'); await introduce(a, b);
    await heading(b, '#incoming', '200 files'); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'All files arrived'); await b.click('#incoming .files li > .link:only-child');
    const s = await saved(b, b.locator('#incoming .files li').last().locator('button')); assert(s.name === '0200.txt' && await sha(s.path) === await sha(all[200]), 'last file');
    clean(a, b); return '99, 100, 101, 200, 201 and 1000 files: the removed one stays away, none is lost or doubled, the focus goes to the first new row; the last of 200 was saved singly';
  },
  async programs() {
    // A program is named as one before it is accepted, after it arrives, and when it comes out of a locked file.
    const exe = path.join(TMP, 'sample.exe'), txt = path.join(TMP, 'notes.txt'); fs.writeFileSync(exe, 'only text, fifty bytes long, and not a real program'); fs.writeFileSync(txt, 'x');
    const a = await device(), b = await device(), c = await device(), warning = '.note.bad:has-text("is a program")';
    await choose(a, [exe, txt]); await introduce(a, b); await heading(b, '#incoming', 'wants to send 2 files'); await b.waitForSelector(warning); assert(await b.locator('.tag').count() === 1, 'tag');
    await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'All files arrived'); await b.waitForSelector(warning);
    a.on('dialog', d => d.accept()); await a.goBack(); await a.click('#waySeal'); await a.click('#go'); await a.waitForSelector('#sealed:visible'); const key = await a.textContent('#sealCode'), kept = await saved(a, a.locator('#saveSealed')), locked = path.join(TMP, 'p.beam'); fs.copyFileSync(kept.path, locked);
    await c.click('#recv'); await c.click('#openSealed'); await c.setInputFiles('#sealedFile', locked); await c.fill('#openCode', key); await c.click('#openGo'); await heading(c, '#opened', 'arrived'); await c.waitForSelector(warning);
    // Nothing to warn about: no warning.
    await b.click('text=Receive more'); await a.goBack(); await a.goBack(); await choose(a, txt); await introduce(a, b, { open: false }); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived'); assert(!await b.locator('.tag, .note.bad:visible').count(), 'warned about a text file');
    clean(a, b, c); return 'sample.exe marked before Accept, after arrival and out of a locked file; a text file is not';
  },
  async wipe() {
    const f = make('private.pdf', 3e6), a = await device(), b = await device(), said = [];
    const left = () => b.evaluate(async () => { let n = 0; for await (const d of (await (await navigator.storage.getDirectory()).getDirectoryHandle('beam', { create: true })).values()) for await (const x of d.values()) n += (await x.getFile()).size; return n; });
    await choose(a, f); await introduce(a, b); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived'); assert(await left() === 3e6, 'no copy to remove');
    let yes = false; b.on('dialog', d => { said.push(d.message()); return yes ? d.accept() : d.dismiss(); });
    await b.click('text=Remove it now'); assert(/Nothing is saved yet/.test(said[0]) && await left() === 3e6, 'removed without asking');
    await saved(b, b.locator('#incoming .files button').first()); await b.click('text=Remove it now'); await heading(b, '#incoming', 'Removed from this browser'); assert(said.length === 1, 'asked although it was saved'); assert(await left() === 0, 'the copy is still there');
    // The same file can come again afterwards, and Help removes copies too, but not what is kept on purpose.
    await a.click('#another'); await b.click('text=Receive more'); await introduce(a, b, { open: false }); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived'); await b.goBack(); await b.click('#howLink');
    await b.waitForSelector('#stored:visible'); yes = true; await b.click('#clearStored'); await b.waitForSelector('#stored', { state: 'hidden' }); assert(await left() === 0, 'Help left a copy'); clean(a, b); return 'the copy is removed at once from the result, asks first when nothing is saved, and the file can come again';
  },
  async back() {
    // Changing the way of sending must not lose the chosen files.
    const files = [make('back/a.txt', 900), make('back/b.txt', 800)], a = await device(), b = await device(); let answer = true, asked_ = 0;
    a.on('dialog', d => { asked_++; return answer ? d.accept() : d.dismiss(); });
    const still = async (what, n = 2) => { await a.waitForSelector('#v-files:visible'); assert(await a.locator('#fileList li').count() === n, 'files lost after ' + what); };
    await a.setInputFiles('#files', files); assert(await a.textContent('#go') === 'Show to everyone here', 'audience on the button'); await a.click('#go'); await a.waitForSelector('text=Anyone who can see this screen can take the file'); await a.click('#back'); await still('the camera');
    await a.click('#whoKey'); assert(await a.textContent('#go') === 'Lock and continue', 'button'); await a.click('#go'); await a.waitForSelector('#sealed:visible'); await a.click('#sealShow'); await a.waitForSelector('text=only the key opens it'); await a.goBack(); await still('a locked code');
    assert(await a.isChecked('#whoKey'), 'the choice of key was forgotten'); await a.click('#wayDirect'); await a.click('#go'); await a.waitForSelector('#offerQr:visible'); await a.goBack(); await still('the hotspot');
    await a.click('#waySeal'); await a.click('#go'); await a.waitForSelector('#sealed:visible'); answer = false; await a.goBack(); await sleep(300); assert(asked_ === 1 && await a.isVisible('#sealed'), 'left without the key'); answer = true; await a.goBack(); await still('locking');
    await a.click('#go'); await a.waitForSelector('#sealed:visible'); await a.click('#handOver'); await still('handing over', 1); await a.click('#wayDirect'); await a.click('#go'); await a.waitForSelector('#offerQr:visible'); await a.goBack(); await still('handing over twice', 1);
    await a.goBack(); await a.waitForSelector('#v-home:visible'); assert(await a.evaluate(() => history.state === null), 'an extra press of Back is needed');
    // After a transfer: Back keeps the files, Send something else starts afresh.
    await choose(a, files); await introduce(a, b); await b.click('#incoming button:text("Accept")'); await heading(a, '#peers', 'Delivered'); await a.click('#back'); await still('a transfer'); await a.click('#go'); await a.waitForSelector('#offerQr:visible'); await introduce(a, await device()); await a.click('#brand'); await a.waitForSelector('#v-home:visible');
    await a.setInputFiles('#files', files[0]); await still('starting again', 1); clean(a, b); return 'files stay chosen from camera, key, hotspot and locking; the key is asked about; the start page begins afresh';
  },
  async many() {
    const run = async n => {
      const f = make(`many/${n}.bin`, 20e6 + n), a = await device(), b = await device();
      await choose(a, f); await introduce(a, b); await b.waitForSelector('#incoming button:text("Accept")');
      return async () => {
        await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived');
        const s = await saved(b, b.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content'); clean(a, b);
      };
    };
    // Pages, code and camera reader are loaded by now. From here on the site must hear nothing.
    const ready = await Promise.all([1, 2, 3, 4, 5].map(run)), before = asked;
    await Promise.all(ready.map(go => go())); assert(asked === before, `the site was asked ${asked - before} times`);
    return '5 separate pairs at the same time, 20 MB each, nothing mixed, no request to the site meanwhile';
  },
  async stranger() {
    // Someone nearby photographs the sender's code too and answers it. Only the reply the sender scans gets in.
    const f = make('secret-plan.pdf', 3e6), a = await device(), b = await device(), c = await device();
    await choose(a, f); await a.waitForSelector('#offerQr:visible');
    const first = await picture(a, 'offerQr');
    for (const x of [b, c]) { await x.click('#recv'); await x.evaluate(s => film(s), first); await x.waitForSelector('#recvReply:visible'); }
    await a.evaluate(s => film(s), await picture(b, 'replyQr')); await a.waitForSelector('#pairing', { state: 'hidden' });
    await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived');
    const s = await saved(b, b.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content');
    // The stranger's old reply does not fit the sender's next code either.
    await a.click('#another'); await a.waitForSelector('#offerQr:visible'); await a.evaluate(s => film(s), await picture(c, 'replyQr'));
    await sleep(4000); assert(await a.isVisible('#offerQr'), 'an old reply was taken');
    assert(!/secret|plan|wants to send/.test(await c.innerText('main')), 'the stranger learned something');
    return 'a second person answers the same code, now and later: no connection, no file names';
  },
  async listen() {
    // Records every packet on the link while a file of known text crosses it, then checks that the recorder would have seen that text.
    assert(NETNS.length === 2, 'needs BEAM_NETNS=one,two, python3 and root');
    const mark = 'KNOWN-TEXT-' + crypto.randomBytes(8).toString('hex'), f = path.join(TMP, mark + '.txt'); fs.writeFileSync(f, (mark + '\n').repeat(700000));
    const ear = spawn('nsenter', [`--net=/run/netns/${NETNS[1]}`, 'python3', path.join(ROOT, 'test/listen.py'), mark]); let heard = '';
    ear.stdout.on('data', d => { heard += d; }); await sleep(500);
    const a = await device(), b = await device(); await choose(a, f); await introduce(a, b); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived');
    ear.kill('SIGUSR1'); await sleep(300);
    execFileSync('nsenter', [`--net=/run/netns/${NETNS[1]}`, 'curl', '-s', '--noproxy', '*', '-o', '/dev/null', `http://${process.env.BEAM_FIRST || '192.168.43.1'}:8400/?${mark}`]);
    await sleep(300); ear.kill('SIGUSR1'); await sleep(300); ear.kill();
    const [during, control] = heard.trim().split('\n').map(l => JSON.parse(l)), size = fs.statSync(f).size;
    assert(during.bytes > size, `heard only ${during.bytes} of ${size} bytes`); assert(control.found > during.found, 'the recorder is deaf');
    assert(during.found === 0, `the text was readable ${during.found} times`);
    return `${(during.bytes / 1e6).toFixed(0)} MB recorded in ${during.packets} packets while ${(size / 1e6).toFixed(0)} MB crossed: text and file name found 0 times; the same text over plain http: found`;
  },
  async oneToThree() {
    const f = make('three.bin', 30e6), a = await device(), bs = await Promise.all([device(), device(), device()]);
    await choose(a, f);
    for (const [i, b] of bs.entries()) { if (i) await a.click('#another'); await introduce(a, b); await b.click('#incoming button:text("Accept")'); }
    for (const b of bs) { await heading(b, '#incoming', 'Your file arrived'); const s = await saved(b, b.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content'); }
    clean(a, ...bs); return 'one sender, three receivers, 30 MB each';
  },
  async resume() {
    const f = make('resume.bin', 400e6), a = await device(), b = await device();
    await choose(a, f); await introduce(a, b); await b.click('#incoming button:text("Accept")');
    const pct = () => b.$eval('.pct', e => parseInt(e.textContent)).catch(() => 0);
    while (await pct() < 25) await sleep(20);
    // The receiving page dies and is opened again, as when a phone kills the tab.
    b.on('dialog', d => d.accept()); await b.goto('about:blank'); await b.goto(URL_);
    await heading(a, '#peers', 'Connection lost', 30000); await a.click('#peers button:has-text("Reconnect")'); await introduce(a, b);
    await b.waitForSelector('text=arrived earlier'); const note = await b.textContent('text=arrived earlier');
    await b.click('text=Continue receiving'); await heading(b, '#incoming', 'Your file arrived');
    const s = await saved(b, b.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content'); clean(a, b);
    return 'receiver closed mid-way, then: ' + note;
  },
  async native() {
    const f = make('native.bin', 5e5), a = await device(), b = await device(); await choose(a, f); await a.waitForSelector('#offerQr:visible');
    // A phone's own camera app opens the code as a link.
    const link = await a.evaluate(async () => { let t; navigator.clipboard.writeText = async x => { t = x; }; document.getElementById('copyOffer').click(); return t; });
    await b.goto('about:blank'); await b.goto(link); await b.click('#joinBtn'); await b.waitForSelector('#recvReply:visible'); assert(!b.url().includes('#c='), 'code left in the address bar');
    await a.evaluate(s => film(s), await picture(b, 'replyQr')); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived'); clean(a, b); return 'opened from the link in the code';
  },
  async noCamera() {
    const f = make('paste.bin', 5e5), a = await device({ camera: false }), b = await device({ camera: false }); await choose(a, f); await a.waitForSelector('#offerQr:visible');
    const grab = (p, id) => p.evaluate(id => { let t; navigator.clipboard.writeText = async x => { t = x; }; document.getElementById(id).click(); return t; }, id);
    await b.click('#recv'); await b.waitForSelector('text=The camera is blocked'); await b.fill('#offerInput', 'nonsense'); await b.click('#offerForm button'); await b.waitForSelector('text=not a complete Beam code');
    await b.fill('#offerInput', await grab(a, 'copyOffer')); await b.click('#offerForm button'); await b.waitForSelector('#recvReply:visible');
    await a.fill('#replyText', await grab(b, 'copyReply')); await a.click('#replyForm button');
    // Typed codes could have been changed on the way, so both people compare letters before anything is said.
    const letters = (await a.textContent('#verifyCode:visible')).trim(); assert(/^\w{4} \w{4}$/.test(letters), 'no letters'); await b.waitForSelector('text=should show ' + letters); assert(!await b.isVisible('text=wants to send'), 'told too early');
    await a.click('#verifyYes'); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived'); clean(a, b); return 'cameras blocked on both, codes pasted';
  },
  async stops() {
    const f = make('stop.bin', 300e6), a = await device(), b = await device(); await choose(a, f); await introduce(a, b); await b.click('text=Decline'); await heading(a, '#peers', 'declined');
    await a.click('#another'); await b.click('#incoming >> text=Scan again'); await introduce(a, b, { open: false }); await b.click('#incoming button:text("Accept")'); await b.waitForSelector('.pct'); await a.locator('#peers').getByRole('button', { name: 'Stop', exact: true }).click(); await heading(b, '#incoming', 'stopped the transfer'); clean(a, b); return 'declining and stopping are reported on the other side';
  },
  async sealed() {
    const f = make('trip/film.mp4', 60e6), g = make('trip/Хат.txt', 5000), a = await device(), carrier = await device(), c = await device();
    await a.setInputFiles('#files', [f, g]); await a.click('#waySeal'); await a.fill('#sealFor', 'Aziz / Urgut'); await a.click('#go'); await a.waitForSelector('#sealed:visible');
    const key = await a.textContent('#sealCode'), kept = await saved(a, a.locator('#saveSealed'));
    // Hand it to a carrier, who closes Beam, travels, and passes it to the receiver without being able to open it.
    a.on('dialog', d => d.accept()); await a.click('#handOver'); await a.click('#wayDirect'); await a.click('#go'); await introduce(a, carrier);
    await carrier.click('#incoming button:text("Accept")'); await heading(carrier, '#incoming', 'Your file arrived'); await carrier.locator('#incoming button', { hasText: 'Keep it' }).click(); await carrier.waitForSelector('#incoming button:has-text("Kept")');
    await carrier.goto('about:blank'); await carrier.goto(URL_); await carrier.click('text=1 locked file here'); assert(/For Aziz\s+Urgut/.test(await carrier.innerText('#bagList')), 'label');
    const carried = await saved(carrier, carrier.locator('#bagList button', { hasText: 'Save' })); assert(await sha(carried.path) === await sha(kept.path), 'the locked file changed'); assert(!/film|Хат/.test(carried.name), 'name leaks');
    await carrier.click('#bagPass'); await carrier.click('#wayDirect'); await carrier.click('#go'); await introduce(carrier, c);
    await c.click('#incoming button:text("Accept")'); await heading(c, '#incoming', 'Your file arrived'); await c.locator('#incoming button', { hasText: 'Open' }).click();
    await c.fill('#openCode', 'AAAA-BBBB-CCCC-DDDD'); await c.click('#openGo'); await c.waitForSelector('text=does not open the file');
    await c.fill('#openCode', key.toLowerCase()); await c.click('#openGo'); await heading(c, '#opened', 'arrived');
    for (const [i, x] of [f, g].entries()) { const s = await saved(c, c.locator('#opened .files button').nth(i)); assert(s.name === path.basename(x) && await sha(s.path) === await sha(x), 'content of ' + x); }
    clean(a, carrier, c); return '60 MB locked, kept by a carrier across a restart, passed on, opened with the key only';
  },
  async keyOnly() {
    // What a first user did: sent only the key, and the receiver typed it as if it were a connection code.
    const f = make('Дарс 4.pdf', 300000), a = await device({ userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' }), b = await device(), c = await device({ url: 'about:blank' });
    await a.evaluate(() => { navigator.clipboard.writeText = async t => { window.copied = t; }; });
    await a.setInputFiles('#files', f); await a.click('#waySeal'); await a.fill('#sealFor', 'Aziz'); await a.click('#go'); await a.waitForSelector('#sealed:visible');
    const key = await a.textContent('#sealCode'), kept = await saved(a, a.locator('#saveSealed')); await a.click('#copyCode');
    const message = await a.evaluate(() => copied); assert(/^[\n -~]{40,160}$/.test(message.replace(/http\S+\/#/, 'https://azizbek-codes.github.io/beam/#')), 'the key does not fit one SMS');
    const locked = path.join(TMP, 'For Aziz.beam'); fs.copyFileSync(kept.path, locked);
    await b.click('#recv'); await b.click('#recvPaste'); await b.fill('#offerInput', key); await b.click('#offerForm button');
    await b.waitForSelector('text=That is a key'); await b.click('#openGo'); await b.waitForSelector('text=Choose the locked file first');
    assert(decodeURIComponent((await a.getAttribute('#smsCode', 'href')).split('body=')[1]) === message && await a.isVisible('#smsCode'), 'sms');
    // The second receiver follows the link in the copied message and pastes all of it.
    await c.goto(/https?:\/\/\S+#open/.exec(message)[0]); await c.waitForSelector('#v-open:visible');
    for (const p of [b, c]) {
      await p.setInputFiles('#sealedFile', locked); await p.waitForSelector('#openName:visible');
      if (p === c) await p.fill('#openCode', message.replace(/\n/g, ' '));
      await p.click('#openGo'); await heading(p, '#opened', 'arrived');
      const s = await saved(p, p.locator('#opened .files button').first()); assert(s.name === 'Дарс 4.pdf' && await sha(s.path) === await sha(f), 'content');
    }
    clean(a, b, c); return 'a key typed as a connection code leads to the locked file; so do the link and the whole pasted message';
  },
  async crowd() {
    // The camera way with a lock: anyone may film it, only the key opens it. 
    const f = make('exam.pdf', 20000), a = await device(), b = await device();
    await a.setInputFiles('#files', f); await a.click('#wayScreen'); await a.check('#whoKey'); await a.click('#go'); await a.click('#sealShow');
    const key = await a.textContent('#sealCode'); await b.click('#recv');
    let on = true; const feed = (async () => { while (on) { await b.evaluate(s => film(s), await picture(a, 'qr')); await sleep(60); } })();
    try { await heading(b, '#incoming', 'arrived', 40000); } finally { on = false; await feed; }
    // The person who filmed it may also just carry it: kept, found again after a restart, opened by whoever has the key.
    await b.locator('#incoming button', { hasText: 'Keep it' }).click(); await b.waitForSelector('#incoming button:has-text("Kept")');
    await b.goto('about:blank'); await b.goto(URL_); await b.waitForSelector('text=1 locked file here');
    // The key comes later, by SMS: Receive, Type a code, and the file opens. A wrong key does not.
    for (const k of ['AAAA-BBBB-CCCC-DDDD', key.toLowerCase()]) { await b.click('#recv'); await b.click('#recvPaste'); await b.fill('#offerInput', k); await b.click('#offerForm button'); if (k !== key.toLowerCase()) { await b.waitForSelector('text=is not on this device yet'); await b.goto(URL_); } }
    await heading(b, '#opened', 'arrived');
    const s = await saved(b, b.locator('#opened .files button').first()); assert(s.name === 'exam.pdf' && await sha(s.path) === await sha(f), 'content'); clean(a, b); return 'locked, filmed, kept over a restart, then opened by typing only the key under Receive';
  },
  async screen() {
    const f = path.join(ROOT, 'icons/icon-192.png'), a = await device(), b = await device(), c = await device();
    await a.setInputFiles('#files', f); await a.click('#wayScreen'); await a.click('#go'); await b.click('#recv'); await c.click('#recv');
    let on = true; const loop = (async () => { while (on) { const p = await picture(a, 'qr').catch(() => null); if (p) await Promise.all([b, c].map(x => x.evaluate(s => film(s), p).catch(() => {}))); } })();
    for (const x of [b, c]) { await heading(x, '#incoming', 'Your file arrived', 90000); const s = await saved(x, x.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content'); }
    on = false; await loop; clean(a, b, c); return 'screen only, two receivers filming one screen';
  },
  async tryIt() {
    // Both parts on one device, also with the site gone. Covering the camera costs codes, not the file.
    const site = serve(), url = await listen(site), a = await device({ sw: 'allow', url, camera: false });
    await a.waitForSelector('text=Ready to open offline'); site.closeAllConnections(); await new Promise(ok => site.close(ok)); await a.reload();
    const pct = async () => parseInt(await a.textContent('#tryBar .pct')), arrived = () => a.waitForSelector('#trySay.ok:has-text("identical")', { timeout: 40000 });
    const same = async () => assert(await a.$eval('#tryGot', i => i.naturalWidth + 'x' + i.naturalHeight) === '720x960' && await a.isHidden('#tryCam'), 'the picture is not there');      // the file itself is checked by its CRC in the page
    await a.click('#tryIt'); await a.waitForFunction(() => parseInt(document.querySelector('#tryBar .pct').textContent) >= 15);
    await a.click('#tryCover'); await sleep(300); const before = await pct(); await sleep(1300); assert(await pct() === before, 'it read through the cover'); await a.waitForSelector('#trySay:has-text("carries on")');
    await arrived(); await same(); const said = await a.textContent('#trySay');
    await a.click('#tryAgain'); await a.waitForFunction(() => parseInt(document.querySelector('#tryBar .pct').textContent) > 5); await a.click('#back'); await a.waitForSelector('#v-home:visible'); const left = await pct(); await sleep(700); assert(await pct() === left, 'it runs on in the background');
    a.errors = a.errors.filter(e => !/ERR_CONNECTION_REFUSED/.test(e)); clean(a); return `covered at ${before}%, then: ${said} The site was off.`;
  },
  async offline() {
    // The site goes away completely after the first visit.
    const site = serve(), url = await listen(site), f = make('offline.bin', 2e6), a = await device({ sw: 'allow', url }), b = await device({ sw: 'allow', url });
    for (const p of [a, b]) await p.waitForSelector('text=Ready to open offline');
    site.closeAllConnections(); await new Promise(ok => site.close(ok));
    for (const p of [a, b]) await p.reload();
    await choose(a, f); await introduce(a, b); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived');
    a.errors = a.errors.filter(e => !/ERR_CONNECTION_REFUSED/.test(e)); b.errors = b.errors.filter(e => !/ERR_CONNECTION_REFUSED/.test(e));
    clean(a, b); return 'site switched off after the first visit, pages still open and files still move';
  },
  async reopen() {
    // One visit online, then the browser is closed, the site goes away, and the browser starts again.
    const site = serve(), url = await listen(site), dir = path.join(TMP, 'profile'), options = { channel: 'chromium', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=device-count=2'] };
    let ctx = await chromium.launchPersistentContext(dir, options), p = await ctx.newPage();
    await p.goto(url); await p.waitForSelector('text=Ready to open offline'); await ctx.close();
    site.closeAllConnections(); await new Promise(ok => site.close(ok));
    ctx = await chromium.launchPersistentContext(dir, options); p = await ctx.newPage(); p.setDefaultTimeout(8000);
    try {
      for (const at of ['', 'index.html', '?from=chat', 'no/such/page']) { await p.goto(url + at); await p.waitForSelector('text=Send files without internet'); }
      await p.goto(url); await p.click('#recv');
      const camera = () => p.evaluate(() => document.getElementById('recvVid').srcObject?.getVideoTracks()[0].getSettings().deviceId);
      await p.waitForSelector('#recvOther:visible'); const first = await camera();
      await p.click('#recvOther'); await p.waitForSelector('#recvOther:visible'); assert(await camera() !== first, 'the camera did not change');
      await p.goto(url); await p.setInputFiles('#files', make('note.txt', 900)); await p.click('#wayScreen'); await p.click('#go'); await p.waitForSelector('text=Repeating for anyone');
    } finally { await ctx.close(); }
    return 'browser closed and started again with the site gone: opens, switches cameras, shows a file';
  },
  // ---- a phone and a board
  async board() {
    const { board: b, phone: p } = await classroom();
    await p.setInputFiles('#showFile', sample('lesson.pdf')); await scanBoard(p, b);
    await onBoard(b, 'red');                 // no press on either side since the file was chosen
    assert(await b.evaluate(() => asks) === 0, 'the board asked for a camera');
    assert(!(await b.textContent('#board')).includes('lesson'), 'the name is on the board');
    await p.click('#showNext'); await onBoard(b, 'green'); await p.click('#showNext'); await onBoard(b, 'blue'); await p.click('#showPrev'); await onBoard(b, 'green');
    await p.fill('#showPageNo', '4'); await p.press('#showPageNo', 'Enter'); await onBoard(b, 'orange'); await p.waitForSelector('#showStatus:text-is("")', { state: 'attached' });
    assert(await p.isEnabled('#showNext') && (await p.textContent('#showCount')) === 'of 5', 'page numbers');
    const wide = () => b.$eval('#boardPage', c => c.width);
    const before = await wide(); await p.click('#zoomIn'); await p.click('#zoomIn'); await b.waitForFunction(w => document.querySelector('#boardPage').width > w, before);
    await p.click('#showHide'); await b.waitForSelector('#boardPage', { state: 'hidden' }); assert(await boardState(b) === 'hidden', 'hidden'); await p.click('#showHide'); await b.waitForSelector('#boardPage:visible');
    for (const [name, colour, count] of [['photo.jpg', 'yellow', 1], ['tall.png', 'white', 1], ['slides.pptx', 'white', 4], ['lesson.pdf', 'red', 5]]) {
      await p.setInputFiles('#showFile', sample(name)); await p.waitForFunction(n => document.querySelector('#showCount').textContent === 'of ' + n, count);      // no second scan
      const ratio = { 'photo.jpg': 1.6, 'tall.png': 900 / 1400, 'slides.pptx': 16 / 9, 'lesson.pdf': 595 / 842 }[name];
      await b.waitForFunction(r => { const c = document.querySelector('#boardPage'); return Math.abs(c.width / c.height / r - 1) < .01; }, ratio); await onBoard(b, colour);
    }
    await p.click('#showEnd'); await b.waitForSelector('#boardQr:visible');
    assert(await wide() === 1 && await boardState(b) === 'code' && await p.locator('#showPage[src]').count() === 0, 'something of the document is left');
    assert(await b.evaluate(async () => JSON.stringify(localStorage) + (await indexedDB.databases()).length) === '{}0', 'the board stored something');
    clean(p, b); return 'PDF, JPG, PNG and PPTX with one scan and no press; next, previous, page number, zoom, hide, another file and end from the phone; the camera of the board was never asked for';
  },
  async boardSpeed() {
    const times = [];
    for (const [name, colour] of [['lesson.pdf', 'red'], ['photo.jpg', 'yellow']]) for (let i = 0; i < 5; i++) {
      const { board: b, phone: p } = await classroom();
      await p.setInputFiles('#showFile', sample(name)); await p.waitForSelector('#showVid:visible'); await sleep(900);
      const t = Date.now(); await p.evaluate(s => film(s), await picture(b, 'boardQr')); await onBoard(b, colour); times.push(Date.now() - t);
      await b.context().close(); await p.context().close(); made = 0;
    }
    const s = [...times].sort((a, b) => a - b); assert(s[9] < 3000, 'slow: ' + s);
    return `from the code in front of the camera to the page on the board: median ${(s[4] + s[5]) / 2 / 1000} s, slowest ${s[9] / 1000} s, 10 runs`;
  },
  async boardSecond() {
    const { board: b, phone: p } = await classroom(), other = await device();
    await p.setInputFiles('#showFile', sample('lesson.pdf')); await other.setInputFiles('#showFile', sample('photo.jpg'));
    const code = await picture(b, 'boardQr');
    await scanBoard(p, b, code); await onBoard(b, 'red'); assert(await b.isHidden('#boardQr'), 'the code is still there');
    await scanBoard(other, b, code); await other.waitForSelector('#showNote:has-text("cannot be reached"), #showNote:has-text("did not let this phone in")');
    await p.click('#showNext'); await onBoard(b, 'green');
    // The same old code after the board was freed. The file does not have to be chosen again.
    await b.mouse.move(300, 300); await b.click('#boardStop'); await b.waitForSelector('#boardQr:visible'); await p.waitForSelector('text=The board has ended this');
    await other.click('#showAgain'); await scanBoard(other, b, code); await other.waitForSelector('#showAgain:visible');
    await other.click('#showAgain'); await b.waitForSelector('#boardStatus:text("Ready")'); await other.evaluate(() => lookAway()); await scanBoard(other, b); await onBoard(b, 'yellow');
    clean(p, b, other); return 'a second phone and an old code did not get in; Stop on the board freed it; the next phone got in with a new code';
  },
  async boardAdded() {
    const { board: b, phone: p } = await classroom({ start: false }), other = await device();
    await b.check('#boardMine'); assert(await b.isDisabled('#boardGo'), 'starts with no phone'); await b.click('#boardAdd'); await b.waitForSelector('#boardStatus:text("Ready")');
    await p.click('#recv'); await p.evaluate(s => film(s), await picture(b, 'boardQr'));
    const letters = (await b.textContent('#boardSay:has-text("Add this phone") p')).slice(-9); await p.waitForSelector('text=' + letters);
    await b.click('#boardYes'); await p.waitForSelector('text=This phone is added'); await b.waitForSelector('text=Phone ' + letters);
    await p.reload(); await b.reload();      // both remember
    await b.click('#boardGo'); await b.waitForSelector('#boardStatus:text("Ready")');
    await other.setInputFiles('#showFile', sample('photo.jpg')); await scanBoard(other, b); await other.waitForSelector('text=only takes phones its owner has added');
    await b.waitForSelector('#boardQr:visible'); await b.waitForSelector('#boardStatus:text("Ready")');
    await p.setInputFiles('#showFile', sample('lesson.pdf')); await scanBoard(p, b); await onBoard(b, 'red');
    clean(p, b, other); return 'a phone that was added gets in with one scan, also after a reload; another phone does not';
  },
  async boardWrong() {
    const { board: b, phone: p } = await classroom();
    fs.writeFileSync(path.join(TMP, 'page.pdf'), '<html><script>alert(1)</script></html>'); fs.writeFileSync(path.join(TMP, 'cut.pdf'), fs.readFileSync(sample('lesson.pdf')).subarray(0, 900));
    fs.writeFileSync(path.join(TMP, 'old.ppt'), Buffer.from('d0cf11e0a1b11ae1' + '00'.repeat(600), 'hex')); fs.writeFileSync(path.join(TMP, 'fake.pptx'), Buffer.from('504b0304' + '00'.repeat(600), 'hex'));
    for (const [name, says] of [['page.pdf', 'can show PDF'], ['fake.pptx', 'could not be read'], ['old.ppt', 'old PowerPoint'], ['cut.pdf', 'could not be read']]) {
      await p.setInputFiles('#showFile', path.join(TMP, name)); await p.waitForSelector(`#showNote:has-text("${says}")`); assert(await p.isVisible('#showPickFile'), 'another file can be chosen');
    }
    await p.setInputFiles('#showFile', sample('lesson.pdf')); await scanBoard(p, b); await onBoard(b, 'red');
    await p.setInputFiles('#showFile', path.join(TMP, 'page.pdf')); await p.waitForSelector('#showNote:has-text("can show PDF")'); await onBoard(b, 'red');
    return 'a web page named .pdf, an old .ppt, a broken .pptx and a cut PDF are refused on the phone with a reason; the board keeps its page';
  },
  async boardLink() {
    // The phone's own camera app opens the link in the code.
    const { board: b } = await classroom();
    const link = await b.evaluate(() => jsqr(document.querySelector('#boardQr'))), p = await device({ camera: false, url: link });
    await p.waitForSelector('text=The board is ready'); await b.waitForSelector('#boardSay:has-text("Preparing the first page")');
    await p.setInputFiles('#showFile', sample('photo.jpg')); await onBoard(b, 'yellow');
    clean(p, b); return 'the link in the code opens the page, the file is chosen there and shows by itself, without camera permission';
  },
  async boardOffline() {
    // The site is gone after the first visit. The board and the phone open anyway and show a PDF and slides.
    const site = serve(), url = await listen(site), p = await device({ sw: 'allow', url }), b = await device({ camera: false, sw: 'allow', viewport: { width: 1366, height: 768 }, url });
    for (const x of [p, b]) await x.waitForFunction(() => document.querySelector('#offline').textContent === 'Ready to open offline', null, { timeout: 40000 });
    site.closeAllConnections(); await new Promise(ok => site.close(ok));
    await p.reload(); await b.goto('about:blank'); await b.goto(url + '#board'); await b.click('#boardGo'); await b.waitForSelector('#boardStatus:text("Ready")');
    await p.setInputFiles('#showFile', sample('lesson.pdf')); await scanBoard(p, b); await onBoard(b, 'red');
    await p.setInputFiles('#showFile', sample('slides.pptx')); await p.waitForFunction(() => document.querySelector('#showCount').textContent === 'of 4'); await onBoard(b, 'white');
    for (const x of [p, b]) assert(!x.errors.filter(e => !/ERR_CONNECTION_REFUSED/.test(e)).length, 'errors ' + x.errors);
    return 'site switched off after the first visit: board mode, PDF and slides still work';
  },
  async share() {
    // Another app's Share menu posts files to the installed Beam. Here the page itself posts them.
    const site = serve(), url = await listen(site), a = await device({ sw: 'allow', url }); await a.waitForSelector('text=Ready to open offline');
    const f = make('share/Дарс 4.dat', 300000), bytes = [...fs.readFileSync(f)];
    const at = await a.evaluate(async bytes => { const d = new FormData(); d.append('files', new File([new Uint8Array(bytes)], 'Дарс 4.dat', { lastModified: 1.6e12 })); d.append('files', new File(['x'], 'b.txt')); return (await fetch('./share', { method: 'POST', body: d })).url; }, bytes);
    assert(at.endsWith('/#shared') || at === url, 'went to ' + at);
    await a.goto('about:blank'); await a.goto(url + '#shared'); await a.waitForSelector('#fileTotal:has-text("2 files")'); assert((await a.textContent('#fileList')).includes('Дарс 4.dat'), 'names');
    assert(!await a.evaluate(() => caches.has('beam-shared')), 'the files stay in the cache');
    const b = await device({ url }); await a.click('#wayDirect'); await a.click('#go'); await introduce(a, b); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'All files arrived');
    const s = await saved(b, b.locator('[aria-label="Save Дарс 4.dat"]')); assert(await sha(s.path) === await sha(f), 'content');
    site.closeAllConnections(); await new Promise(ok => site.close(ok)); clean(a, b); return 'two files from the Share menu are ready to send, names and bytes intact, nothing left in the cache';
  },
  async text() {
    const a = await device(), b = await device(), words = 'Salom, Привет!\nhttps://example.com/?a=<b>1</b>\n';
    await a.click('#sendText'); await a.click('#textDone'); assert(await a.isVisible('#v-text'), 'nothing to send'); await a.fill('#text', words); await a.click('#textDone');
    await a.waitForSelector('#fileTotal:text("1 file")'); await a.click('#addText'); await a.fill('#text', 'two'); await a.click('#textDone'); await a.waitForSelector('#fileTotal:text("2 files")');
    await a.click('#wayDirect'); await a.click('#go'); await introduce(a, b); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'All files arrived');
    await b.waitForSelector('.text >> nth=1'); assert(await b.locator('.text pre').first().evaluate(p => p.textContent) === words, 'the words changed'); assert(await b.locator('.previews a').count() === 0, 'a link was made');
    clean(a, b); return 'two texts, shown letter by letter, no link made';
  },
  // Many phones, one teacher. Everyone scans whatever code is on the screen at that moment.
  async collect() {
    const N = 4, t = await device({ camera: NETNS.length === 2, viewport: { width: 1366, height: 768 } });
    let yes = 0; t.on('dialog', d => { yes++; return d.accept(); });
    await t.click('#recv'); await t.click('#collectLink'); await t.waitForSelector('#collectQr:visible');
    const people = await Promise.all(Array.from({ length: N }, () => device({ url: URL_ })));
    let now = await picture(t, 'collectQr'), on = true; (async () => { while (on) { now = await picture(t, 'collectQr'); await sleep(60); } })();      // what every camera sees
    const began = Date.now(), pupils = await Promise.all(people.map(async (p, k) => {
      const f = make(`work-${k}/homework.pdf`, 200000 + k * 1000), at = Date.now();
      await p.click('#recv'); await p.waitForSelector('#recvVid:visible');
      while (!await p.isVisible('#v-hand')) { await p.evaluate(s => film(s), now); await sleep(150); if (Date.now() - at > 100000) throw new Error('never let in: ' + await p.textContent('#recvNote')); }
      await p.waitForSelector('#handTitle:text("Send files to")'); const linked = Date.now() - at;
      await p.fill('#handName', k < 2 ? 'Ali' : 'Pupil ' + k); await p.setInputFiles('#handFile', f); await p.click('#handGo');
      await heading(p, '#handCard', 'Waiting for them to accept', 40000);
      return { p, f, k, linked };
    }));
    on = false;
    if (N > 2) { // one is turned away, the rest taken
      const last = t.locator('#collectList .card', { hasText: 'Pupil ' + (N - 1) }); await last.locator('button:text("Decline")').click(); await heading(pupils[N - 1].p, '#handCard', 'They did not take these files');
    }
    await t.check('#collectAuto'); const taken = N > 2 ? pupils.slice(0, -1) : pupils;
    await Promise.all(taken.map(x => heading(x.p, '#handCard', 'Handed in', 60000))); const took = Date.now() - began;
    assert(taken.length === +(await t.textContent('#collectCount')).split(' ')[0], 'count'); assert(!(await pupils[0].p.textContent('body')).includes('Pupil 3'), 'one sees another');
    const zip = await saved(t, t.locator('#collectSave')), list = execFileSync('unzip', ['-Z1', zip.path]).toString().trim().split('\n'); assert(new Set(list).size === taken.length && list.every(n => n.endsWith('/homework.pdf')), 'names: ' + list);
    const out = path.join(TMP, 'collected'); execFileSync('unzip', ['-q', '-o', zip.path, '-d', out]); const want = new Set(await Promise.all(taken.map(x => sha(x.f)))), got = new Set(await Promise.all(list.map(n => sha(path.join(out, n))))); assert([...want].every(h => got.has(h)), 'contents');
    // A program waits for a yes, and the limit holds.
    const late = await device(), exe = make('late/setup.exe', 3000); const enter = async () => { await late.evaluate(s => film(s), await picture(t, 'collectQr')); await late.waitForSelector('#handTitle:text("Send files to")'); };
    await late.click('#recv'); await enter(); await late.setInputFiles('#handFile', exe); await late.click('#handGo'); await heading(late, '#handCard', 'Waiting for them to accept'); await sleep(500); await t.locator('#collectList button:text("Accept")').click(); await heading(late, '#handCard', 'Handed in');
    await late.click('#handAgain'); await enter(); await t.selectOption('#collectMax', '20971520'); await late.setInputFiles('#handFile', make('late/big.bin', 21 * 1048576)); await late.waitForSelector('#handLimit.bad'); assert(await late.isDisabled('#handGo'), 'over the limit');
    await t.click('#collectClose'); await late.waitForSelector('#handAgain:visible'); assert(await t.isHidden('#collectQr'), 'still open');
    await t.goBack(); await t.waitForSelector('#v-home:visible'); await sleep(400); assert(yes === 1, 'asked about what is not saved: ' + yes);
    assert(await t.evaluate(async () => { try { let n = 0; for await (const x of (await (await navigator.storage.getDirectory()).getDirectoryHandle('beam')).keys()) n++; return n; } catch { return 0; } }) === 0, 'copies are left');
    clean(t, late, ...people); return `${N} phones: all pointed at the screen at once, linked after ${pupils.map(x => x.linked).sort((a, b) => a - b).filter((_, i) => i === 0 || i === N >> 1 || i === N - 1).map(ms => (ms / 1000).toFixed(1)).join(' / ')} s (first / middle / last), everything handed in after ${(took / 1000).toFixed(1)} s; a program waited for a yes, the limit held, nothing left after leaving`;
  },
  // Only the way in, without cameras: 30 browsers that also film are too much for one computer.
  async collectMany() {
    const said = [];
    for (const [N, spread] of [[2, 0], [10, 0], [30, 12000]]) {
      const t = await device({ camera: false }); await t.addScriptTag({ url: 'vendor/jsQR.js' });
      await t.click('#recv'); await t.click('#collectLink'); await t.waitForSelector('#collectQr:visible');
      const read = () => t.evaluate(() => { const c = document.querySelector('#collectQr'); return c.hidden ? '' : (jsQR(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height) || {}).data; });
      const people = await Promise.all(Array.from({ length: N }, () => device({ camera: false })));
      let now = await read(), on = true; const watch = (async () => { while (on) { now = await read() || now; await sleep(100); } })();
      const times = await Promise.all(people.map(async p => {
        await sleep(Math.random() * spread); const at = Date.now();
        for (let turn = 0, last = ''; ; turn++) {
          while (now === last) await sleep(30);
          last = now;
          const how = await p.evaluate(async ([text, patience]) => { const k = await import('./knock.js'); try { window.link = await k.knock(k.readDoor(text), { turns: 1, patience }); return 'in'; } catch (err) { return err.code; } }, [now, 700 + 500 * Math.min(6, turn)]);
          if (how === 'in') return Date.now() - at;
          assert(Date.now() - at < 50000, 'never let in: ' + how); await sleep(Math.random() * 900);
        }
      }));
      on = false; await watch; times.sort((a, b) => a - b); said.push(`${N} phones ${spread ? `within ${spread / 1000} s` : 'at the same moment'}: ${[times[0], times[N >> 1], times[N - 1]].map(ms => (ms / 1000).toFixed(1)).join(' / ')} s`);
      for (const p of [t, ...people]) await p.context().close();
    }
    return said.join('; ') + ' (first / middle / last)';
  },
  // Only with BEAM_NETNS: the network itself is cut, long enough for the browsers to give the link up.
  async boardCut() {
    const { board: b, phone: p } = await classroom(); await p.setInputFiles('#showFile', sample('lesson.pdf')); await scanBoard(p, b); await onBoard(b, 'red'); await sleep(1500);
    const wall = how => { for (const at of ['INPUT', 'OUTPUT']) execFileSync('nsenter', [`--net=/run/netns/${NETNS[1]}`, 'iptables', how, at, '!', '-i', 'lo', '-p', 'udp', '-j', 'DROP'].filter((x, i, l) => at === 'INPUT' || !['!', '-i', 'lo'].includes(x) || l[i] === undefined)); };
    let at = Date.now(); wall('-A');
    let hid;
    try { await b.waitForFunction(() => document.querySelector('#board').dataset.state === 'lost', null, { timeout: 30000 }); hid = Date.now() - at; assert(await b.isHidden('#boardPage'), 'the page stayed'); await sleep(Math.max(0, 38000 - (Date.now() - at))); } finally { wall('-D'); }
    at = Date.now(); await onBoard(b, 'red', 25000); const back = Date.now() - at; await p.click('#showNext'); await onBoard(b, 'green');
    clean(p, b); return `network cut for 38 s: page hidden after ${(hid / 1000).toFixed(1)} s, back without a scan ${(back / 1000).toFixed(1)} s after the network returned, and the phone turns pages again`;
  },
  // BEAM_FILE=lesson.pptx SLOW=4 node test/e2e.mjs boardFile: how long a file of your own takes, with the phone's processor slowed down.
  async boardFile() {
    const { board: b, phone: p } = await classroom(), cdp = await p.context().newCDPSession(p); if (process.env.SLOW) await cdp.send('Emulation.setCPUThrottlingRate', { rate: +process.env.SLOW });
    p.setDefaultTimeout(80000); b.setDefaultTimeout(80000); const s = t => ((Date.now() - t) / 1000).toFixed(1) + ' s', painted = n => b.waitForFunction(n => document.querySelector('#board').dataset.state === 'page' && !document.querySelector('#boardPage').hidden && window.seen !== document.querySelector('#boardPage').getContext('2d').getImageData(200, 200, 60, 60).data.join() && (window.seen = document.querySelector('#boardPage').getContext('2d').getImageData(200, 200, 60, 60).data.join()), n);
    const chosen = Date.now(); await p.setInputFiles('#showFile', process.env.BEAM_FILE); await scanBoard(p, b); await painted(); const first = s(chosen), turns = [];
    for (let n = 0; n < 5; n++) { await sleep(1500); const at = Date.now(); await p.click('#showNext'); await painted(); turns.push(s(at)); }
    clean(p, b); return `${(fs.statSync(process.env.BEAM_FILE).size / 1e6).toFixed(0)} MB, processor ${process.env.SLOW || 1}x slower: first page ${first} after choosing the file, the next pages ${turns.join(', ')}, ${await p.textContent('#showCount')}`;
  },
  // The receiver's browser gets too little room: told before the start, and again when it runs out on the way.
  async noSpace() {
    const f = make('space.bin', 60e6), a = await device(), b = await device(), cdp = await b.context().newCDPSession(b), origin = new URL(URL_).origin;
    const room = mb => cdp.send('Storage.overrideQuotaForOrigin', mb ? { origin, quotaSize: mb * 1e6 } : { origin });
    await room(30); await choose(a, f); await introduce(a, b); await b.waitForSelector('#incoming .note.bad:has-text("Free up space first")'); const said = await b.textContent('#incoming .note.bad');
    await b.click('#incoming button:text("Try anyway")'); await heading(a, '#peers', 'Transfer stopped', 30000);
    assert((await a.textContent('#peers')).includes('ran out of space'), 'the sender is not told why: ' + await a.textContent('#peers'));
    await room(0); await a.click('#peers button:has-text("Reconnect")'); await b.click('#incoming button:has-text("Scan again")'); await introduce(a, b, { open: false });
    const go = b.locator('#incoming button', { hasText: /^(Continue receiving|Accept)$/ }), done = heading(b, '#incoming', 'Your file arrived', 40000);
    await Promise.race([done, go.click().catch(() => {})]); await done;
    const s = await saved(b, b.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content'); return `before the start: "${said}"; it ran out on the way, both sides said so, and with more room the same file finished`;
  },
  // A new version of Beam arrives in the middle of a transfer.
  async update() {
    let fresh = false; const site = http.createServer((q, r) => {
      const name = new URL(q.url, 'http://x').pathname.replace(/\/$/, '/index.html'), p = path.join(ROOT, name); if (!fs.existsSync(p)) { r.statusCode = 404; return r.end(); }
      r.setHeader('content-type', MIME[path.extname(p)] || 'text/plain'); r.setHeader('cache-control', 'no-store');
      r.end(fresh && name === '/sw.js' ? fs.readFileSync(p, 'utf8').replace(/beam-(\d+)/, 'beam-999') : fs.readFileSync(p));
    }), url = await listen(site), f = make('update.bin', 800e6), a = await device({ sw: 'allow', url }), b = await device({ sw: 'allow', url });
    for (const p of [a, b]) { await p.waitForSelector('text=Ready to open offline'); await p.reload(); await p.waitForFunction(() => navigator.serviceWorker.controller); await p.evaluate(() => { window.same = true; }); }
    await choose(a, f); await introduce(a, b); await b.click('#incoming button:text("Accept")'); await b.waitForFunction(() => parseInt((document.querySelector('.pct') || {}).textContent) >= 5);
    fresh = true; const at = await b.textContent('.pct');
    await Promise.all([a, b].map(p => p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(), changed = new Promise(ok => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true })); await r.update(); await changed; })));
    const then = await b.textContent('#incoming'); assert(!/arrived/.test(then), 'the file was through before the update'); await heading(b, '#incoming', 'Your file arrived', 60000);
    assert(await a.evaluate(() => window.same) && await b.evaluate(() => window.same), 'a page reloaded'); assert((await b.evaluate(() => caches.keys())).includes('beam-999'), 'not updated');
    const s = await saved(b, b.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content'); clean(a, b); await new Promise(ok => { site.closeAllConnections(); site.close(ok); });
    return `the new version came at ${at} of 800 MB: no page reloaded, the file is identical`;
  },
  // One screen, many cameras. The screen never hears from them, so what it showed is recorded once and every
  // receiver films that recording from a moment of its own, a few at a time: one computer cannot be 30 phones.
  async classroomMany() {
    const big = make('sheet.bin', 12000), a = await device(), said = [];
    await a.setInputFiles('#files', big); await a.click('#wayScreen'); await a.click('#go'); await a.waitForSelector('#qr:visible');
    const reel = await a.evaluate(async () => { const c = document.querySelector('#qr'), out = []; for (const until = Date.now() + 14000; Date.now() < until; await new Promise(ok => setTimeout(ok, 40))) { const now = c.toDataURL(); if (now !== out[out.length - 1]) out.push(now); } return out; });
    const want_ = await sha(big);
    for (const N of [2, 10, 30]) {
      const times = [];
      for (let at = 0; at < N; at += 5) await Promise.all(Array.from({ length: Math.min(5, N - at) }, async () => {
        const p = await device({ viewport: { width: 390, height: 600 } }); await p.click('#recv'); await p.waitForSelector('#recvVid:visible'); const t = Date.now();
        await p.evaluate(async ([reel, from]) => { (async () => { for (let i = from; ; i++) { await film(reel[i % reel.length]); await new Promise(ok => setTimeout(ok, 100)); } })(); }, [reel, Math.floor(Math.random() * reel.length)]);
        await heading(p, '#incoming', 'Your file arrived', 60000); times.push(Date.now() - t);
        const s = await saved(p, p.locator('#incoming .files button').first()); assert(await sha(s.path) === want_, 'content'); await p.context().close();
      }));
      times.sort((x, y) => x - y); said.push(`${N} receivers, all identical, middle ${(times[N >> 1] / 1000).toFixed(1)} s, slowest ${(times[N - 1] / 1000).toFixed(1)} s`);
    }
    return `12 KB, each joining at a moment of its own: ${said.join('; ')}`;
  },
  async boardLost() {
    // The phone is frozen, as when it sleeps, and wakes up again; then it is gone for good.
    const { board: b, phone: p } = await classroom({ profile: true }), pids = family(p.context().profile);
    await p.setInputFiles('#showFile', sample('lesson.pdf')); await scanBoard(p, b); await onBoard(b, 'red'); await p.click('#showNext'); await onBoard(b, 'green'); await sleep(800);
    for (const id of pids) process.kill(id, 'SIGSTOP');
    const t = Date.now(); await b.waitForSelector('#board[data-state=lost]', { timeout: 30000 }); const hid = Date.now() - t; assert(await b.isHidden('#boardPage'), 'the page is still visible'); await sleep(2000);
    for (const id of pids) process.kill(id, 'SIGCONT');
    const t2 = Date.now(); await onBoard(b, 'green', 45000); const back = Date.now() - t2;
    await p.click('#showNext'); await onBoard(b, 'blue');
    await p.context().close(); await b.waitForSelector('#board[data-state=lost]', { timeout: 30000 }); await b.waitForSelector('#board[data-state=code]', { timeout: 75000 });
    assert(await b.$eval('#boardPage', c => c.width) === 1, 'the page was kept'); clean(b);
    return `page hidden ${(hid / 1000).toFixed(1)} s after the phone froze, back by itself ${(back / 1000).toFixed(1)} s after it woke; a phone that does not return is forgotten after a minute`;
  },
  async desert() {
    // Two devices, one hotspot-like link, no route to anywhere else, the site gone. The browser is also told it is offline.
    assert(NETNS.length === 2, 'needs BEAM_NETNS=one,two');
    const size = +(process.env.BIG || 1e8), f = make('lesson.mp4', size), a = await device({ sw: 'allow' }), b = await device({ sw: 'allow' });
    for (const p of [a, b]) await p.waitForSelector('text=Ready to open offline');
    for (const p of sites) p.kill();
    await sleep(300);
    for (const p of [a, b]) { await p.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false })); await p.reload(); }
    for (const p of [a, b]) assert(await p.evaluate(() => fetch('https://example.com', { mode: 'no-cors' }).then(() => false, () => true)), 'there is internet');
    await choose(a, f); await introduce(a, b); await b.waitForSelector('#incoming button:text("Accept")');
    const t = Date.now(); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived', 60000); const secs = (Date.now() - t) / 1000;
    const s = await saved(b, b.locator('#incoming .files button').first()); assert(await sha(s.path) === await sha(f), 'content');
    return `${size / 1e6} MB video, no internet, no site, in ${secs.toFixed(1)} s, identical`;
  },
  async big() {
    // BIG=10000000000 for 10 GB. It needs three times that much free disk: the original, the received copy and the saved one.
    const size = +(process.env.BIG || 1e9), f = make('hour.mp4', size), a = await device({ profile: true }), b = await device({ profile: true });
    await choose(a, f); await introduce(a, b); await b.waitForSelector('#incoming button:text("Accept")');
    const t = Date.now(); await b.click('#incoming button:text("Accept")'); await heading(b, '#incoming', 'Your file arrived', 60000 + size / 1e4); const secs = (Date.now() - t) / 1000;
    const heap = await b.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 1e6)), t2 = Date.now();
    b.setDefaultTimeout(600000);
    const s = await saved(b, b.locator('#incoming .files button').first()), save = (Date.now() - t2) / 1000;
    assert(await sha(s.path) === await sha(f), 'content'); clean(a, b);
    return `${size / 1e6} MB in ${secs.toFixed(1)} s, ${(size / 1e6 / secs).toFixed(0)} MB/s, saved in ${save.toFixed(0)} s, receiver script memory ${heap} MB, identical`;
  },
};

const want = process.argv.slice(2); let bad = 0;
const contexts = () => [...browsers.flatMap(b => b.contexts()), ...profiles];
for (const name of want.length ? want : [...Object.keys(scenarios).filter(n => n !== 'desert' && (n !== 'boardFile' || process.env.BEAM_FILE) && (!['listen', 'boardCut'].includes(n) || NETNS.length === 2)), ...(NETNS.length === 2 ? ['desert'] : [])]) {
  made = 0;
  try { console.log('  pass ', name + ':', await scenarios[name]()); } catch (e) { bad++; console.log('  FAIL ', name + ':', e.message.split('\n').slice(0, 3).join(' '));
    for (const c of contexts()) for (const p of c.pages()) console.log('        ', (await p.evaluate(() => document.querySelector('main').innerText.replace(/\s+/g, ' ').slice(-500)).catch(() => '')), p.errors); }
  for (const c of contexts()) await c.close();
  profiles.length = 0;
}
for (const b of browsers) await b.close();
for (const p of sites) p.kill();
server.close(); fs.rmSync(TMP, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
