// Beam fountain-coding core.
// A systematic random linear code over GF(2): the receiver can rebuild a file
// from any sufficiently large set of frames, in any order, with no feedback
// channel and no retransmission requests.

const MAGIC = 0xb3;
export const TYPE_META = 0;
export const TYPE_DROP = 1;

// --- deterministic PRNG -----------------------------------------------
// Both sides derive a frame's block set from its 32-bit seed alone, so a
// frame carries its own recipe and needs no ordering.
//
// This has to be splitmix32, not an xorshift. An xorshift is a linear map
// over GF(2), so every bit it emits is a linear function of the seed bits:
// the repair rows it generates all live in a 32-dimensional subspace, the
// rank of the decoder's system stops climbing at 32, and any file over about
// 32 blocks never finishes once frames start going missing. The tests caught
// exactly that. splitmix32's multiplies are nonlinear over GF(2), so the rows
// behave like the independent random vectors the decoder assumes.
export function splitmix32(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s + 0x9e3779b9) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 16), 0x21f0aaad) >>> 0;
    t = Math.imul(t ^ (t >>> 15), 0x735a2d97) >>> 0;
    t = (t ^ (t >>> 15)) >>> 0;
    return t / 4294967296;
  };
}

// --- which blocks a frame carries -------------------------------------
// Seeds below K are systematic: the frame is that block, plain. The sender
// spends its first pass on these, so a clean run costs exactly K frames.
//
// From K upward a frame is a repair row: every block is tossed in or left
// out on a coin flip, giving a dense random vector over GF(2). Sparse LT
// droplets were the first design and they were wrong for this job: after the
// systematic pass most blocks are already known, so a degree-one droplet is
// almost always one the receiver already holds, and the frame is wasted.
// A dense row is independent of everything held so far with probability
// about 1 - 2^-(K-rank), so nearly every repair frame moves the file on.
export function blocksForSeed(seed, K) {
  if (seed < K) return [seed];
  if (K === 1) return [0];
  const rnd = splitmix32(seed);
  const out = [];
  for (let i = 0; i < K; i++) if (rnd() < 0.5) out.push(i);
  if (out.length === 0) out.push(Math.floor(rnd() * K) % K);
  return out;
}

// --- file <-> blocks ---------------------------------------------------
export function toBlocks(bytes, blockSize) {
  const K = Math.max(1, Math.ceil(bytes.length / blockSize));
  const blocks = [];
  for (let i = 0; i < K; i++) {
    const b = new Uint8Array(blockSize);
    b.set(bytes.subarray(i * blockSize, Math.min((i + 1) * blockSize, bytes.length)));
    blocks.push(b);
  }
  return { blocks, K };
}

// Frame index -> seed: a systematic first pass, then droplets.
export function seedForFrame(frameIndex, K) {
  if (frameIndex < K) return frameIndex;
  let s = (frameIndex * 2654435761) >>> 0;
  s ^= s >>> 15; s = (s * 2246822519) >>> 0;
  s ^= s >>> 13; s = (s * 3266489917) >>> 0;
  s ^= s >>> 16;
  return (K + (s % (4294967296 - K))) >>> 0;
}

// XORs b into a, four bytes at a time where the lengths allow it.
function xorInto(a, b) {
  let i = 0;
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0) {
    const n = a.length >> 2, x = new Uint32Array(a.buffer, a.byteOffset, n), y = new Uint32Array(b.buffer, b.byteOffset, n);
    for (let w = 0; w < n; w++) x[w] ^= y[w];
    i = n * 4;
  }
  for (; i < a.length; i++) a[i] ^= b[i];
}

export function makeDroplet(blocks, seed) {
  const K = blocks.length;
  const idx = blocksForSeed(seed, K);
  const out = new Uint8Array(blocks[0].length);
  for (const i of idx) xorInto(out, blocks[i]);
  return out;
}

// --- CRC32 -------------------------------------------------------------
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crcUpdate(c, bytes) {
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c;
}
export const crc32 = bytes => (crcUpdate(0xffffffff, bytes) ^ 0xffffffff) >>> 0;

// --- frames ------------------------------------------------------------
export function encodeMeta({ fileName, fileSize, blockSize, K, crc }) {
  const name = new TextEncoder().encode(fileName).slice(0, 200);
  const buf = new Uint8Array(17 + name.length);
  const dv = new DataView(buf.buffer);
  buf[0] = MAGIC; buf[1] = TYPE_META;
  dv.setUint32(2, fileSize); dv.setUint16(6, blockSize);
  dv.setUint32(8, K); dv.setUint32(12, crc);
  buf[16] = name.length;
  buf.set(name, 17);
  return buf;
}

// `id` is the file's CRC. It rides in every frame, so frames from two
// different files can never be mixed into one system of equations.
export function encodeDroplet(id, seed, K, payload) {
  const buf = new Uint8Array(14 + payload.length);
  const dv = new DataView(buf.buffer);
  buf[0] = MAGIC; buf[1] = TYPE_DROP;
  dv.setUint32(2, id >>> 0); dv.setUint32(6, seed >>> 0); dv.setUint32(10, K);
  buf.set(payload, 14);
  return buf;
}

export const MAX_BLOCKS = 20000;

