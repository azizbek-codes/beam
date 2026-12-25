// Turns a document into pictures of its pages, on the phone it is on.
//
// The board never gets the document. It gets a picture of one page at a time,
// so nothing inside a file (a link, a script, a macro, a name) reaches it, and
// a page looks there the way it looks here.

export const SHOW_LIMIT = 200 * 1048576;
const MAX_SIDE = 4096, MAX_PIXELS = 12e6;            // what a phone's canvas can hold
export class PageError extends Error { constructor(code) { super(code); this.code = code; } }

// What a file is, by its first bytes. A name can say anything.
export async function kindOf(file) {
  const b = new Uint8Array(await file.slice(0, 1024).arrayBuffer().catch(() => { throw new PageError('unreadable'); }));
  const starts = (...x) => x.every((v, i) => b[i] === v);
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (String.fromCharCode(...b).includes('%PDF-')) return 'pdf';
  if (starts(0x50, 0x4b, 3, 4) && /\.(pptx|ppsx)$/i.test(file.name)) return 'pptx';
  if (starts(0xd0, 0xcf, 0x11, 0xe0) && /\.pp[st]$/i.test(file.name)) return 'ppt';
  return null;
}
export const maybeShown = name => /\.(pdf|jpe?g|png|pptx|ppsx)$/i.test(name);

const script = src => new Promise((ok, no) => {
  if (document.querySelector(`script[src="${src}"]`)) return ok();
  const tag = document.createElement('script');
  tag.src = src; tag.onload = ok; tag.onerror = () => { tag.remove(); no(new PageError('not-saved')); };
  document.head.append(tag);
});
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const here = path => new URL(path, document.baseURI).href;

// Every document answers the same three questions: how many pages, how big is
// one, and draw this part of it at this scale.
async function openPicture(file) {
  const picture = await createImageBitmap(file).catch(() => { throw new PageError('broken'); });
  return {
    count: 1,
    size: async () => [picture.width, picture.height],
    async draw(n, canvas, scale, x, y) {
      const c = canvas.getContext('2d');
      c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
      c.imageSmoothingQuality = 'high';
      c.drawImage(picture, -x, -y, picture.width * scale, picture.height * scale);
    },
    close: () => picture.close(),
  };
}

let pdfjs;
async function openPdf(file) {
  pdfjs ??= import('./vendor/pdf/pdf.js').then(lib => { lib.GlobalWorkerOptions.workerSrc = here('vendor/pdf/worker.js'); return lib; });
  const lib = await pdfjs.catch(() => { pdfjs = null; throw new PageError('not-saved'); });
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), standardFontDataUrl: here('vendor/pdf/fonts/'), wasmUrl: here('vendor/pdf/wasm/'),
    enableXfa: false, isEvalSupported: false, maxImageSize: 60e6, stopAtErrors: false,
  });
  const doc = await task.promise.catch(err => { throw new PageError(err.name === 'PasswordException' ? 'password' : 'broken'); });
  const pages = new Map(), page = n => pages.get(n) || pages.set(n, doc.getPage(n + 1)).get(n);
  let last = Promise.resolve();
  return {
    count: doc.numPages,
    size: async n => { const v = (await page(n)).getViewport({ scale: 1 }); return [v.width, v.height]; },
    draw(n, canvas, scale, x, y) {
      last = last.catch(() => {}).then(async () => {
        const p = await page(n);
        await p.render({ canvas, viewport: p.getViewport({ scale, offsetX: -x, offsetY: -y }), background: '#ffffff' }).promise;
        p.cleanup();
      });
      return last;
    },
    close: () => task.destroy(),
  };
}

