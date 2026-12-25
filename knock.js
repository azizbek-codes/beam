// Connects a phone to a screen that has no camera, with one scan and no server.
//
// The screen shows one code. It says where the screen can be reached and what
// its keys are, so the phone knows everything it needs. The screen however
// knows nothing about the phone, and there is nothing to carry a reply: no
// camera on the screen, no server, perhaps no internet.
//
// So the phone knocks. Besides the real connection, the screen holds a row of
// numbered doors open: ordinary WebRTC ports that wait for a first greeting. It
// can see at which doors a caller has knocked, and the caller chooses the doors.
// Each of 32 callers knocks at 6 of 32 doors, and which six spells 19 bits.
// Together they spell the phone's address card: the name and password of its
// side of the connection, and the fingerprint of its key. With that the screen
// can answer, and from then on it is a normal encrypted connection.
//
// Only someone who has seen the code can knock, since every greeting is signed
// with the password in it. Only the standard interface of the browser is used.

import { LinkError, toB64url, fromB64url } from './link.js';

export const DOORS = 32, KNOCKS = 8, CALLERS = 32;
const VERSION = 1, MAX_PLACES = 3, DATA_BITS = 14, MARK_BITS = 4;
const EACH = 55;                           // ms between two knocks of one caller; browsers send one greeting every 48

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g), h => parseInt(h, 16));
const wait = ms => new Promise(done => setTimeout(done, ms));

// ---- which doors stand for which number
const CHOOSE = Array.from({ length: DOORS + 1 }, () => Array(KNOCKS + 1).fill(0));
for (let n = 0; n <= DOORS; n++) for (let k = 0; k <= Math.min(n, KNOCKS); k++) CHOOSE[n][k] = k === 0 || k === n ? 1 : CHOOSE[n - 1][k - 1] + CHOOSE[n - 1][k];
export function doorsFor(value) {
  const out = [];
  for (let k = KNOCKS, n = DOORS - 1; k; k--, n--) {
    while (CHOOSE[n][k] > value) n--;
    value -= CHOOSE[n][k]; out.unshift(n);
  }
  return out;
}
export const valueOf = doors => [...doors].sort((a, b) => a - b).reduce((sum, d, i) => sum + CHOOSE[d][i + 1], 0);

// ---- the phone's card: 21 bytes of name and password, 32 of fingerprint, 3 to check the rest
function check(bytes) {
  let c = 0xb7e151;                        // CRC-24
  for (const b of bytes) { c ^= b << 16; for (let i = 0; i < 8; i++) c = c & 0x800000 ? (c << 1 ^ 0x864cfb) & 0xffffff : c << 1; }
  return [c >> 16, c >> 8 & 255, c & 255];
}
const text64 = bytes => btoa(String.fromCharCode(...bytes));
export function makeCard({ ufrag, pwd, print }) {
  // Chrome, Edge and Safari use 4 and 24 characters of base64, Firefox 8 and 32 of hex.
  const firefox = /^[0-9a-f]{8}$/.test(ufrag) && /^[0-9a-f]{32}$/.test(pwd);
  if (!firefox && !(/^[A-Za-z0-9+/]{4}$/.test(ufrag) && /^[A-Za-z0-9+/]{24}$/.test(pwd))) throw new LinkError('unsupported');
  const names = firefox ? [...unhex(ufrag + pwd), 0] : Array.from(atob(ufrag + pwd), c => c.charCodeAt(0));
  const body = [...names, ...unhex(print.replace(/:/g, ''))], sum = check(body);
  if (firefox) sum[0] ^= 255;
  return Uint8Array.from([...body, ...sum]);
}
export function readCard(card) {
  const body = card.subarray(0, 53), sum = check(body), same = (a, b) => a.every((x, i) => x === b[i]);
  const given = Array.from(card.subarray(53)), print = hex(body.subarray(21)).toUpperCase().match(/../g).join(':');
  if (same(sum, given)) return { ufrag: text64(body.subarray(0, 3)), pwd: text64(body.subarray(3, 21)), print };
  given[0] ^= 255;
  return same(sum, given) && !body[20] ? { ufrag: hex(body.subarray(0, 4)), pwd: hex(body.subarray(4, 20)), print } : null;
}
// The card as one number for each caller: 5 bits to say which part, 14 of the card,
// and 4 of a mark picked at random, which keeps two phones apart that knock at once.
export function cardToValues(card, mark = crypto.getRandomValues(new Uint8Array(1))[0] >> 8 - MARK_BITS) {
  const bits = Array.from(card, b => b.toString(2).padStart(8, '0')).join('');
  return Array.from({ length: CALLERS }, (_, i) => (i << DATA_BITS | parseInt(bits.slice(i * DATA_BITS, (i + 1) * DATA_BITS), 2)) << MARK_BITS | mark);
}
// heard: for each caller, the doors it was heard at. Callers heard at too few doors are left out until they are complete.
export function valuesToCard(heard) {
  const marks = new Map();
  for (const doors of heard) {
    if (new Set(doors).size !== KNOCKS) continue;
    const value = valueOf(doors), mark = value & (1 << MARK_BITS) - 1, part = value >> MARK_BITS + DATA_BITS;
    if (part >= CALLERS) continue;
    if (!marks.has(mark)) marks.set(mark, Array.from({ length: CALLERS }, () => []));
    marks.get(mark)[part].push(value >> MARK_BITS & (1 << DATA_BITS) - 1);
  }
  for (const parts of marks.values()) {
    if (parts.some(p => !p.length)) continue;
    // Two phones may have picked the same mark. The first to begin, or else the last, is likely to be whole.
    for (const pick of [p => p[0], p => p[p.length - 1]]) {
      const bits = parts.map(p => pick(p).toString(2).padStart(DATA_BITS, '0')).join('');
      const card = readCard(Uint8Array.from(bits.match(/.{8}/g), b => parseInt(b, 2)));
      if (card) return card;
    }
  }
  return null;
}

