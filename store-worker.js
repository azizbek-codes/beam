// Writes arriving pieces to the browser's private storage, off the main thread.
let handle = null, at = 0;

async function folder(id) {
  const root = await navigator.storage.getDirectory();
  return (await root.getDirectoryHandle('beam', { create: true })).getDirectoryHandle(id, { create: true });
}
function close() { if (handle) { handle.flush(); handle.close(); handle = null; } }

const ops = {
  async test({ id }) {
    const dir = await folder(id), file = await dir.getFileHandle('test', { create: true });
    const h = await file.createSyncAccessHandle();
    h.close();
    await dir.removeEntry('test');
  },
  async size({ id, i }) {
    try { return (await (await (await folder(id)).getFileHandle(String(i))).getFile()).size; } catch { return 0; }
  },
  async open({ id, i, offset }) {
    close();
    handle = await (await (await folder(id)).getFileHandle(String(i), { create: true })).createSyncAccessHandle();
    handle.truncate(offset);
    at = offset;
  },
  write({ buffer }) {
    const bytes = new Uint8Array(buffer);
    let done = 0;
    while (done < bytes.length) {
      const n = handle.write(bytes.subarray(done), { at });
      if (!n) throw Object.assign(new Error('no space left'), { name: 'QuotaExceededError' });
      done += n; at += n;
    }
  },
  // Makes an empty file of this size and removes it again. The browser refuses when there is no room for it.
  async room({ id, bytes }) {
    const dir = await folder(id), h = await (await dir.getFileHandle('room', { create: true })).createSyncAccessHandle();
    try { h.truncate(bytes); return true; } catch (err) { if (err.name === 'QuotaExceededError') return false; throw err; }
    finally { try { h.truncate(0); } catch { /* it goes with the file */ } h.close(); await dir.removeEntry('room').catch(() => {}); }
  },
  close,
};

// One at a time and in order: a write must never overtake the open before it.
let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try { postMessage({ n: data.n, value: await ops[data.op](data) }); }
    catch (err) { postMessage({ n: data.n, error: String(err.message || err), name: err.name }); }
  });
};