// Returns null for anything that is not a well-formed Beam frame. A camera
// sees other people's QR codes too, so nothing here is taken on trust.
export function decodeFrame(buf) {
  if (!buf || buf.length < 2 || buf[0] !== MAGIC) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf[1] === TYPE_META) {
    if (buf.length < 17 || buf.length < 17 + buf[16]) return null;
    const fileSize = dv.getUint32(2), blockSize = dv.getUint16(6), K = dv.getUint32(8);
    if (!blockSize || K > MAX_BLOCKS || K !== Math.max(1, Math.ceil(fileSize / blockSize))) return null;
    const crc = dv.getUint32(12);
    return {
      type: TYPE_META, id: crc, fileSize, blockSize, K, crc,
      fileName: new TextDecoder().decode(buf.subarray(17, 17 + buf[16])),
    };
  }
  if (buf[1] === TYPE_DROP) {
    if (buf.length < 15) return null;
    const K = dv.getUint32(10);
    if (!K || K > MAX_BLOCKS) return null;
    return { type: TYPE_DROP, id: dv.getUint32(2), seed: dv.getUint32(6), K, payload: buf.subarray(14) };
  }
  return null;
}

// --- base64 (QR byte mode is not binary-safe through every encoder) -----
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function toB64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | ((b || 0) >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | ((c || 0) >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 63] : '=';
  }
  return out;
}
export function fromB64(str) {
  const clean = str.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let p = 0, acc = 0, bits = 0;
  for (const ch of clean) {
    acc = (acc << 6) | B64.indexOf(ch); bits += 6;
    if (bits >= 8) { bits -= 8; out[p++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, p);
}

// --- decoder -----------------------------------------------------------
// Each droplet is one linear equation over GF(2): the XOR of a known set of
// source blocks. Belief propagation solves these cheaply but stalls near the
// end, when every arriving droplet covers several blocks that are still
// unknown. Incremental Gaussian elimination never stalls: each droplet is
// reduced against the equations already held, and any K independent ones
// finish the file. That is what keeps the frame count close to K whatever
// the camera misses.
export class Decoder {
  constructor() {
    this.meta = null;
    this.words = 0;                 // 32-bit words per coefficient row
    this.pivots = new Map();        // pivot block index -> {coef, data}
    this.deferred = [];             // droplets that arrived before the meta frame
    this.seen = new Set();
    this.framesAccepted = 0;
    this.framesRedundant = 0;
    this.framesRepeated = 0;
  }

  setMeta(meta) {
    if (this.meta) return;
    this.meta = meta;
    this.words = Math.ceil(meta.K / 32);
    const waiting = this.deferred;
    this.deferred = [];
    for (const d of waiting) if (d.data.length === meta.blockSize) this._absorb(d.seed, d.data);
  }

  get solved() { return this.pivots.size; }
  get complete() { return this.meta ? this.pivots.size >= this.meta.K : false; }
  get progress() { return this.meta ? this.pivots.size / this.meta.K : 0; }

  addDroplet(seed, K, payload) {
    if (this.seen.has(seed)) { this.framesRepeated++; return false; }
    if (this.meta && (K !== this.meta.K || payload.length !== this.meta.blockSize)) return false;
    this.seen.add(seed);
    this.framesAccepted++;
    const data = Uint8Array.from(payload);
    if (!this.meta) { this.deferred.push({ seed, data }); return true; }
    this._absorb(seed, data);
    return true;
  }

  _absorb(seed, data) {
    if (this.complete) return;
    const K = this.meta.K;
    const coef = new Uint32Array(this.words);
    for (const i of blocksForSeed(seed, K)) coef[i >> 5] |= 1 << (i & 31);

    for (let i = 0; i < K; i++) {
      if (!(coef[i >> 5] & (1 << (i & 31)))) continue;
      const piv = this.pivots.get(i);
      if (!piv) {                                   // new pivot: keep the row
        this.pivots.set(i, { coef, data });
        return;
      }
      for (let w = 0; w < this.words; w++) coef[w] ^= piv.coef[w];
      xorInto(data, piv.data);
    }
    this.framesRedundant++;                         // row was already implied
  }

  // Rows are in echelon form but not reduced, so walk back down the pivots,
  // clearing blocks that are already known out of each row above.
  assemble() {
    if (!this.complete) return null;
    const { K, blockSize, fileSize } = this.meta;
    const blocks = new Array(K);
    for (let i = K - 1; i >= 0; i--) {
      const row = this.pivots.get(i);
      const val = Uint8Array.from(row.data);
      for (let j = i + 1; j < K; j++) {
        if (!(row.coef[j >> 5] & (1 << (j & 31)))) continue;
        xorInto(val, blocks[j]);
      }
      blocks[i] = val;
    }
    const out = new Uint8Array(K * blockSize);
    for (let i = 0; i < K; i++) out.set(blocks[i], i * blockSize);
    return out.subarray(0, fileSize);
  }
}

// Feeds frames to a decoder and starts a new one when the screen in front of
// the camera switches to a different file.
export class Receiver {
  constructor() { this.id = null; this.decoder = new Decoder(); }
  take(frame) {
    if (this.id !== frame.id) { this.id = frame.id; this.decoder = new Decoder(); }
    if (frame.type === TYPE_META) this.decoder.setMeta(frame);
    else this.decoder.addDroplet(frame.seed, frame.K, frame.payload);
    return this.decoder;
  }
}