// ---- the code on the screen
const field = (sdp, re) => (re.exec(sdp) || [])[1];
const cardOf = sdp => ({ ufrag: field(sdp, /^a=ice-ufrag:(\S+)/m), pwd: field(sdp, /^a=ice-pwd:(\S+)/m), print: field(sdp, /^a=fingerprint:sha-256 (\S+)/mi) });
function packHost(host) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return [4, ...host.split('.').map(Number)];
  const name = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i.exec(host);
  return name ? [1, ...unhex(name.slice(1).join(''))] : null;
}
// One line of the SDP is the real connection, the others are the doors. Browsers differ in which comes first.
const sections = sdp => sdp.split(/\r\nm=/).slice(1);
const inOrder = sdp => sections(sdp).sort((a, b) => /^application/.test(b) - /^application/.test(a));
export function packDoor(sdp) {
  const { ufrag, pwd, print } = cardOf(sdp), lines = inOrder(sdp), places = new Map();
  if (!/^[A-Za-z0-9+/]{4}$/.test(ufrag) || !/^[A-Za-z0-9+/]{24}$/.test(pwd) || !print || lines.length !== DOORS + 1) throw new LinkError('unsupported');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gmi)) {
      if (!packHost(m[1])) continue;       // IPv6 is left out: a hotspot always has IPv4
      if (!places.has(m[1])) places.set(m[1], []);
      places.get(m[1])[i] = +m[2];
    }
  });
  const whole = [...places].filter(([, ports]) => ports.length === DOORS + 1 && !ports.includes(undefined) && Object.keys(ports).length === DOORS + 1);
  if (!whole.length) throw new LinkError('no-network');
  whole.sort(([a], [b]) => /\.local$/i.test(a) - /\.local$/i.test(b));
  const out = whole.slice(0, MAX_PLACES);
  return Uint8Array.from([VERSION, ...Array.from(atob(ufrag + pwd), c => c.charCodeAt(0)), ...unhex(print.replace(/:/g, '')), out.length,
    ...out.flatMap(([host, ports]) => [...packHost(host), ...ports.flatMap(p => [p >> 8, p & 255])])]);
}
export function readDoor(text) {
  const m = /#([bd])=([\w-]{100,900})$/.exec(text.trim()), b = m && fromB64url(m[2]);
  if (!b || b[0] !== VERSION || b.length < 55) return null;
  let at = 55;
  const places = [];
  for (let n = b[54]; n; n--) {
    const kind = b[at++], size = kind === 4 ? 4 : kind === 1 ? 16 : 0, raw = b.subarray(at, at += size);
    if (!size || at + 2 * DOORS + 2 > b.length) return null;
    const h = hex(raw), host = kind === 4 ? Array.from(raw).join('.') : `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
    places.push({ host, ports: Array.from({ length: DOORS + 1 }, () => (b[at++] << 8) + b[at++]) });
  }
  if (!places.length || places.length > MAX_PLACES || at !== b.length) return null;
  return { kind: m[1], ufrag: text64(b.subarray(1, 4)), pwd: text64(b.subarray(4, 22)), print: hex(b.subarray(22, 54)).toUpperCase().match(/../g).join(':'), places };
}

const newPeer = more => {
  if (typeof RTCPeerConnection === 'undefined') throw new LinkError('unsupported');
  return new RTCPeerConnection({ iceServers: [], ...more });
};
const HEAD = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0'];
const keys = ({ ufrag, pwd, print }, setup) => [`a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${print}`, `a=setup:${setup}`];
const DATA = ['m=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0'];
const sdpOf = lines => [...HEAD, ...lines, ''].join('\r\n');

// ---- the screen
export async function openDoor() {
  const pc = newPeer({ bundlePolicy: 'max-compat' });      // every line gets a port of its own
  try {
    const dc = pc.createDataChannel('beam', { ordered: true });
    dc.binaryType = 'arraybuffer';
    for (let i = 0; i < DOORS; i++) pc.addTransceiver('audio', { direction: 'recvonly' });       // a port, no sound
    await pc.setLocalDescription(await pc.createOffer());
    let bytes = null;
    for (const until = Date.now() + 6000; !bytes;) {
      await wait(60);
      try { bytes = packDoor(pc.localDescription.sdp); } catch (err) { if (err.code === 'unsupported' || Date.now() > until) throw err; }
      if (bytes && pc.iceGatheringState !== 'complete' && Date.now() < until - 5000) bytes = null;                // a second network may still turn up
    }
    return { pc, dc, code: toB64url(bytes), made: Date.now() };
  } catch (err) { pc.close(); throw err; }
}
// b: a board that shows what the phone sends. d: a device that takes files.
export const doorText = (code, base, kind = 'b') => `${base}#${kind}=${code}`;

// Waits until a phone has knocked its whole card, then lets it in. Returns the
// fingerprint of its key, or null if the door was closed first.
export async function answerDoor({ pc }, { onKnock = () => {}, pause = () => 180 } = {}) {
  let first = true;
  for (;;) {
    if (pc.signalingState === 'closed') return null;
    const doors = new Map(), callers = new Map(), mids = new Map();
    const stats = await pc.getStats().catch(() => null);
    if (!stats) return null;
    // Which transport is which door follows from the ports in our own SDP.
    inOrder(pc.localDescription.sdp).slice(1).forEach((line, i) => { for (const m of line.matchAll(/^a=candidate:\S+ 1 udp \d+ \S+ (\d+) typ host/gmi)) mids.set(+m[1], i); });
    stats.forEach(s => { if (s.type === 'local-candidate' && s.protocol === 'udp' && mids.has(s.port)) doors.set(s.transportId, mids.get(s.port)); });
    stats.forEach(s => {
      if (s.type !== 'remote-candidate' || !doors.has(s.transportId)) return;
      if (!callers.has(s.port)) callers.set(s.port, new Set());
      callers.get(s.port).add(doors.get(s.transportId));
    });
    if (callers.size && first) { first = false; onKnock(); }
    const card = valuesToCard(callers.values());
    if (card) {
      const lines = sections(pc.localDescription.sdp).map(line => {
        const mid = field(line, /^a=mid:(\S+)/m);
        return /^application/.test(line) ? ['a=group:BUNDLE ' + mid, [...DATA, ...keys(card, 'passive'), 'a=mid:' + mid, 'a=sctp-port:5000', 'a=max-message-size:262144']]
          : ['', ['m=audio 0 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0', ...keys(card, 'passive'), 'a=rtpmap:111 opus/48000/2', 'a=inactive', 'a=mid:' + mid]];
      });
      const answer = sdpOf([lines.map(l => l[0]).join(''), ...lines.flatMap(l => l[1])]);
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
      return card.print;
    }
    await wait(callers.size ? 60 : pause());
  }
}

// ---- the phone
// Greets every address of the small network this phone is in, at one door of the
// screen. Only the screen can answer, because the greeting is signed with its password.
const LINES = 8;
async function lookAround(pc, port, door, helpers) {
  await wait(Math.max(0, pc.iceGatheringState === 'complete' ? 0 : 500));
  const mine = [...pc.localDescription.sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ ((?:10|172|192)\.\d+\.\d+)\.(\d+) \d+ typ host/gmi)].slice(0, 2);
  if (!mine.length) return null;           // the browser hides this phone's own address too
  const p = newPeer(); helpers.push(p);
  await p.setRemoteDescription({ type: 'offer', sdp: sdpOf(Array.from({ length: LINES }, (_, i) =>
    ['m=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0', ...keys(door, 'actpass'), 'a=rtcp-mux', 'a=sendonly', 'a=rtpmap:111 opus/48000/2', `a=mid:${i}`]).flat()) });
  await p.setLocalDescription(await p.createAnswer());
  const all = mine.flatMap(([, net, own]) => Array.from({ length: 254 }, (_, i) => i + 1).filter(n => n !== +own).map(n => `${net}.${n}`));
  await Promise.all(all.map((host, i) => p.addIceCandidate({ candidate: `candidate:${i + 1} 1 udp ${2000000 - i} ${host} ${port} typ host`, sdpMLineIndex: i % LINES }).catch(() => {})));
  for (const until = performance.now() + 2500 * mine.length + 1500; performance.now() < until; await wait(80)) {
    const stats = await p.getStats();
    for (const s of stats.values()) if (s.type === 'candidate-pair' && s.state === 'succeeded') { const r = stats.get(s.remoteCandidateId); if (r) return r.address || r.ip; }
  }
  return null;
}
// onStep('found') runs once the screen has been reached.
export async function knock(door, { certificate, onStep = () => {}, turns = 4, patience = 1200 } = {}) {
  const pc = newPeer(certificate ? { certificates: [certificate] } : {}), helpers = [];
  const close = () => { for (const p of helpers.splice(0)) p.close(); };
  try {
    const early = [];                      // the screen may speak before the caller of this function listens
    const channel = new Promise(done => { pc.ondatachannel = e => { e.channel.binaryType = 'arraybuffer'; e.channel.onmessage = m => early.push(m.data); done(e.channel); }; });
    const candidate = (host, port, rank) => `candidate:${rank} 1 udp ${1000000 + rank * 1000} ${host} ${port} typ host`;
    await pc.setRemoteDescription({ type: 'offer', sdp: sdpOf(['a=group:BUNDLE 0', ...DATA, ...keys(door, 'active'), 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144']) });
    await pc.setLocalDescription(await pc.createAnswer());
    const values = cardToValues(makeCard(cardOf(pc.localDescription.sdp)));

    // The callers: one connection with a port for each. The screen never answers them beyond the greeting.
    const callers = async () => {
      const p = newPeer(); helpers.push(p);
      await p.setRemoteDescription({ type: 'offer', sdp: sdpOf(Array.from({ length: CALLERS }, (_, i) =>
        ['m=audio 9 UDP/TLS/RTP/SAVPF 111', 'c=IN IP4 0.0.0.0', ...keys(door, 'actpass'), 'a=rtcp-mux', 'a=sendonly', 'a=rtpmap:111 opus/48000/2', `a=mid:${i}`]).flat()) });
      await p.setLocalDescription(await p.createAnswer());
      return p;
    };
    let ready = callers();
    // Which of the screen's addresses can be reached is known as soon as it returns one greeting.
    const reached = () => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
    const settled = async (test, ms) => { for (const until = performance.now() + ms; !test(); await wait(15)) if (performance.now() > until) return false; return true; };
    let place = null;
    const tryAt = async (p, ms) => {
      await pc.addIceCandidate({ candidate: candidate(p.host, p.ports[0], ++tries), sdpMLineIndex: 0 });
      if (!place && await settled(reached, ms)) place = p;
    };
    let tries = 0;
    for (const p of door.places) if (!place) await tryAt(p, 1300);
    if (!place) {
      // Some phones and networks cannot look up the screen's made-up name. Then ask at each address nearby.
      const hidden = door.places.find(p => /\.local$/.test(p.host)), host = hidden && await lookAround(pc, hidden.ports[1], door, helpers);
      if (host) await tryAt({ host, ports: hidden.ports }, 3000);
      else if (await settled(reached, 3000)) place = door.places[door.places.length - 1];
    }
    if (!place) throw new LinkError('no-screen');
    onStep('found');
    let dc = null;
    channel.then(c => { dc = c; });
    const open = () => dc && dc.readyState === 'open';
    // A lost knock spoils one caller's number, so the whole card is knocked again, by new callers, until the door opens.
    for (let turn = 0; turn < turns && !open(); turn++) {
      const p = await ready;
      if (turn < turns - 1) ready = null;
      for (let k = 0; k < KNOCKS && !open(); k++) {
        for (const [i, v] of values.entries()) p.addIceCandidate({ candidate: candidate(place.host, place.ports[doorsFor(v)[k] + 1], k + 1), sdpMLineIndex: i }).catch(() => {});
        await wait(EACH);
      }
      if (await settled(open, patience)) break;
      if (turn < turns - 1) ready = callers();
    }
    if (!open()) throw new LinkError('no-answer');
    close();
    return { pc, dc, early };
  } catch (err) { close(); pc.close(); throw err; }
}
