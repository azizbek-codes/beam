// What a hostile code, device or file can do to Beam: nothing, by these checks.
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';
import { packSdp, unpackSdp, readCode, toB64url, checkCode } from '../link.js';
import { Outgoing, Incoming, describe, readManifest, isProgram, cleanPath } from '../transfer.js';
import { newStore } from '../store.js';
import { seal, unseal, newKey } from '../seal.js';
import { decodeFrame, encodeMeta, encodeDroplet, makeDroplet, toBlocks, crc32, Receiver } from '../fountain.js';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  pass  ' + name); } catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}
console.log('hostile input');

const print = n => Array.from({ length: 32 }, (_, i) => ((i * n) & 255).toString(16).padStart(2, '0').toUpperCase()).join(':');
const SDP = ['v=0', 'a=ice-ufrag:aB3/', 'a=ice-pwd:abcdefghijklmnopqrstuv+/', 'a=fingerprint:sha-256 ' + print(7), 'a=candidate:1 1 udp 2122260223 192.168.43.1 50123 typ host', ''].join('\r\n');
const LINE = [/^(v=0|o=- 1 2 IN IP4 127\.0\.0\.1|s=-|t=0 0|a=group:BUNDLE 0|m=application 9 UDP\/DTLS\/SCTP webrtc-datachannel|c=IN IP4 0\.0\.0\.0|a=mid:0|a=sctp-port:5000|a=max-message-size:\d+|a=setup:(actpass|active)|)$/,
  /^a=candidate:\d+ 1 udp \d+ [0-9a-f.:-]+(\.local)? \d+ typ host$/, /^a=ice-(ufrag|pwd):[A-Za-z0-9+/]{4,256}$/, /^a=fingerprint:sha-256 ([0-9A-F]{2}:){31}[0-9A-F]{2}$/];

await test('20,000 altered connection codes: refused, or nothing in them but keys and addresses', () => {
  const good = packSdp(SDP, 0, Uint8Array.of(1, 2, 3, 4)); let taken = 0;
  for (let n = 0; n < 20000; n++) {
    let code = Uint8Array.from(n % 4 ? good : randomBytes(randomInt(0, 300)));
    for (let k = randomInt(1, 6); k-- && code.length;) code[randomInt(code.length)] = randomInt(256);
    let out; try { out = unpackSdp(code); } catch (e) { assert.ok(e.code, 'an unplanned error: ' + e); continue; }
    taken++;
    for (const line of out.sdp.split('\r\n')) assert.ok(LINE.some(re => re.test(line)), 'unexpected line: ' + JSON.stringify(line));
  }
  assert.ok(taken > 100, 'the test never got past the first check');
});
await test('text that is not a code is left alone', () => {
  const code = toB64url(packSdp(SDP, 0, Uint8Array.of(1, 2, 3, 4)));
  for (const t of ['javascript:alert(1)#c=<b>', 'beam-reply:' + code + '\n<img src=x>', 'https://a.b/#c=' + code + '&x', '#c=' + 'a'.repeat(5000)]) assert.equal(readCode(t), null);
});
await test('20,000 altered pictures never pass as a finished file', () => {
  const real = new Uint8Array(randomBytes(3000)), { blocks } = toBlocks(real, 300), meta = encodeMeta({ fileName: 'a', fileSize: 3000, blockSize: 300, K: blocks.length, crc: crc32(real) });
  for (let round = 0, n = 0; round < 40; round++) for (const r = new Receiver(); ++n % 500;) {
    const seed = randomInt(2 ** 32), good = n % 3 ? encodeDroplet(crc32(real), seed, blocks.length, makeDroplet(blocks, seed)) : meta, f = n % 7 ? Uint8Array.from(good) : new Uint8Array(randomBytes(randomInt(0, 400)));
    f[randomInt(f.length || 1)] ^= 1 << randomInt(8);
    const frame = decodeFrame(f); if (!frame) continue;
    const d = r.take(frame);
    if (d.complete && crc32(d.assemble()) === d.meta.crc) assert.ok(Buffer.from(d.assemble()).equals(Buffer.from(real)), 'a damaged file was called finished');
  }
});

const channel = () => { const dc = Object.assign(new EventTarget(), { readyState: 'open', bufferedAmount: 0, out: [], send(d) { this.out.push(d); }, close() { this.readyState = 'closed'; } }); return dc; };
const junk = () => [null, 0, 'x', [], {}, -1, 1e99, '../../x', { a: 1 }, true, 'a'.repeat(2000)][randomInt(11)];
const message = kinds => { const m = { t: kinds[randomInt(kinds.length)] }; for (const k of ['i', 'n', 'g', 'k', 'v', 'offset', 'before', 'lanes', 'device', 'hash', 'code', 'part', 'last']) if (randomInt(2)) m[k] = junk(); return JSON.stringify(randomInt(20) ? m : junk()); };
const quiet = () => new Promise(ok => setTimeout(ok, 30));

