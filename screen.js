// The one-way path: a file as a stream of QR frames. It needs no network of any
// kind, and any number of cameras can read one screen.
import { toBlocks, makeDroplet, seedForFrame, encodeMeta, encodeDroplet, crc32 } from './fountain.js';

export const SCREEN_LIMIT = 5 * 1048576;
export const SPEEDS = { steady: [300, 8], normal: [700, 10], fast: [1400, 12], fastest: [2200, 15] };      // bytes per code, codes per second
export const screenSeconds = (size, blockSize, fps) => Math.max(1, Math.ceil(size / blockSize)) * 8 / 7 / fps;

// The library takes a string and keeps the low byte of each character.
const binary = bytes => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return s; };

// Draws at a whole number of device pixels per module: a stretched symbol has
// uneven modules, and those are what a camera misreads first.
export function drawQR(canvas, text, { version = 0, level = 'L', width = canvas.parentElement.clientWidth } = {}) {
  const qr = qrcode(version, level);
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount(), quiet = 4, total = n + quiet * 2;
  const dpr = window.devicePixelRatio || 1;
  const scale = Math.max(1, Math.floor(width * dpr / total));
  const side = total * scale;
  if (canvas.width !== side) { canvas.width = side; canvas.height = side; }
  canvas.style.width = canvas.style.height = side / dpr + 'px';
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, side, side);
  ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  }
  return (n - 17) / 4;
}

export class ScreenSender {
  constructor(canvas, onFrame) { this.canvas = canvas; this.onFrame = onFrame; this.timer = null; }

  load(name, bytes, blockSize) {
    const { blocks, K } = toBlocks(bytes, blockSize);
    this.file = { name, size: bytes.length, blockSize, blocks, K, crc: crc32(bytes) };
    // Every frame uses the symbol size a full data frame needs, so the code
    // on screen never jumps while a camera is locked on to it.
    const probe = qrcode(0, 'L');
    probe.addData(binary(encodeDroplet(0, 0, K, new Uint8Array(blockSize))), 'Byte');
    probe.make();
    this.version = (probe.getModuleCount() - 17) / 4;
    this.frame = 0; this.shown = 0;
  }
  start(fps) {
    this.stop();
    this.tick();
    this.timer = setInterval(() => this.tick(), 1000 / fps);
  }
  stop() { clearInterval(this.timer); this.timer = null; }
  tick() {
    const f = this.file;
    // One frame in eight is the header, so a phone that joins late still learns
    // the file's name and shape within about a second.
    let frame;
    if (this.shown % 8 === 0) {
      frame = encodeMeta({ fileName: f.name, fileSize: f.size, blockSize: f.blockSize, K: f.K, crc: f.crc });
    } else {
      const seed = seedForFrame(this.frame, f.K);
      frame = encodeDroplet(f.crc, seed, f.K, makeDroplet(f.blocks, seed));
      this.frame++;
    }
    drawQR(this.canvas, binary(frame), { version: this.version });
    this.shown++;
    this.onFrame(this);
  }
}
