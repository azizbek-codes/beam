// Locks files into one .beam file that anyone can carry or forward, for a
// receiver who is far away. Only the key opens it; nobody on the way can.
//
// Layout: "BEAMSEAL", version, 16-byte salt, then 1 MB pieces, each encrypted
// with AES-256-GCM. The AES key comes from the 16 letters (PBKDF2). A piece's nonce holds
// its number and whether it is the last, so pieces cannot be swapped, dropped
// or cut off unnoticed. Inside: the length of the file list, the list, the files.
import { cleanPath, uniquePaths } from './transfer.js';
import { LETTERS } from './letters.js';

const MAGIC = new TextEncoder().encode('BEAMSEAL'), VERSION = 1, HEAD = 25;
const PIECE = 1048576, TAG = 16, ROUNDS = 310000, MAX_LIST = 32 * 1048576;

export class SealError extends Error {}

// 16 letters, 80 random bits. PBKDF2 adds the work of about 18 more.
export function newKey() {
  const c = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => LETTERS[b & 31]).join('');
  return c.match(/..../g).join('-');
}
export const cleanKey = text => text.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');

async function keyFrom(words, salt, use) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(cleanKey(words)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, base, { name: 'AES-GCM', length: 256 }, false, [use]);
}
function nonce(n, last) {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(7, n);
  iv[11] = last ? 1 : 0;
  return iv;
}

// items: [{ path, file }]. The result goes into `store` piece by piece, so the size is limited by the disk, not the memory.
export async function seal(items, words, store, onProgress = () => {}) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), key = await keyFrom(words, salt, 'encrypt');
  const list = new TextEncoder().encode(JSON.stringify(items.map(({ path, file }) => ({ path, size: file.size, type: file.type || '', mtime: file.lastModified || 0 }))));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, list.length);
  const plain = new Blob([length, list, ...items.map(i => i.file)]), count = Math.ceil(plain.size / PIECE);
  await store.open(0, 0);
  await store.write(Uint8Array.of(...MAGIC, VERSION, ...salt).buffer);
  for (let n = 0; n < count; n++) {
    const bytes = await plain.slice(n * PIECE, (n + 1) * PIECE).arrayBuffer();
    await store.write(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce(n, n === count - 1) }, key, bytes));
    onProgress((n + 1) / count);
  }
  await store.close();
  return store.file(0);
}

export async function isSealed(blob) {
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  return head.length === 8 && head.every((b, i) => b === MAGIC[i]);
}

// Tells whether the key belongs to this file, from its first piece only.
export async function opens(blob, words) {
  if (!await isSealed(blob)) return false;
  const head = new Uint8Array(await blob.slice(0, HEAD).arrayBuffer()), first = await blob.slice(HEAD, HEAD + PIECE + TAG).arrayBuffer();
  const key = await keyFrom(words, head.slice(9, HEAD), 'decrypt');
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce(0, blob.size <= HEAD + PIECE + TAG) }, key, first).then(() => true, () => false);
}

// Opens the pieces one at a time and writes file number i of the list to `store` as number i.
export async function unseal(blob, words, store, onProgress = () => {}) {
  if (!await isSealed(blob)) throw new SealError('not-sealed');
  const head = new Uint8Array(await blob.slice(0, HEAD).arrayBuffer());
  if (head[8] !== VERSION) throw new SealError('version');
  const key = await keyFrom(words, head.slice(9, HEAD), 'decrypt');
  const step = PIECE + TAG, count = Math.ceil((blob.size - HEAD) / step);
  if (count < 1) throw new SealError('damaged');
  let files = null, front = new Uint8Array(0), at = -1, left = 0;
  const next = async () => {               // closes the current file and opens the next that has any bytes
    do {
      if (++at >= files.length) return;
      left = files[at].size;
      await store.open(at, 0);
    } while (!left);
  };
  for (let n = 0; n < count; n++) {
    let bytes = await blob.slice(HEAD + n * step, HEAD + (n + 1) * step).arrayBuffer();
    try { bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce(n, n === count - 1) }, key, bytes)); } catch {
      // A wrong key fails on the first piece. So does a file cut down to one piece, which is rarer.
      throw new SealError(n ? 'damaged' : 'wrong-key');
    }
    if (!files) {
      const joined = new Uint8Array(front.length + bytes.length);
      joined.set(front); joined.set(bytes, front.length); front = joined;
      const size = front.length < 4 ? Infinity : new DataView(front.buffer).getUint32(0);
      if (front.length >= 4 && size > MAX_LIST) throw new SealError('damaged');
      if (front.length < 4 + size) { onProgress((n + 1) / count); continue; }
      files = readList(front.subarray(4, 4 + size));
      bytes = front.subarray(4 + size); front = null;
      await next();
    }
    while (bytes.length) {
      if (at >= files.length) throw new SealError('damaged');
      const part = bytes.slice(0, left);
      bytes = bytes.subarray(part.length); left -= part.length;
      await store.write(part.buffer);
      if (!left) await next();
    }
    onProgress((n + 1) / count);
  }
  if (!files || at < files.length) throw new SealError('damaged');
  await store.close();
  return files;
}

function readList(bytes) {
  let list;
  try { list = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new SealError('damaged'); }
  if (!Array.isArray(list) || !list.length || !list.every(f => f && typeof f.path === 'string' && Number.isSafeInteger(f.size) && f.size >= 0)) throw new SealError('damaged');
  const names = uniquePaths(list.map(f => cleanPath(f.path)));
  return list.map((f, i) => ({
    path: names[i], size: f.size, mtime: Number.isFinite(f.mtime) ? f.mtime : 0,
    type: /^[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(f.type) ? f.type : '',
  }));
}