await test('a sender facing 20,000 nonsense requests gives out nothing but whole pieces of the chosen files', async () => {
  const file = new File([randomBytes(3000)], 'a.bin');
  for (let round = 0; round < 20; round++) {
    const dc = channel(), items = [{ file, path: 'a.bin' }], end = new Outgoing(dc, await describe(items), items, 'x', () => {});
    for (let n = 0; n < 1000; n++) dc.onmessage({ data: message(['hi', 'get', 'ack', 'laned', 'lane', 'p', 'list', 'nonsense']) });
    await quiet(); end.stop();
    for (const d of dc.out) if (typeof d !== 'string') assert.ok(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(d)), 'other bytes were sent');
  }
});
await test('nothing is stored or asked for before the receiver presses Accept', async () => {
  const dc = channel(), end = new Incoming(dc, 'x', () => {}), list = JSON.stringify({ id: '0123456789abcdef', files: [{ path: 'a', size: 5000, type: '', mtime: 0 }] });
  dc.onmessage({ data: JSON.stringify({ t: 'hi', v: 1, lanes: 1 }) }); dc.onmessage({ data: JSON.stringify({ t: 'list', part: list, last: true }) });
  await quiet(); assert.equal(end.state, 'offered');
  for (let n = 0; n < 200; n++) { dc.onmessage({ data: JSON.stringify({ t: 'p', n: 0, g: 1 }) }); dc.onmessage({ data: new Uint8Array(5000).buffer }); }
  await quiet(); assert.equal(end.state, 'offered'); assert.equal(end.got, 0); assert.ok(!dc.out.some(d => /"t":"get"/.test(d)));
  end.stop();
});
await test('a receiver facing 20,000 nonsense messages keeps running and finishes nothing', async () => {
  for (let round = 0; round < 20; round++) {
    const dc = channel(), end = new Incoming(dc, 'x', () => {});
    for (let n = 0; n < 1000 && !end.over; n++) dc.onmessage({ data: randomInt(10) ? message(['hi', 'list', 'p', 'end', 'skip', 'lane', 'laned', 'get', 'nonsense']) : new Uint8Array(randomInt(1, 9000)).buffer });
    await quiet(); assert.equal(end.done.length, 0); assert.notEqual(end.state, 'done'); end.stop();
  }
});
await test('a file list cannot claim impossible sizes, counts or addresses', () => {
  const files = [{ path: 'a', size: 1 }], id = '0123456789abcdef';
  for (const bad of [{ id, files: Array(20001).fill(files[0]) }, { id, files: [{ path: 'a', size: 2 ** 51 }] }, { id: '__proto__', files }, { id: id + '/', files }, { id, files: [null] }]) assert.throws(() => readManifest(JSON.stringify(bad)));
});
await test('names that run as programs are recognised, also when dressed up as something else', () => {
  for (const p of ['setup.exe', 'photo.jpg.EXE', 'a/b/game.apk', 'photo.exe.', 'photo.exe . ', 'x.PS1', 'link.lnk', 'budget.xlsm', 'Tool.app/Contents/MacOS/tool', cleanPath('invoice\u202egpj.exe')]) assert.ok(isProgram(p), p);
  for (const p of ['photo.jpg', 'Lesson 4.pdf', 'exe', 'my.exercise', 'executables.txt', 'setup.exe/readme.txt', 'table.xlsx', 'For Aziz.beam', 'film.mp4', 'дарс.docx']) assert.ok(!isProgram(p), p);
});
await test('300 altered locked files: every single one is refused', async () => {
  const key = newKey(), plain = new Uint8Array(randomBytes(1500000)), blob = await seal([{ path: 'x.bin', file: new File([plain], 'x.bin') }], key, await newStore());
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await Promise.all(Array.from({ length: 300 }, async () => {
    const at = randomInt(bytes.length), copy = bytes.slice(); copy[at] ^= 1 << randomInt(8);
    await assert.rejects(unseal(new Blob([copy]), key, await newStore()), undefined, 'byte ' + at);
  }));
});
await test('the letters on both screens agree, and change when a code was swapped on the way', async () => {
  const pc = (mine, theirs) => ({ localDescription: { sdp: `a=fingerprint:sha-256 ${print(mine)}\r\n` }, remoteDescription: { sdp: `a=fingerprint:sha-256 ${print(theirs)}\r\n` } });
  const [a, b, middle] = await Promise.all([checkCode(pc(3, 5)), checkCode(pc(5, 3)), checkCode(pc(3, 9))]);
  assert.equal(a, b); assert.notEqual(a, middle); assert.match(a, /^\w{4} \w{4}$/);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
