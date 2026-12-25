// Connects two browsers on the same local network with no server.
// What a server would normally pass between them (an SDP offer and answer) is
// packed into about 100 bytes, small enough for one easy QR code each way.
//
// Each code carries the device's DTLS fingerprint, so the encrypted channel can
// only open between the two devices whose codes were scanned.

import { LETTERS } from './letters.js';

const VERSION = 2;
const OFFER = 0, REPLY = 1;
const MAX_CANDIDATES = 6;
const MAX_MESSAGE = 262144;

export class LinkError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// ---- base64url
export function toB64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(text) {
  if (!/^[\w-]+$/.test(text)) return null;
  try { return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)); } catch { return null; }
}

// ---- addresses
export function ipv6ToBytes(ip) {
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const read = part => (part ? part.split(':') : []);
  const head = read(halves[0]), tail = halves.length === 2 ? read(halves[1]) : [];
  const gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return null;
  const words = [...head, ...Array(gap).fill('0'), ...tail];
  if (!words.every(w => /^[0-9a-f]{1,4}$/i.test(w))) return null;
  return Uint8Array.from(words.flatMap(w => { const n = parseInt(w, 16); return [n >> 8, n & 255]; }));
}
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g), h => parseInt(h, 16));

function packAddress(host) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return [4, Uint8Array.from(host.split('.').map(Number))];
  const uuid = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i.exec(host);
  if (uuid) return [1, unhex(uuid.slice(1).join(''))];
  const six = host.includes(':') ? ipv6ToBytes(host) : null;
  return six ? [6, six] : null;
}
function unpackAddress(kind, b) {
  if (kind === 4) return b.join('.');
  const h = hex(b);
  if (kind === 1) return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
  return h.match(/.{4}/g).join(':');
}

// ---- SDP to bytes and back. Nothing from a scanned code is pasted into the
// SDP as text unless it has been checked against a strict pattern first.
export function packSdp(sdp, role, session) {
  const field = re => (re.exec(sdp) || [])[1];
  const ufrag = field(/^a=ice-ufrag:(\S+)/m), pwd = field(/^a=ice-pwd:(\S+)/m);
  const print = field(/^a=fingerprint:sha-256 (\S+)/mi);
  if (!ufrag || !pwd || !print) throw new LinkError('unsupported');
  const found = [];
  for (const m of sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gmi)) {
    const addr = packAddress(m[1]);
    if (addr) found.push([addr[0], addr[1], +m[2]]);
  }
  if (!found.length) throw new LinkError('no-network');
  found.sort((a, b) => (b[0] === 4) - (a[0] === 4));       // IPv4 first: it is what hotspots hand out
  const text = s => { const b = new TextEncoder().encode(s); return [b.length, ...b]; };
  const cands = found.slice(0, MAX_CANDIDATES);
  return Uint8Array.from([
    VERSION, role, ...session, ...text(ufrag), ...text(pwd), ...unhex(print.replace(/:/g, '')), cands.length,
    ...cands.flatMap(([kind, addr, port]) => [kind, ...addr, port >> 8, port & 255]),
  ]);
}

// `known` holds the other device's real addresses, learned from its first code.
// Once the camera is off a browser may hide them again behind made-up names, but
// the port it gives is still right, so the two can be put back together.
export function unpackSdp(bytes, known = [], setup = '') {
  let at = 0;
  const take = n => {
    if (at + n > bytes.length) throw new LinkError('bad-code');
    return bytes.subarray(at, at += n);
  };
  const version = take(1)[0], role = take(1)[0];
  if (version !== VERSION) throw new LinkError('version');
  if (role !== OFFER && role !== REPLY) throw new LinkError('bad-code');
  const session = hex(take(4));
  const text = () => {
    const s = String.fromCharCode(...take(take(1)[0]));
    if (!/^[A-Za-z0-9+/]{4,256}$/.test(s)) throw new LinkError('bad-code');
    return s;
  };
  const ufrag = text(), pwd = text();
  const print = hex(take(32)).toUpperCase().match(/../g).join(':');
  const count = take(1)[0];
  if (!count || count > MAX_CANDIDATES) throw new LinkError('bad-code');
  const lines = [], hosts = [];
  const add = (host, port) => lines.push(`a=candidate:${lines.length + 1} 1 udp ${2113937151 - lines.length} ${host} ${port} typ host`);
  for (let i = 0; i < count; i++) {
    const kind = take(1)[0];
    if (kind !== 1 && kind !== 4 && kind !== 6) throw new LinkError('bad-code');
    const host = unpackAddress(kind, take(kind === 4 ? 4 : 16));
    const [hi, lo] = take(2);
    add(host, hi * 256 + lo);
    if (kind !== 1) hosts.push(host); else for (const h of known) add(h, hi * 256 + lo);
  }
  if (at !== bytes.length) throw new LinkError('bad-code');
  const sdp = [
    'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    ...lines,
    `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${print}`,
    `a=setup:${setup || (role === OFFER ? 'actpass' : 'active')}`, 'a=mid:0', 'a=sctp-port:5000', `a=max-message-size:${MAX_MESSAGE}`, '',
  ].join('\r\n');
  return { role, session, sdp, hosts: [...new Set(hosts)] };
}

