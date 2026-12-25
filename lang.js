// The words of the interface in three languages. English is the source: a text
// is looked up by its English form, so the code stays readable and a missing
// translation shows in English instead of breaking.
//   T('Send')   T`Needs ${size} free there`
export const LANGS = { en: 'English', uz: 'O‘zbekcha', ru: 'Русский' };
const KEY = 'beam-lang';
function pick() {
  try { const kept = localStorage.getItem(KEY); if (LANGS[kept]) return kept; } catch { /* storage is blocked */ }
  for (const l of navigator.languages || []) if (LANGS[l.slice(0, 2)]) return l.slice(0, 2);
  return 'en';
}
export const lang = pick();
export function setLang(code) {
  try { localStorage.setItem(KEY, code); } catch { /* it cannot be remembered */ }
  location.reload();
}
const words = lang === 'en' ? {} : await import(`./lang/${lang}.js`).then(m => m.default, () => ({}));

export function T(text, ...values) {
  const key = typeof text === 'string' ? text : text.join('{}');
  let n = 0;
  return (words[key] || key).replace(/\{(\d?)\}/g, (_, at) => values[at ? at - 1 : n++]);
}
// "3 files": each language counts in its own way.
const RULES = { en: n => (n === 1 ? 0 : 1), uz: () => 0, ru: n => (n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? 1 : 2) };
const FORMS = { en: { file: ['file', 'files'], 'locked file': ['locked file', 'locked files'], person: ['person', 'people'] } };
export function plural(n, word) {
  const forms = (words['#' + word] || FORMS.en[word]);
  return `${n} ${forms[Math.min(forms.length - 1, RULES[lang](n))]}`;
}

// Devices introduce themselves in English, so that any two languages understand each other.
export const deviceName = name => name.replace(/Android phone|Android tablet|Windows PC|Linux computer|^Device$/, m => T(m));

// The page itself is written in English and translated once, when it opens.
export function translatePage(root = document.body) {
  document.documentElement.lang = lang;
  if (lang === 'en') return;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode, text = node.data.trim().replace(/\s+/g, ' ');
    if (text && words[text] && !node.parentElement.closest('script, style')) node.data = node.data.replace(node.data.trim(), () => words[text]);
  }
  for (const name of ['placeholder', 'aria-label', 'title', 'alt']) {
    for (const node of root.querySelectorAll(`[${name}]`)) { const text = words[node.getAttribute(name)]; if (text) node.setAttribute(name, text); }
  }
}
