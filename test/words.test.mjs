// Every text of the interface has to exist in every language, with the same blanks to fill.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
const ROOT = path.resolve(import.meta.dirname, '..'), read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

export function texts() {
  const all = new Map(), add = (key, at) => { if (/[A-Za-z]/.test(key.replace(/\{\}/g, ''))) all.set(key, at); };
  const html = read('index.html').replace(/<head>[\s\S]*?<\/head>|<svg[\s\S]*?<\/svg>|<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
  const plain = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').trim().replace(/\s+/g, ' ');
  for (const m of html.matchAll(/>([^<]+)</g)) add(plain(m[1]), 'index.html');
  for (const m of html.matchAll(/ (?:placeholder|aria-label|title|alt)="([^"]+)"/g)) add(plain(m[1]), 'index.html');
  for (const f of fs.readdirSync(ROOT).filter(f => f.endsWith('.js') && f !== 'sw.js' && f !== 'lang.js')) {
    const s = read(f);
    for (const m of s.matchAll(/\bT\('((?:[^'\\]|\\.)*)'\)/g)) add(m[1].replace(/\\n/g, '\n').replace(/\\'/g, "'"), f);
    for (const m of s.matchAll(/\bT`/g)) {      // a template: what stands in ${ } becomes {}
      let key = '', i = m.index + 2;
      while (s[i] !== '`') {
        if (s.startsWith('${', i)) {
          let depth = 1; i += 2; key += '{}';
          while (depth) { if (s[i] === '{') depth++; else if (s[i] === '}') depth--; else if (s[i] === '`') { i++; while (s[i] !== '`') i++; } i++; }
        } else if (s.startsWith('\\n', i)) { key += '\n'; i += 2; } else key += s[i++];
      }
      add(key, f);
    }
  }
  for (const w of ['Android phone', 'Android tablet', 'Windows PC', 'Linux computer', 'Device']) add(w, 'app.js');
  return all;
}
if (process.argv[1] === import.meta.filename) {
  const all = texts();
  if (process.argv[2] === 'list') { console.log(JSON.stringify([...all.keys()], null, 0)); process.exit(); }
  const SAME = new Set(['Beam', 'XXXX-XXXX-XXXX-XXXX']);
  for (const lang of ['uz', 'ru']) {
    const words = (await import(`../lang/${lang}.js`)).default, blanks = s => (s.match(/\{\d?\}/g) || []).length;
    const missing = [...all.keys()].filter(k => !words[k] && !SAME.has(k)), stale = Object.keys(words).filter(k => k[0] !== '#' && !all.has(k));
    const uneven = Object.keys(words).filter(k => k[0] !== '#' && blanks(k) !== blanks(words[k]));
    assert.deepEqual({ missing, stale, uneven }, { missing: [], stale: [], uneven: [] }, lang);
    for (const w of ['file', 'locked file', 'person']) assert(words['#' + w], `${lang}: no forms for ${w}`);
    console.log(`  pass  ${lang}: all ${all.size} texts, blanks match`);
  }
}