// ---- codes as they appear on screen. The first is a link, so a phone's own
// camera app can open it. The reply only means something to the waiting page.
//
// Several people may scan the same first code, and only one reply is taken.
// The encryption handshake is therefore begun by the sender, towards the
// device whose reply it scanned. If the others were to begin it, whoever was
// quickest could get in the way. "?2" says that the sender can do this, and
// "beam-reply2" that the receiver waits for it; older versions say neither.
const REPLY_TAG = 'beam-reply';
export const offerText = (code, base) => base + '?2#c=' + code;
export const replyText = ({ code, waits }) => `${REPLY_TAG}${waits ? '2' : ''}:${code}`;
export function readCode(text) {
  const m = /(\?2)?#c=([\w-]{40,700})$/.exec(text) || /^beam-reply(2)?:([\w-]{40,700})$/.exec(text.trim());
  if (!m) return null;
  const bytes = fromB64url(m[2]);
  if (!bytes) return null;
  return { kind: text.includes('#c=') ? 'offer' : 'reply', code: m[2], bytes, waits: !!m[1] };
}

// ---- connections
// No STUN or TURN server is listed: the page never contacts one, and only
// devices that can already reach each other can connect.
const newPeer = () => {
  if (typeof RTCPeerConnection === 'undefined') throw new LinkError('unsupported');
  return new RTCPeerConnection({ iceServers: [] });
};
const gathered = pc => new Promise(done => {
  const check = () => { if (pc.iceGatheringState === 'complete') done(); };
  pc.addEventListener('icegatheringstatechange', check);
  setTimeout(done, 2500);
  check();
});

export async function makeOffer() {
  const pc = newPeer();
  try {
    const dc = pc.createDataChannel('beam', { ordered: true });
    dc.binaryType = 'arraybuffer';
    const session = crypto.getRandomValues(new Uint8Array(4));
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    return { pc, dc, session: hex(session), code: toB64url(packSdp(pc.localDescription.sdp, OFFER, session)) };
  } catch (err) { pc.close(); throw err; }
}

export async function takeReply(link, { bytes, waits }, known) {
  const r = unpackSdp(bytes, known, waits ? 'passive' : 'active');
  if (r.role !== REPLY || r.session !== link.session) throw new LinkError('other-reply');
  link.hosts = r.hosts;
  await link.pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
}

export async function makeReply({ bytes, waits }, known) {
  const o = unpackSdp(bytes, known, waits ? 'active' : 'actpass');
  if (o.role !== OFFER) throw new LinkError('bad-code');
  const pc = newPeer();
  try {
    const channel = new Promise(done => { pc.ondatachannel = e => { e.channel.binaryType = 'arraybuffer'; done(e.channel); }; });
    await pc.setRemoteDescription({ type: 'offer', sdp: o.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    return { pc, channel, waits, hosts: o.hosts, session: o.session, code: toB64url(packSdp(pc.localDescription.sdp, REPLY, unhex(o.session))) };
  } catch (err) { pc.close(); throw err; }
}

// More connections between two devices that are already linked. Their codes
// travel over the first connection, so nobody has to scan again.
export const moreLinks = hosts => ({
  offer: () => makeOffer(),
  reply: code => makeReply({ bytes: fromB64url(code) }, hosts),
  take: (link, code) => takeReply(link, { bytes: fromB64url(code) }, hosts),
});

// A short code both screens show, made from the keys of the two devices. If
// someone had swapped the connection codes on the way, the two would differ.
// The slow PBKDF2 keeps an attacker from searching for keys that give the same one.
export async function checkCode(pc) {
  const print = d => /^a=fingerprint:sha-256 (\S+)/mi.exec(d.sdp)[1].toUpperCase();
  const prints = [print(pc.localDescription), print(pc.remoteDescription)].sort().join(' ');
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(prints), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('beam check 1'), iterations: 300000 }, base, 64);
  const c = Array.from(new Uint8Array(bits), b => LETTERS[b & 31]).join('');
  return c.slice(0, 4) + ' ' + c.slice(4);
}
