// Where a file goes while it arrives. A 1 GB file must not sit in memory, so it
// is written to the browser's private storage as it comes in. Browsers without
// that storage (some private windows) fall back to memory.

const ROOT = 'beam';
const supported = () => !!(navigator.storage && navigator.storage.getDirectory && typeof Worker !== 'undefined');
const rootDir = async create => (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create });

class DiskStore {
  constructor(id) {
    this.id = id; this.onDisk = true; this.calls = new Map(); this.n = 0;
    this.worker = new Worker('store-worker.js');
    this.worker.onmessage = ({ data }) => {
      const call = this.calls.get(data.n);
      this.calls.delete(data.n);
      if (data.error) call.no(Object.assign(new Error(data.error), { name: data.name })); else call.ok(data.value);
    };
    this.worker.onerror = () => { for (const c of this.calls.values()) c.no(new Error('storage worker failed')); this.calls.clear(); };
  }
  call(op, args = {}, move = []) {
    return new Promise((ok, no) => {
      const n = ++this.n;
      this.calls.set(n, { ok, no });
      this.worker.postMessage({ n, op, id: this.id, ...args }, move);
    });
  }
  size(i) { return this.call('size', { i }); }
  open(i, offset) { return this.call('open', { i, offset }); }
  write(buffer) { return this.call('write', { buffer }, [buffer]); }
  close() { return this.call('close'); }
  async file(i) {
    const dir = await (await rootDir(false)).getDirectoryHandle(this.id);
    return (await dir.getFileHandle(String(i))).getFile();
  }
  async end() { await this.close().catch(() => {}); this.worker.terminate(); }
}

class MemoryStore {
  constructor(id) { this.id = id; this.onDisk = false; this.parts = new Map(); this.now = null; }
  bytes(i) { return (this.parts.get(i) || []).reduce((n, p) => n + p.size, 0); }
  async size(i) { return this.bytes(i); }
  async open(i, offset) {
    const whole = new Blob(this.parts.get(i) || []);
    this.now = offset ? [whole.slice(0, offset)] : [];
    this.parts.set(i, this.now);
  }
  async write(buffer) { this.now.push(new Blob([buffer])); }
  async close() { this.now = null; }
  async file(i) { return new Blob(this.parts.get(i) || []); }
  async end() {}
}

export async function openStore(id) {
  if (supported()) {
    const disk = new DiskStore(id);
    try { await disk.call('test'); return disk; } catch { disk.worker.terminate(); }
  }
  return new MemoryStore(id);
}

// A new place for files Beam makes itself, such as a locked copy.
export async function newStore() {
  const id = 'made-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
  writeNote(id, []);                       // dated, so it is cleared after a day like the rest
  const store = await openStore(id);
  store.discard = async () => { await store.end(); await removeStored(name => name === id); };
  return store;
}

// Chrome names 10 GB when that much or more is free, so a site cannot tell devices apart by it. Then the real amount is unknown.
const CHROME_SAYS = 10 * 2 ** 30;
export async function freeSpace() {
  try {
    const { quota, usage } = await navigator.storage.estimate(), free = quota - usage;
    return Math.abs(free - CHROME_SAYS) < 67108864 ? Infinity : free;
  } catch { return Infinity; }
}

// The browser's own figure is not the whole truth, so the room is tried out.
export async function hasRoom(bytes) {
  if (await freeSpace() < bytes) return false;
  if (!supported() || bytes < 1048576) return true;
  const id = 'room-' + Math.random().toString(36).slice(2), store = new DiskStore(id);
  try { return await store.call('room', { bytes }); } catch { return true; }     // it cannot be tried here: the transfer itself will tell
  finally { await store.end(); await removeStored(name => name === id); }
}

// ---- what has been received before, so a transfer can carry on after a reload
const key = id => 'beam:' + id;
export function readNote(id) {
  try { const n = JSON.parse(localStorage.getItem(key(id))); return n && Array.isArray(n.ok) ? n : null; } catch { return null; }
}
export function writeNote(id, ok) {
  try { localStorage.setItem(key(id), JSON.stringify({ ...readNote(id), at: Date.now(), ok })); } catch { /* private window */ }
}

// Locked files kept for other people. They are not cleared after a day: a journey can take weeks.
// list: [{ i, name, size }], the numbers of the files in that place.
export function keepForOthers(id, list) {
  try { localStorage.setItem(key(id), JSON.stringify({ at: Date.now(), ok: [], ...readNote(id), carry: list })); return true; } catch { return false; }
}
export function carried() {
  const all = [];
  try {
    for (let n = 0; n < localStorage.length; n++) {
      const k = localStorage.key(n), note = k.startsWith('beam:') ? readNote(k.slice(5)) : null;
      for (const f of (note && note.carry) || []) all.push({ ...f, id: k.slice(5), at: note.at });
    }
  } catch { /* storage is blocked */ }
  return all.sort((a, b) => a.at - b.at);
}
export async function carriedFile({ id, i, name }) {
  const dir = await (await rootDir(false)).getDirectoryHandle(id);
  return new File([await (await dir.getFileHandle(String(i))).getFile()], name, { type: 'application/octet-stream' });
}
export async function stopCarrying({ id, i }) {
  const note = readNote(id), left = note.carry.filter(f => f.i !== i);
  if (left.length) keepForOthers(id, left); else await removeStored(name => name === id);
}

export async function removeStored(filter = () => true) {
  if (!supported()) return;
  try {
    const root = await rootDir(false);
    for await (const name of root.keys()) {
      if (!filter(name)) continue;
      try { await root.removeEntry(name, { recursive: true }); localStorage.removeItem(key(name)); } catch { /* open in another tab */ }
    }
  } catch { /* nothing stored */ }
}
export async function isStored(id) {
  try { await (await rootDir(false)).getDirectoryHandle(id); return true; } catch { return false; }
}
const DAY = 86400000;
// What other people handed in goes when Beam opens again, also after a crash, unless a tab still collects.
export function dropAfterwards(id) { try { localStorage.setItem(key(id), JSON.stringify({ at: Date.now(), ok: [], ...readNote(id), passing: true })); } catch { /* private window */ } }
export async function removeOld() {
  await removeStored(id => { const n = readNote(id); return !(n && (n.carry || Date.now() - n.at < DAY)); });
  if (navigator.locks) await navigator.locks.request('beam-collect', { ifAvailable: true }, free => free && removeStored(id => readNote(id)?.passing)).catch(() => {});
}

export async function storedBytes() {
  if (!supported()) return 0;
  let n = 0;
  try {
    for await (const dir of (await rootDir(false)).values()) {
      if (dir.kind !== 'directory' || readNote(dir.name)?.carry) continue;
      for await (const f of dir.values()) n += (await f.getFile()).size;
    }
  } catch { /* nothing stored */ }
  return n;
}
