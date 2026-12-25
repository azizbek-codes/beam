// Reads QR codes from the camera with ZXing (WebAssembly). jsQR stands in where
// that cannot load; it is slower and gives up on dense or grainy codes.
import { LinkError } from './link.js';

// The camera picked with "Switch camera", remembered for next time.
const KEY = 'beam-camera';
let chosen = null;
try { chosen = localStorage.getItem(KEY); } catch { /* storage is blocked */ }
function choose(id) {
  chosen = id;
  try { if (id) localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); } catch { /* it lasts until the page closes */ }
}

export async function openCamera() {
  if (!navigator.mediaDevices) throw new LinkError('no-camera-api');
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: { ...(chosen ? { deviceId: { exact: chosen } } : { facingMode: 'environment' }), width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    });
  } catch (err) {
    if (chosen && err.name !== 'NotAllowedError') { choose(null); return openCamera(); }      // it was unplugged
    throw new LinkError(err.name === 'NotFoundError' || err.name === 'NotSupportedError' ? 'no-camera' : 'camera-blocked');
  }
}

// The readers are big, so they are fetched when a camera is first used, not with the page.
const script = src => new Promise((ok, no) => {
  const tag = document.createElement('script');
  tag.src = src; tag.onload = ok; tag.onerror = () => no(new Error('could not load ' + src));
  document.head.append(tag);
});
let engine;
function zxing() {
  engine ??= (async () => {
    try {
      await script('vendor/zxing-reader.js');
      await ZXingWASM.prepareZXingModule({
        overrides: { locateFile: name => new URL('vendor/' + name, document.baseURI).href }, fireImmediately: true,
      });
      return true;
    } catch { await script('vendor/jsQR.js'); return false; }
  })();
  return engine;
}

const work = document.createElement('canvas');
const wctx = work.getContext('2d', { willReadFrequently: true });

// For a picture that is on a canvas already.
export async function pictureReader() {
  const fast = await zxing();
  return async image => {
    if (!fast) { const hit = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' }); return hit && Uint8Array.from(hit.binaryData); }
    const [hit] = await ZXingWASM.readBarcodes(image, { formats: ['QRCode'], maxNumberOfSymbols: 1, tryInvert: false, tryHarder: false, tryRotate: false, tryDownscale: false });
    return hit && hit.isValid ? hit.bytes : null;
  };
}

export class Scanner {
  // onCode(text, bytes) runs for every code read, repeats included.
  // `other` is the button that moves on to the next camera, shown when there is one.
  constructor(video, onCode, other) {
    this.video = video; this.onCode = onCode; this.stream = null; this.turn = 0;
    this.other = other;
    other.onclick = () => this.nextCamera();
  }

  async start(stream) {
    this.stop();
    this.stream = stream || await openCamera();
    const run = this.stream;
    this.video.srcObject = run;
    this.misses = 0; this.seen = -1;
    await this.video.play().catch(() => {});
    this.describe(run);
    const fast = await zxing();
    const loop = async () => {
      if (this.stream !== run) return;
      try { await this.look(fast, run); } catch { /* one bad picture; the next will do */ }
      if (this.stream === run) this.raf = requestAnimationFrame(loop);
    };
    loop();
  }

  async describe(run) {
    const { facingMode, deviceId } = run.getVideoTracks()[0].getSettings();
    // A camera that faces the person is easier to aim with a mirrored picture. Reading is not affected.
    this.video.classList.toggle('mirror', facingMode ? facingMode === 'user' : matchMedia('(pointer: fine)').matches);
    const cameras = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(d => d.kind === 'videoinput' && d.deviceId);
    if (this.stream !== run) return;
    this.cameras = cameras.map(d => d.deviceId); this.current = deviceId;
    this.other.hidden = cameras.length < 2;
  }
  async nextCamera() {
    const next = this.cameras[(this.cameras.indexOf(this.current) + 1) % this.cameras.length];
    this.stop();                           // many phones can only run one camera at a time
    const turn = this.turn;
    choose(next);
    try {
      const stream = await openCamera();
      if (turn === this.turn) await this.start(stream); else stream.getTracks().forEach(t => t.stop());
    } catch { choose(null); this.other.hidden = false; }
  }

  async look(fast, run) {
    const v = this.video;
    if (!v.videoWidth || v.currentTime === this.seen) return;     // same picture as last time
    this.seen = v.currentTime;
    // Only the centre square is read, which is also all the person sees.
    const cut = Math.min(v.videoWidth, v.videoHeight), side = Math.min(fast ? 960 : 640, cut);
    if (work.width !== side) work.width = work.height = side;
    wctx.drawImage(v, (v.videoWidth - cut) / 2, (v.videoHeight - cut) / 2, cut, cut, 0, 0, side, side);
    const image = wctx.getImageData(0, 0, side, side);
    if (!fast) {
      const hit = jsQR(image.data, side, side, { inversionAttempts: 'dontInvert' });
      if (hit) this.onCode(hit.data, Uint8Array.from(hit.binaryData));
      return;
    }
    // The quick search nearly always works. After a run of misses, look harder now and then.
    const hard = this.misses > 8 && this.misses % 4 === 0;
    const [hit] = await ZXingWASM.readBarcodes(image, {
      formats: ['QRCode'], maxNumberOfSymbols: 1, tryInvert: false, tryHarder: hard, tryRotate: hard, tryDownscale: hard,
    });
    if (this.stream !== run) return;
    if (hit && hit.isValid) { this.misses = 0; this.onCode(hit.text, hit.bytes); } else this.misses++;
  }

  stop() {
    this.turn++; this.other.hidden = true;
    cancelAnimationFrame(this.raf);
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
}
