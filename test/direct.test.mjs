// The direct path without a browser: codes, names, the file protocol, zip.
import assert from 'node:assert/strict';
import { packSdp, unpackSdp, toB64url, fromB64url, readCode, offerText, replyText, ipv6ToBytes } from '../link.js';
import { Outgoing, Incoming, describe, cleanPath, uniquePaths, readManifest, forget, PIECE } from '../transfer.js';
import { makeZip } from '../zip.js';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  pass  ' + name); } catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}
console.log('direct path');

const FP = Array.from({ length: 32 }, (_, i) => (i * 7 + 1).toString(16).padStart(2, '0').toUpperCase()).join(':');
const sdp = (...hosts) => ['v=0', 'a=ice-ufrag:aB3/', 'a=ice-pwd:abcdefghijklmnopqrstuv+/', 'a=fingerprint:sha-256 ' + FP,
  ...hosts.map(h => `a=candidate:1 1 udp 2122260223 ${h} 50123 typ host generation 0`),
  'a=candidate:2 1 tcp 1518280447 10.0.0.9 9 typ host tcptype active', 'a=candidate:3 1 udp 1 8.8.8.8 9 typ srflx raddr 0.0.0.0 rport 0', ''].join('\r\n');
const SESSION = Uint8Array.from([1, 2, 3, 4]);

await test('a connection code keeps the address, keys and fingerprint', () => {
  const mdns = '3d0321dd-6198-4ffb-b884-b82f60fe665e.local';
  const out = unpackSdp(packSdp(sdp('fe80::1:2', mdns, '192.168.43.1'), 0, SESSION));
  assert.equal(out.session, '01020304');
  for (const part of ['aB3/', 'abcdefghijklmnopqrstuv+/', FP, '192.168.43.1 50123', mdns, 'fe80:0000:0000:0000:0000:0000:0001:0002', 'setup:actpass']) assert.ok(out.sdp.includes(part), part);
  assert.ok(!out.sdp.includes('8.8.8.8') && !out.sdp.includes('10.0.0.9'), 'only local UDP addresses travel');
});
await test('codes survive the trip through text and stay small', () => {
  const bytes = packSdp(sdp('192.168.1.20'), 0, SESSION), code = toB64url(bytes);
  assert.deepEqual(fromB64url(code), bytes);
  const offer = readCode(offerText(code, 'https://example.org/beam/')), reply = readCode(replyText({ code }));
  assert.equal(offer.kind, 'offer'); assert.equal(reply.kind, 'reply'); assert.deepEqual(offer.bytes, bytes);
  // The sender says that it can begin the handshake, the receiver that it waits for it. Older codes say neither.
  assert.ok(offer.waits && !reply.waits && readCode(replyText({ code, waits: true })).waits && !readCode('https://example.org/beam/#c=' + code).waits);
  assert.ok(unpackSdp(bytes, [], 'active').sdp.includes('a=setup:active\r\n'));
  assert.ok(code.length < 130, 'length ' + code.length);
  for (const t of ['', 'hello', 'https://example.org/#c=short', 'beam-reply:<script>']) assert.equal(readCode(t), null);
});
await test('damaged or hostile codes are refused', () => {
  const good = packSdp(sdp('192.168.1.20'), 0, SESSION);
  for (let n = 0; n < good.length; n++) assert.throws(() => unpackSdp(good.subarray(0, n)));
  assert.throws(() => unpackSdp(Uint8Array.from([...good, 0])));
  assert.throws(() => unpackSdp(Uint8Array.from([9, ...good.subarray(1)])), { code: 'version' });
  const inject = good.slice(); inject[7] = 13; inject[8] = 10;            // a line break inside the user name
  assert.throws(() => unpackSdp(inject), { code: 'bad-code' });
  assert.throws(() => packSdp(sdp(), 0, SESSION), { code: 'no-network' });
  for (const ip of ['1::2::3', '1:2:3', 'zz::1', '1:2:3:4:5:6:7:8:9']) assert.equal(ipv6ToBytes(ip), null);
});
await test('file names from the other side are made safe', () => {
  assert.equal(cleanPath('../../etc/passwd'), 'etc/passwd');
  assert.equal(cleanPath('C:\\Windows\\a.txt'), 'C:/Windows/a.txt');
  assert.equal(cleanPath('photo\u202egpj.exe'), 'photogpj.exe');
  assert.equal(cleanPath('/./..//'), 'file');
  assert.equal(cleanPath('Дарс 4/体育 😀.pdf'), 'Дарс 4/体育 😀.pdf');
  assert.ok(cleanPath('x'.repeat(500) + '.pdf').endsWith('.pdf'));
  assert.deepEqual(uniquePaths(['a.txt', 'A.txt', 'd/a.txt', 'a.txt', 'v1.2/readme', 'v1.2/readme']), ['a.txt', 'A (2).txt', 'd/a.txt', 'a (3).txt', 'v1.2/readme', 'v1.2/readme (2)']);
});
await test('a bad file list is refused', () => {
  const ok = { id: '0123456789abcdef', files: [{ path: 'a', size: 1, type: 'text/html;x', mtime: 1 }] };
  assert.equal(readManifest(JSON.stringify(ok)).files[0].type, '');
  for (const bad of [{ ...ok, id: '../x' }, { ...ok, files: [] }, { ...ok, files: [{ path: 'a', size: -1 }] }, { ...ok, files: [{ path: 'a', size: 1.5 }] }, { ...ok, files: 'x' }]) assert.throws(() => readManifest(JSON.stringify(bad)));
});