async function openSlides(file) {
  await script('vendor/pptx/jszip.js');
  await Promise.all([script('vendor/pptx/chart.js'), script('vendor/pptx/viewer.js')]);
  const bytes = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(bytes).catch(() => { throw new PageError('broken'); });
  const main = zip.file('ppt/presentation.xml');
  if (!main) throw new PageError('other-format');
  const [, cx, cy] = /<p:sldSz[^>]*?\bcx="(\d+)"[^>]*?\bcy="(\d+)"/.exec(await main.async('string')) || [0, 9144000, 6858000];
  const w = cx / 9525, h = cy / 9525;
  const viewer = new PptxViewJS.PPTXViewer({ canvas: canvasOf(16, 9), autoChartRerenderDelayMs: 0 });
  try { await viewer.loadFile(bytes); } catch { throw new PageError('broken'); }
  if (!viewer.getSlideCount()) throw new PageError('broken');
  let last = Promise.resolve(), warm = false;
  return {
    count: viewer.getSlideCount(),
    size: async () => [w, h],
    draw(n, canvas, scale, x, y) {
      last = last.catch(() => {}).then(async () => {
        // The viewer draws whole slides only, so a part is cut from a bigger one.
        const s = Math.min(scale, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
        const full = canvasOf(Math.round(w * s), Math.round(h * s)), dpr = devicePixelRatio || 1;
        full.style.width = full.width / dpr + 'px'; full.style.height = full.height / dpr + 'px';
        if (!warm) { warm = true; await viewer.renderSlide(n, full); }        // charts are read during the first drawing and may miss it
        await viewer.renderSlide(n, full);
        const c = canvas.getContext('2d'), k = s / scale;
        c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
        c.drawImage(full, x * k, y * k, canvas.width * k, canvas.height * k, 0, 0, canvas.width, canvas.height);
      });
      return last;
    },
    close: () => viewer.destroy(),
  };
}

export async function openPages(file) {
  const kind = await kindOf(file);
  if (!kind) throw new PageError('other-format');
  if (kind === 'ppt') throw new PageError('old-slides');
  if (file.size > SHOW_LIMIT) throw new PageError('too-big');
  const doc = await (kind === 'pdf' ? openPdf : kind === 'pptx' ? openSlides : openPicture)(file);
  return { ...doc, kind };
}

// Several files make one row of pages. A file is opened when its page is needed,
// but documents are opened at once, because only they know how many pages they have.
export async function openDeck(files) {
  const parts = [];
  for (const file of files) {
    const kind = await kindOf(file).catch(() => null);
    const later = files.length > 1 && (kind === 'jpg' || kind === 'png') && parts.length;
    parts.push(later ? { file, count: 1, kind } : { file, doc: await openPages(file) });
  }
  for (const p of parts) if (p.doc) { p.count = p.doc.count; p.kind = p.doc.kind; }
  let open = null;                         // of the pictures opened late, only the latest stays
  const find = async n => {
    const part = parts.find(p => (n < p.count ? true : (n -= p.count, false)));
    if (!part.doc) {
      const doc = await openPages(part.file);
      if (open && open !== part) { open.doc.close(); open.doc = null; }
      open = part; part.doc = doc;
    }
    return [part.doc, n];
  };
  let queue = Promise.resolve(), closed = false;
  const inTurn = work => (queue = queue.catch(() => {}).then(work));
  return {
    count: parts.reduce((n, p) => n + p.count, 0),
    slides: parts.some(p => p.kind === 'pptx'),
    // A picture of page n for a screen of width x height. view = { zoom, x, y }: zoom 1
    // shows the whole page, x and y are the middle of what is shown, from 0 to 1.
    picture: (n, width, height, { zoom = 1, x = .5, y = .5 } = {}) => inTurn(async () => {
      if (closed) throw new PageError('left');
      const [doc, at] = await find(n), [w, h] = await doc.size(at);
      const shrink = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
      const W = width * shrink, H = height * shrink, scale = Math.min(W / w, H / h) * zoom;
      const canvas = canvasOf(Math.max(1, Math.round(Math.min(W, w * scale))), Math.max(1, Math.round(Math.min(H, h * scale))));
      const start = (part, whole, middle) => Math.max(0, Math.min(whole - part, middle * whole - part / 2));
      const left = start(canvas.width, w * scale, x), top = start(canvas.height, h * scale, y);
      await doc.draw(at, canvas, scale, left, top).catch(() => { throw new PageError('broken'); });
      const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', .92));
      const shown = [canvas.width, canvas.height];
      canvas.width = canvas.height = 0;    // Safari keeps a canvas in memory until it is emptied
      if (!blob) throw new PageError('memory');
      return { blob, part: [Math.min(1, shown[0] / (w * scale)), Math.min(1, shown[1] / (h * scale))] };      // how much of the page it shows
    }),
    close: () => { closed = true; queue = queue.catch(() => {}).then(() => { for (const p of parts) if (p.doc) p.doc.close(); }); },
  };
}
