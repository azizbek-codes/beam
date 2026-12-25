// One device plays both parts, for someone who has no second one at hand. The
// codes are the real ones: made by the sender, drawn, photographed off the
// page with a tilt, read by the same reader and put together by
// the same receiver. Only the camera and the air between them are missing.
import { ScreenSender, SPEEDS } from './screen.js';
import { pictureReader } from './scanner.js';
import { decodeFrame, crc32, Receiver } from './fountain.js';
import { T } from './lang.js';

const SAMPLE = 'icons/worksheet.png', SIDE = 640, COVERED = 2000;

export class TryIt {
  constructor({ $, Meter, Progress, fmtBytes, fmtTime, onState }) {
    Object.assign(this, { $, Meter, Progress, fmtBytes, fmtTime, onState, run: 0 });
    this.sender = new ScreenSender($('tryQr'), () => this.look());
    this.ctx = $('tryCam').getContext('2d', { willReadFrequently: true });
    $('tryAgain').onclick = () => this.start();
    $('tryCover').onclick = () => this.cover();
  }
  get on() { return !!this.sender.timer; }
  say(text, kind = 'soft') { const p = this.$('trySay'); p.textContent = text; p.className = kind; }

  async start() {
    this.stop();
    const run = this.run;
    this.bar = new this.Progress(); this.meter = new this.Meter(); this.rx = new Receiver();
    this.$('tryBar').replaceChildren(this.bar.node); this.bar.paint(0, 1, 0, '');
    this.$('tryGot').hidden = true; this.$('tryCam').hidden = false; this.$('tryCover').disabled = false;
    this.draw(true); this.say('');
    try {
      const got = await fetch(SAMPLE);
      if (!got.ok) throw new Error('no sample');
      const bytes = new Uint8Array(await got.arrayBuffer());
      this.read = await pictureReader();
      if (run !== this.run) return;
      const [blockSize, fps] = SPEEDS.normal;
      this.sender.load('worksheet.png', bytes, blockSize);
      this.$('tryFile').textContent = `worksheet.png, ${this.fmtBytes(bytes.length)}`;
      this.say(T('The phone reads the codes and puts the file together.'));
      this.sender.start(fps); this.onState();
    } catch { if (run === this.run) this.say(T('The sample could not be loaded. Reload while online.'), 'bad'); }
  }
  stop() {
    this.run++; clearTimeout(this.lid); this.lid = null; this.busy = false;
    this.sender.stop(); this.onState();
    if (this.url) { URL.revokeObjectURL(this.url); this.url = null; }
  }

  // What the phone's camera would see: the laptop's screen, a little crooked.
  draw(dark) {
    const c = this.ctx, code = this.$('tryQr');
    c.fillStyle = dark ? '#15152a' : '#565b6e'; c.fillRect(0, 0, SIDE, SIDE);
    if (dark || !code.width) return;
    c.save(); c.translate(SIDE / 2, SIDE / 2); c.rotate(.035); c.drawImage(code, -SIDE * .43, -SIDE * .43, SIDE * .86, SIDE * .86); c.restore();
  }
  cover() {
    if (!this.on || this.lid) return;
    this.$('tryCover').disabled = true; this.draw(true); this.say(T('Covered. These codes are lost.'), 'bad');
    this.lid = setTimeout(() => {
      this.lid = null; this.$('tryCover').disabled = false; this.say(T('It carries on. Later codes fill the gap.'), 'ok');
    }, COVERED);
  }
  async look() {
    if (this.lid) return;
    this.draw(false);
    if (this.busy) return;                 // still reading the last picture; a missed code does no harm
    this.busy = true;
    const run = this.run;
    try {
      const frame = decodeFrame(await this.read(this.ctx.getImageData(0, 0, SIDE, SIDE)));
      if (frame && run === this.run) this.take(frame);
    } catch { /* one bad picture; the next will do */ } finally { if (run === this.run) this.busy = false; }
  }
  take(frame) {
    const dec = this.rx.take(frame), { meta } = dec;
    if (!meta) return;
    const got = Math.min(meta.fileSize, dec.solved * meta.blockSize);
    this.meter.add(got); this.bar.paint(got, meta.fileSize, this.meter.rate, '');
    if (!dec.complete) return;
    const bytes = dec.assemble();
    this.stop(); this.$('tryCover').disabled = true;
    if (crc32(bytes) !== meta.crc) return this.say(T('The file came through damaged'), 'bad');
    this.url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    this.$('tryGot').src = this.url; this.$('tryGot').hidden = false; this.$('tryCam').hidden = true;
    this.say(T`It arrived in ${this.fmtTime(this.meter.seconds)}, identical to the original.`, 'ok');
  }
}