// Two ends of a pretend data channel. `spoil` may alter what the receiver gets.
function wire(spoil = d => d) {
  const make = () => Object.assign(new EventTarget(), { readyState: 'open', bufferedAmount: 0 });
  const a = make(), b = make();
  const join = (from, to, f) => {
    from.send = data => { const d = f(typeof data === 'string' ? data : data.slice().buffer); setImmediate(() => { if (to.readyState === 'open') to.onmessage({ data: d }); }); };
    from.close = () => { for (const x of [a, b]) if (x.readyState === 'open') { x.readyState = 'closed'; if (x.onclose) x.onclose(); } };
  };
  join(a, b, spoil); join(b, a, d => d);
  return [a, b];
}
const random = n => { const b = new Uint8Array(n); for (let i = 0; i < n; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536)); return b; };
// Extra lanes for a pretend connection: each has its own delay, so pieces overtake one another.
function lanes(opened = []) {
  const waiting = new Map(); let n = 0;
  const lane = () => {
    const wait = opened.length % 4, [a, b] = wire(d => d);
    const send = a.send; a.send = d => { const copy = typeof d === 'string' ? d : d.slice(); setTimeout(() => send(copy), wait * 2); };
    const pc = dc => Object.assign(new EventTarget(), { close: () => dc.close() });
    opened.push(a); return { a, b, pa: pc(a), pb: pc(b) };
  };
  return {
    offer: async () => { const l = lane(), code = 'c' + n++; waiting.set(code, l); return { pc: l.pa, dc: l.a, code }; },
    reply: async code => { const l = waiting.get(code); return { pc: l.pb, channel: Promise.resolve(l.b), code }; },
    take: async () => {},
  };
}
async function run(items, spoil, onIn = () => {}, links = null) {
  const manifest = await describe(items), [a, b] = wire(spoil);
  let out, inn;
  await new Promise(done => {
    const over = () => { if (out && inn && out.over && inn.over) done(); };
    inn = new Incoming(b, 'B', e => { if (e.state === 'offered') queueMicrotask(() => e.accept()); onIn(e, a); setImmediate(over); }, links);
    out = new Outgoing(a, manifest, items, 'A', () => setImmediate(over), links);
  });
  return { out, inn, id: manifest.id };
}
const item = (path, bytes) => ({ path, file: new File([bytes], path, { lastModified: 5 }) });
const same = async (inn, i, bytes) => assert.ok(Buffer.from(await (await inn.file(i, () => '')).arrayBuffer()).equals(Buffer.from(bytes)), 'bytes differ');

