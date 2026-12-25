// End to end: real QR encoding, a rasterised frame, real jsQR decoding.
// This is the part the unit tests cannot reach — it checks that a frame
// actually fits in a QR symbol and survives a round trip through pixels.
import assert from 'node:assert';
import { createRequire } from 'node:module';
import {
  toBlocks, makeDroplet, seedForFrame, encodeMeta, encodeDroplet,
  decodeFrame, crc32, Decoder,
} from '../fountain.js';

const require = createRequire(import.meta.url);
const qrcode = require('../vendor/qrcode.js');
const jsQR = require('../vendor/jsQR.js');

const bin = bytes => String.fromCharCode(...bytes);
const SCALE = 4, QUIET = 2;

function render(text) {
  const qr = qrcode(0, 'L');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const side = (n + QUIET * 2) * SCALE;
  const px = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c)) continue;
      for (let dy = 0; dy < SCALE; dy++) {
        for (let dx = 0; dx < SCALE; dx++) {
          const x = (c + QUIET) * SCALE + dx, y = (r + QUIET) * SCALE + dy;
          const i = (y * side + x) * 4;
          px[i] = px[i + 1] = px[i + 2] = 0;
        }
      }
    }
  }
  return { px, side, version: qr.getModuleCount() };
}

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  pass  ${name}`); passed++; }
  catch (e) { console.log(`  FAIL  ${name}\n        ${e.message}`); failed++; }
};

console.log('\nqr pipeline');

test('every payload size fits inside one QR symbol', () => {
  for (const blockSize of [300, 700, 1400]) {
    const frame = encodeDroplet(1, 123456, 400, new Uint8Array(blockSize).fill(7));
    const { version } = render(bin(frame));
    assert.ok(version <= 177, `module count ${version} is past QR version 40`);
  }
});

test('a droplet frame survives QR and pixels unchanged', () => {
  const payload = new Uint8Array(500).map((_, i) => (i * 31) & 0xff);
  const frame = encodeDroplet(1, 987654321, 220, payload);
  const { px, side } = render(bin(frame));
  const read = jsQR(px, side, side, { inversionAttempts: 'dontInvert' });
  assert.ok(read, 'jsQR did not read the symbol');
  const back = decodeFrame(Uint8Array.from(read.binaryData));
  assert.strictEqual(back.seed, 987654321);
  assert.strictEqual(back.K, 220);
  assert.deepStrictEqual([...back.payload], [...payload]);
});

test('a header frame survives QR and pixels unchanged', () => {
  const meta = { fileName: 'hisobot 2026.pdf', fileSize: 54321, blockSize: 500, K: 109, crc: 0x1234abcd };
  const { px, side } = render(bin(encodeMeta(meta)));
  const read = jsQR(px, side, side, { inversionAttempts: 'dontInvert' });
  const back = decodeFrame(Uint8Array.from(read.binaryData));
  assert.strictEqual(back.fileName, meta.fileName);
  assert.strictEqual(back.K, meta.K);
  assert.strictEqual(back.crc >>> 0, meta.crc >>> 0);
});

test('a whole file crosses the pipeline with a third of frames missed', () => {
  const size = 24000, blockSize = 500;
  const data = new Uint8Array(size).map((_, i) => (i * 7919 + i % 11) & 0xff);
  const { blocks, K } = toBlocks(data, blockSize);
  const dec = new Decoder();
  let sent = 0, read = 0;
  while (!dec.complete && sent < 4000) {
    let text;
    if (sent % 8 === 3) {
      text = bin(encodeMeta({ fileName: 'f.bin', fileSize: size, blockSize, K, crc: crc32(data) }));
    } else {
      const seed = seedForFrame(sent - Math.floor(sent / 8) - (sent % 8 > 3 ? 1 : 0), K);
      text = bin(encodeDroplet(crc32(data), seed, K, makeDroplet(blocks, seed)));
    }
    sent++;
    if (Math.random() < 0.33) continue;            // the camera blinked
    const { px, side } = render(text);
    const hit = jsQR(px, side, side, { inversionAttempts: 'dontInvert' });
    assert.ok(hit, 'a rendered frame failed to read back');
    read++;
    const f = decodeFrame(Uint8Array.from(hit.binaryData));
    if (f.type === 0) dec.setMeta(f); else dec.addDroplet(f.seed, f.K, f.payload);
  }
  assert.ok(dec.complete, 'transfer did not finish');
  const out = dec.assemble();
  assert.strictEqual(crc32(out), crc32(data));
  assert.deepStrictEqual([...out], [...data]);
  console.log(`        ${K} blocks, ${sent} frames shown, ${read} read by the camera`);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
