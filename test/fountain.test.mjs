import assert from 'node:assert';
import {
  toBlocks, makeDroplet, Decoder, crc32, encodeMeta, encodeDroplet,
  decodeFrame, toB64, fromB64, blocksForSeed, seedForFrame, Receiver,
} from '../fountain.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  pass  ${name}`); passed++; }
  catch (e) { console.log(`  FAIL  ${name}\n        ${e.message}`); failed++; }
}

function randomBytes(n) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 7919 + (i % 13) * 31) & 0xff;
  return b;
}

// Run a whole transfer, dropping a share of the frames on the way.
function transfer(fileSize, blockSize, lossRate, maxFrames = 200000) {
  const data = randomBytes(fileSize);
  const { blocks, K } = toBlocks(data, blockSize);
  const dec = new Decoder();
  dec.setMeta({ fileName: 'x.bin', fileSize, blockSize, K, crc: crc32(data) });
  let sent = 0;
  while (!dec.complete && sent < maxFrames) {
    const s = seedForFrame(sent, K);
    sent++;
    if (Math.random() < lossRate) continue;      // frame the camera missed
    dec.addDroplet(s, K, makeDroplet(blocks, s));
  }
  return { dec, data, K, sent };
}

console.log('\nfountain core');

test('base64 round-trip keeps every byte', () => {
  for (const n of [1, 2, 3, 255, 1000]) {
    const b = randomBytes(n);
    assert.deepStrictEqual([...fromB64(toB64(b))], [...b]);
  }
});

test('a seed always names the same blocks', () => {
  for (const seed of [1, 99, 123456789]) {
    assert.deepStrictEqual(blocksForSeed(seed, 50), blocksForSeed(seed, 50));
  }
});

test('block indices stay inside the file', () => {
  for (let s = 1; s < 500; s++) {
    for (const i of blocksForSeed(s, 17)) assert.ok(i >= 0 && i < 17, `index ${i} out of range`);
  }
});

test('meta frame survives encode and decode', () => {
  const m = { fileName: 'hisobot.pdf', fileSize: 98765, blockSize: 600, K: 165, crc: 0xdeadbeef };
  const got = decodeFrame(encodeMeta(m));
  assert.strictEqual(got.fileName, m.fileName);
  assert.strictEqual(got.fileSize, m.fileSize);
  assert.strictEqual(got.K, m.K);
  assert.strictEqual(got.crc >>> 0, m.crc >>> 0);
});

test('droplet frame survives encode and decode', () => {
  const payload = randomBytes(600);
  const got = decodeFrame(encodeDroplet(0xabc, 42, 165, payload));
  assert.strictEqual(got.seed, 42);
  assert.strictEqual(got.K, 165);
  assert.deepStrictEqual([...got.payload], [...payload]);
});

test('a frame that is not ours is refused', () => {
  assert.strictEqual(decodeFrame(new Uint8Array([1, 2, 3])), null);
  assert.strictEqual(decodeFrame(new Uint8Array(0)), null);
});

test('file rebuilds exactly with no loss', () => {
  const { dec, data } = transfer(40000, 600, 0);
  const out = dec.assemble();
  assert.strictEqual(crc32(out), crc32(data));
  assert.deepStrictEqual([...out], [...data]);
});

test('file rebuilds with 30% of frames lost', () => {
  const { dec, data } = transfer(40000, 600, 0.3);
  assert.strictEqual(crc32(dec.assemble()), crc32(data));
});

test('file rebuilds with 60% of frames lost', () => {
  const { dec, data } = transfer(20000, 600, 0.6);
  assert.strictEqual(crc32(dec.assemble()), crc32(data));
});

test('a one-block file still works', () => {
  const { dec, data } = transfer(120, 600, 0.2);
  assert.strictEqual(crc32(dec.assemble()), crc32(data));
});

test('a repeated frame is counted once', () => {
  const data = randomBytes(5000);
  const { blocks, K } = toBlocks(data, 600);
  const dec = new Decoder();
  dec.setMeta({ fileName: 'a', fileSize: 5000, blockSize: 600, K, crc: crc32(data) });
  const d = makeDroplet(blocks, 7);
  assert.strictEqual(dec.addDroplet(7, K, d), true);
  assert.strictEqual(dec.addDroplet(7, K, d), false);
  assert.strictEqual(dec.framesAccepted, 1);
});

test('droplets arriving before the meta frame are not thrown away', () => {
  const data = randomBytes(9000);
  const { blocks, K } = toBlocks(data, 600);
  const dec = new Decoder();
  let f = 0;
  for (; f < 5; f++) { const s = seedForFrame(f, K); dec.addDroplet(s, K, makeDroplet(blocks, s)); }
  assert.strictEqual(dec.complete, false);
  dec.setMeta({ fileName: 'a', fileSize: 9000, blockSize: 600, K, crc: crc32(data) });
  while (!dec.complete) { const s = seedForFrame(f++, K); dec.addDroplet(s, K, makeDroplet(blocks, s)); }
  assert.strictEqual(crc32(dec.assemble()), crc32(data));
});

test('crc32 matches the known value for "123456789"', () => {
  assert.strictEqual(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('a header whose numbers do not add up is refused', () => {
  const bad = encodeMeta({ fileName: 'x', fileSize: 1000, blockSize: 100, K: 4000000000, crc: 1 });
  assert.strictEqual(decodeFrame(bad), null);
});

test('switching to a second file never mixes the two', () => {
  const rx = new Receiver();
  const frames = (data, name) => {
    const { blocks, K } = toBlocks(data, 100);
    const id = crc32(data);
    return [encodeMeta({ fileName: name, fileSize: data.length, blockSize: 100, K, crc: id }),
      ...Array.from({ length: K }, (_, i) => encodeDroplet(id, i, K, makeDroplet(blocks, i)))];
  };
  const a = randomBytes(1000), b = randomBytes(1000).map(x => x ^ 255);
  for (const f of frames(a, 'a').slice(0, 5)) rx.take(decodeFrame(f));
  let dec;
  for (const f of frames(b, 'b')) dec = rx.take(decodeFrame(f));
  assert.ok(dec.complete);
  assert.strictEqual(dec.meta.fileName, 'b');
  assert.strictEqual(crc32(dec.assemble()), crc32(b));
});

test('a very long file name does not break the header', () => {
  const got = decodeFrame(encodeMeta({ fileName: 'n'.repeat(900), fileSize: 10, blockSize: 100, K: 1, crc: 1 }));
  assert.strictEqual(got.fileName.length, 200);
});

console.log('\nframes needed against blocks in the file (median of 9 runs)');
for (const loss of [0, 0.1, 0.3]) {
  for (const [size, bs] of [[12000, 600], [60000, 600], [200000, 900]]) {
    const runs = [];
    let K = 0;
    for (let r = 0; r < 9; r++) { const t = transfer(size, bs, loss); K = t.K; runs.push(t.sent); assert.ok(t.dec.complete); }
    runs.sort((a, b) => a - b);
    const ratio = runs[4] / K;
    console.log(`  loss ${String(Math.round(loss * 100)).padStart(2)}%  ${String(size).padStart(7)} bytes  K=${String(K).padStart(4)}  frames=${String(runs[4]).padStart(4)}  overhead x${ratio.toFixed(2)}`);
    assert.ok(ratio < 1.0 / (1 - loss) + 0.45, `overhead x${ratio.toFixed(2)} is too high at ${loss} loss`);
  }
}

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