await test('several files arrive whole, an empty one too', async () => {
  const data = [random(3 * PIECE + 77), random(0), random(PIECE), random(5)];
  const { out, inn, id } = await run(data.map((d, i) => item('f' + i, d)));
  assert.equal(out.state, 'done'); assert.equal(inn.state, 'done');
  for (const [i, d] of data.entries()) await same(inn, i, d);
  assert.deepEqual(out.prints, inn.manifest.files.map(f => f.hash)); forget(id);
});
await test('a cut connection resumes without sending the first part again', async () => {
  const data = random(6 * PIECE), items = [item('big', data)];
  const first = await run(items, undefined, (e, dc) => { if (e.got >= 3 * PIECE + 100) dc.close(); });
  assert.equal(first.inn.state, 'lost'); assert.equal(first.out.state, 'lost');
  let sent = 0;
  const second = await run(items, d => { if (typeof d !== 'string') sent += d.byteLength; return d; });
  assert.equal(second.inn.state, 'done'); await same(second.inn, 0, data);
  assert.ok(sent <= 4 * PIECE, 'sent again: ' + sent); forget(second.id);
});
await test('one flipped bit is caught and the file is fetched again', async () => {
  const data = random(2 * PIECE); let done = false;
  const { inn, id } = await run([item('x', data)], d => { if (typeof d !== 'string' && !done) { done = true; new Uint8Array(d)[9] ^= 1; } return d; });
  assert.equal(inn.state, 'done'); await same(inn, 0, data); forget(id);
});
await test('damage that keeps happening is reported, not hidden', async () => {
  const { inn, id } = await run([item('y', random(PIECE))], d => { if (typeof d !== 'string') new Uint8Array(d)[9] ^= 1; return d; });
  assert.equal(inn.state, 'failed'); assert.equal(inn.reason, 'damaged'); forget(id);
});
await test('many lanes at once put the pieces back in order', async () => {
  const data = [random(23 * PIECE + 5), random(9), random(4 * PIECE)], opened = [];
  const { out, inn, id } = await run(data.map((d, i) => item('m' + i, d)), undefined, undefined, lanes(opened));
  assert.equal(opened.length, 7); assert.equal(inn.state, 'done'); assert.equal(out.state, 'done'); assert.equal(inn.got, inn.total);
  for (const [i, d] of data.entries()) await same(inn, i, d); forget(id);
});
await test('lanes that break half-way lose nothing', async () => {
  const data = random(40 * PIECE), opened = []; let cut = 0;
  const { inn, id } = await run([item('l', data)], undefined, e => { if (e.state === 'receiving' && e.got > (cut + 1) * 6 * PIECE && cut < 5) opened[cut++].close(); }, lanes(opened));
  assert.equal(cut, 5); assert.equal(inn.state, 'done'); await same(inn, 0, data); forget(id);
});
await test('one slow lane holds the others back without breaking anything', async () => {
  const data = random(70 * PIECE), slow = lanes([]);
  const { offer } = slow; let n = 0;
  slow.offer = async () => { const l = await offer(); if (n++ === 2) { const send = l.dc.send; l.dc.send = d => { const copy = typeof d === 'string' ? d : d.slice(); setTimeout(() => send(copy), 700); }; } return l; };
  const { inn, id } = await run([item('w', data)], undefined, undefined, slow);
  assert.equal(inn.state, 'done', inn.detail); await same(inn, 0, data); forget(id);
});
await test('a sender cannot push pieces that were not asked for', async () => {
  const [a, b] = wire(); let inn; a.onmessage = () => {};
  inn = new Incoming(b, 'B', e => { if (e.state === 'offered') queueMicrotask(() => e.accept()); });
  const m = await describe([item('far', random(1))]); m.files[0].size = 500 * PIECE; m.total = 500 * PIECE;
  a.send(JSON.stringify({ t: 'hi', v: 1, device: 'x', lanes: 1 })); a.send(JSON.stringify({ t: 'list', part: JSON.stringify(m), last: true }));
  while (inn.state !== 'receiving') await new Promise(r => setTimeout(r, 2));
  a.send(JSON.stringify({ t: 'p', n: 400, g: 1 }));
  await new Promise(r => setTimeout(r, 20)); assert.equal(inn.state, 'failed'); forget(m.id);
});
await test('a file that can no longer be read is skipped and named', async () => {
  const gone = { path: 'gone', file: { size: 10, type: '', lastModified: 1, slice: () => ({ arrayBuffer: async () => { throw new Error('NotReadable'); } }) } };
  const { out, inn, id } = await run([gone, item('here', random(10))]);
  assert.equal(inn.state, 'done'); assert.deepEqual(inn.skipped, [0]); assert.deepEqual(out.skipped, [0]); assert.deepEqual(inn.done, [1]); forget(id);
});
await test('a zip holds its files uncompressed and in order', async () => {
  const z = Buffer.from(await (await makeZip([{ path: 'a/é.txt', data: new Blob(['hello']), mtime: 1e12 }, { path: 'b', data: new Blob([]) }])).arrayBuffer());
  assert.equal(z.readUInt32LE(0), 0x04034b50); assert.equal(z.readUInt32LE(14), 0x3610a686); assert.ok(z.includes('hello'));
  assert.equal(z.readUInt16LE(z.length - 12), 2); assert.equal(z.readUInt32LE(z.readUInt32LE(z.length - 6)), 0x02014b50);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
