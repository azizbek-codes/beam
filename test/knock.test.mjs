// The knocking code by itself: numbers to doors and back, the card, and two phones at once.
import assert from 'node:assert';
import { DOORS, KNOCKS, CALLERS, doorsFor, valueOf, makeCard, readCard, cardToValues, valuesToCard, doorText, readDoor } from '../knock.js';
const pass = what => console.log('  pass  ' + what);
for (let n = 0; n < 5000; n++) {
  const v = Math.floor(Math.random() * 2 ** 23), d = doorsFor(v);
  assert(new Set(d).size === KNOCKS && d.every(x => x >= 0 && x < DOORS)); assert.equal(valueOf(d), v);
}
pass('5000 numbers become doors and come back');
const hex = n => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString('hex'), b64 = n => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString('base64');
const print = () => hex(32).toUpperCase().match(/../g).join(':');
const chrome = () => ({ ufrag: b64(3), pwd: b64(18), print: print() }), firefox = () => ({ ufrag: hex(4), pwd: hex(16), print: print() });
for (const who of [chrome, firefox]) for (let n = 0; n < 300; n++) { const c = who(); assert.deepEqual(readCard(makeCard(c)), c); }
pass('cards of both kinds of browser');
const heard = (c, mark) => cardToValues(makeCard(c), mark).map(doorsFor);
for (let n = 0; n < 200; n++) {
  const c = chrome(), h = heard(c, n % 16).sort(() => Math.random() - .5);
  assert.deepEqual(valuesToCard(h), c); assert.equal(valuesToCard(h.slice(1)), null);
  assert.equal(valuesToCard(h.map((d, i) => (i ? d : d.slice(1)))), null);
}
pass('the card is read only when all ' + CALLERS + ' callers are complete');
for (let n = 0; n < 200; n++) {
  const a = chrome(), b = chrome(), both = [...heard(a, 3), ...heard(b, 9)].sort(() => Math.random() - .5), got = valuesToCard(both);
  assert([a, b].some(c => c.pwd === got.pwd && c.print === got.print));
}
pass('two phones at the same moment: one is always understood');
for (const bad of ['', 'https://x.y/#b=', 'https://x.y/#b=AAAA', 'https://x.y/#d=' + 'A'.repeat(900), 'https://x.y/#b=!!!']) assert(!readDoor(bad), bad);
for (let n = 0; n < 3000; n++) { const t = Buffer.from(crypto.getRandomValues(new Uint8Array(n % 260))).toString('base64url'); const d = readDoor('https://x.y/#b=' + t); assert(!d || d.places.length); }
pass('broken codes are turned away without an error');
