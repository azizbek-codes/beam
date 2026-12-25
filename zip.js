// Packs files into one .zip without compressing them, so every byte inside is
// the original. Used to save a folder or many files in one go.
import { crcUpdate } from './fountain.js';

export const ZIP_LIMIT = 0xffffffff;      // plain zip offsets are 32 bits
const HEADER = 30, ENTRY = 46;

export const zipFits = files => files.length < 65535
  && files.reduce((n, f) => n + f.data.size + HEADER + ENTRY + 2 * new TextEncoder().encode(f.path).length, 22) < ZIP_LIMIT;

async function crcOf(blob, onBytes) {
  let crc = 0xffffffff;
  const STEP = 4 * 1048576;
  for (let at = 0; at < blob.size; at += STEP) {
    const bytes = new Uint8Array(await blob.slice(at, at + STEP).arrayBuffer());
    crc = crcUpdate(crc, bytes);
    onBytes(bytes.length);
  }
  return ~crc >>> 0;
}

// files: [{ path, data: Blob, mtime }]
export async function makeZip(files, onBytes = () => {}) {
  if (!zipFits(files)) throw new Error('too big for one zip');
  const parts = [], central = [];
  let at = 0;
  for (const { path, data, mtime } of files) {
    const name = new TextEncoder().encode(path), crc = await crcOf(data, onBytes);
    const d = new Date(mtime || Date.now()), year = Math.min(127, Math.max(0, d.getFullYear() - 1980));
    const time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1;
    const date = year << 9 | (d.getMonth() + 1) << 5 | d.getDate();
    const common = dv => {               // the 26 bytes both records share
      const w = (o, v, n = 2) => (n === 4 ? dv.setUint32(o, v, true) : dv.setUint16(o, v, true));
      w(0, 20); w(2, 0x0800); w(4, 0); w(6, time); w(8, date);
      w(10, crc, 4); w(14, data.size, 4); w(18, data.size, 4); w(22, name.length); w(24, 0);
    };
    const local = new Uint8Array(HEADER), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); common(new DataView(local.buffer, 4));
    parts.push(local, name, data);
    const entry = new Uint8Array(ENTRY), ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true); ev.setUint16(4, 20, true); common(new DataView(entry.buffer, 6));
    ev.setUint32(42, at, true);
    central.push(entry, name);
    at += HEADER + name.length + data.size;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, files.length, true); v.setUint16(10, files.length, true);
  v.setUint32(12, size, true); v.setUint32(16, at, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
