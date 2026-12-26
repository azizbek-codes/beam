// Keeps the whole app on the device after the first visit.
// Raise the number whenever a file changes.
const CACHE = 'beam-16';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'link.js', 'transfer.js', 'store.js', 'store-worker.js',
  'zip.js', 'seal.js', 'letters.js', 'scanner.js', 'screen.js', 'fountain.js',
  'knock.js', 'board.js', 'present.js', 'pages.js', 'collect.js', 'try.js', 'lang.js', 'lang/uz.js', 'lang/ru.js', 'vendor/qrcode.js', 'vendor/jsQR.js', 'vendor/zxing-reader.js', 'vendor/zxing_reader.wasm',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/favicon-32.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/worksheet.png',
  'fonts/onest-latin-wght-normal.woff2', 'fonts/onest-latin-ext-wght-normal.woff2', 'fonts/onest-cyrillic-wght-normal.woff2'];

// What opens PDF files and slides is as big as the rest together and hardly
// ever changes, so it has a cache of its own and is saved after the app.
const VIEWERS = 'beam-viewers-1';
const VIEWER_FILES = ['vendor/pdf/pdf.js', 'vendor/pdf/worker.js', 'vendor/pdf/wasm/jbig2.wasm', 'vendor/pdf/wasm/openjpeg.wasm', 'vendor/pdf/wasm/qcms_bg.wasm',
  ...['FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb', 'FoxitFixedItalic.pfb', 'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb', 'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb',
    'LiberationSans-Bold.ttf', 'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf'].map(f => 'vendor/pdf/fonts/' + f),
  'vendor/pptx/jszip.js', 'vendor/pptx/chart.js', 'vendor/pptx/viewer.js'];
const SHARED = 'beam-shared';              // files on their way from the phone's Share menu into the page

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('beam-') && ![CACHE, VIEWERS, SHARED].includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// The page asks before it says "ready": everything is looked for, and what is missing is fetched.
self.addEventListener('message', e => {
  if (e.data !== 'app' && e.data !== 'viewers') return;
  const [name, files] = e.data === 'app' ? [CACHE, FILES] : [VIEWERS, VIEWER_FILES];
  e.waitUntil((async () => {
    const cache = await caches.open(name);
    for (const f of files) if (!await cache.match(f)) await cache.add(new Request(f, { cache: 'reload' }));
    return true;
  })().catch(() => false).then(ok => e.ports[0].postMessage(ok)));
});
// "Share" in another app: the files wait in a cache until the page has opened and taken them.
async function shared(request) {
  const cache = await caches.open(SHARED);
  for (const old of await cache.keys()) await cache.delete(old);
  let n = 0;
  for (const f of (await request.formData()).getAll('files')) {
    if (f instanceof File) await cache.put(`shared/${n++}`, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name), 'x-modified': f.lastModified } }));
  }
  return Response.redirect(registration.scope + '#shared', 303);
}
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.href === registration.scope + 'share') return e.respondWith(shared(e.request));
  if (e.request.method !== 'GET') return;
  const find = name => caches.open(name).then(c => c.match(e.request, { ignoreSearch: true }));
  e.respondWith(find(CACHE).then(hit => hit || find(VIEWERS)).then(hit => hit || fetch(e.request).catch(err => {
    if (e.request.mode === 'navigate') return Response.redirect(registration.scope);      // offline, at an address that was not saved
    throw err;
  })));
});
