// Sealed files: what goes in comes out, and nothing altered gets through.
import assert from 'node:assert/strict';
import { seal, unseal, opens, isSealed, newKey, cleanKey } from '../seal.js';
import { openStore } from '../store.js';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  pass  ' + name); } catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}
console.log('sealed files');
const random = n => { const b = new Uint8Array(n); for (let i = 0; i < n; i += 65536) crypto.getRandomValues(b.subarray(i, i + 65536)); return b; };
const item = (path, bytes) => ({ path, file: new File([bytes], path, { type: 'image/png', lastModified: 7 }) });
const bytes = async b => Buffer.from(await b.arrayBuffer());
const code = newKey(), data = [random(2 * 1048576 + 9), random(0), random(31)];
const lock = async (items, key) => seal(items, key, await openStore('x'));
// Returns the files as unseal() lists them, each with its bytes.
const open = async (blob, key) => { const store = await openStore('y'), list = await unseal(blob, key, store); return Promise.all(list.map(async (f, i) => ({ ...f, data: await store.file(i) }))); };
const sealed = await lock(data.map((d, i) => item(['Дарс/a.png', 'b', 'c 😀'][i], d)), code);

await test('files, names and dates come back exactly', async () => {
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/); assert.ok(await isSealed(sealed));
  const out = await open(sealed, code);
  assert.deepEqual(out.map(f => f.path), ['Дарс/a.png', 'b', 'c 😀']); assert.equal(out[0].mtime, 7); assert.equal(out[0].type, 'image/png');
  for (const [i, d] of data.entries()) assert.ok((await bytes(out[i].data)).equals(Buffer.from(d)));
});
await test('the code may be typed sloppily, a different one fails', async () => {
  assert.equal(cleanKey(' o1l-i0 '), '01110');
  assert.equal((await open(sealed, ' ' + code.toLowerCase().replace(/-/g, ' '))).length, 3);
  await assert.rejects(open(sealed, newKey()), { message: 'wrong-key' });
});
await test('a key finds its own file among others', async () => {
  const other = newKey(), small = await lock([item('s', data[2])], other);
  assert.deepEqual(await Promise.all([opens(sealed, code), opens(small, other), opens(sealed, other), opens(small, code), opens(new Blob(['x']), code)]), [true, true, false, false, false]);
});
await test('names and contents are not readable in the sealed file', async () => {
  const b = await bytes(sealed);
  assert.ok(!b.includes('Дарс') && !b.includes('image/png') && !b.includes('mtime') && !b.includes(Buffer.from(data[2])));
});
await test('empty files, many files and a list longer than one piece', async () => {
  const none = await open(await lock([item('empty', random(0))], code), code);
  assert.equal(none.length, 1); assert.equal(none[0].data.size, 0);
  const many = Array.from({ length: 12000 }, (_, i) => item(`folder/${'n'.repeat(60)}-${i}`, Uint8Array.of(i & 255)));
  const out = await open(await lock(many, code), code);
  assert.equal(out.length, 12000); assert.equal((await bytes(out[11999].data))[0], 11999 & 255);
});
await test('a changed, shortened or reordered file is refused', async () => {
  const b = await bytes(sealed), step = 1048576 + 16;
  const flipped = Buffer.from(b); flipped[25 + step + 40] ^= 1;
  await assert.rejects(open(new Blob([flipped]), code), { message: 'damaged' });
  await assert.rejects(open(new Blob([b.subarray(0, 25 + 2 * step)]), code), { message: 'damaged' });
  const swapped = Buffer.concat([b.subarray(0, 25), b.subarray(25 + step, 25 + 2 * step), b.subarray(25, 25 + step), b.subarray(25 + 2 * step)]);
  await assert.rejects(open(new Blob([swapped]), code));
  await assert.rejects(open(new Blob(['hello']), code), { message: 'not-sealed' });
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
