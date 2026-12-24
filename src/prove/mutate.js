'use strict';

/**
 * Veredicto — small, deliberate breakages.
 *
 * Generates mutants for a set of changed lines: at most one per line, ordered by
 * how much a survivor tells you. Edits are located in a mask where strings and
 * comments are blank, so no AST is needed and no message text is ever "mutated".
 */

const { mask } = require('../core/mask');
const { isPython } = require('../core/files');

// Nothing worth breaking: imports, logging, type declarations, bare punctuation.
const ARID_RE = /^\s*(?:import\b|from\s+\S+\s+import|export\s+(?:\*|type|interface)|(?:type|interface|declare|enum)\s|@|(?:console|logger|log|logging)\s*[.(]|print\s*\(|[)\]}{,;(]*\s*$|else\b|try\b|finally\b|(?:const|let|var)\s+\{?[^=]*\}?\s*=\s*require\()/;

const JS = [
  [/(?<![=!<>])(===|!==|==|!=)(?!=)/, (m) => ({ '===': '!==', '!==': '===', '==': '!=', '!=': '==' })[m[1]], 'equality flipped'],
  [/(?<=\s)(<=|>=|<|>)(?=\s)/, (m) => ({ '<': '<=', '<=': '<', '>': '>=', '>=': '>' })[m[1]], 'boundary moved'],
  [/&&|\|\|/, (m) => (m[0] === '&&' ? '||' : '&&'), 'and/or swapped'],
  [/(?<=\breturn\s)(?=\S)(?![;\s])([^;\n]+)/, () => 'undefined', 'return value dropped'],
  [/\b(true|false)\b/, (m) => (m[1] === 'true' ? 'false' : 'true'), 'boolean flipped'],
  [/(?<=[\w)\]]\s)([+\-*/])(?=\s[\w(])/, (m) => ({ '+': '-', '-': '+', '*': '/', '/': '*' })[m[1]], 'arithmetic changed'],
  [/(?<=\?\?\s)\S[^;,)\n]*/, () => 'undefined', 'fallback dropped'],
  [/(?<![\w$.])([1-9]\d*)(?![\w$.])/, (m) => String(Number(m[1]) + 1), 'number changed'],
  [/^(\s*)(?:await\s+)?[\w$.]+\([^\n]*\);\s*$/, (m) => `${m[1]};`, 'call removed'],
];

const PY = [
  [/(?<![=!<>])(==|!=)/, (m) => (m[1] === '==' ? '!=' : '=='), 'equality flipped'],
  [/(?<=\s)(<=|>=|<|>)(?=\s)/, (m) => ({ '<': '<=', '<=': '<', '>': '>=', '>=': '>' })[m[1]], 'boundary moved'],
  [/\b(and|or)\b/, (m) => (m[1] === 'and' ? 'or' : 'and'), 'and/or swapped'],
  [/(?<=\breturn\s)(\S[^\n]*)/, () => 'None', 'return value dropped'],
  [/\b(True|False)\b/, (m) => (m[1] === 'True' ? 'False' : 'True'), 'boolean flipped'],
  [/(?<=[\w)\]]\s)([+\-*/])(?=\s[\w(])/, (m) => ({ '+': '-', '-': '+', '*': '/', '/': '*' })[m[1]], 'arithmetic changed'],
  [/(?<![\w.])([1-9]\d*)(?![\w.])/, (m) => String(Number(m[1]) + 1), 'number changed'],
  [/^(\s*)[\w.]+\([^\n]*\)\s*$/, (m) => `${m[1]}pass`, 'call removed'],
];

/**
 * @param {string} src   Whole file.
 * @param {string} file  Its path (decides the language).
 * @param {number[]} lines  1-based line numbers that may be changed.
 * @returns {{line: number, what: string, before: string, after: string, text: string, rank: number}[]}
 */
function mutants(src, file, lines) {
  const py = isPython(file);
  const code = src.split('\n');
  const blank = mask(src, file).split('\n');
  const out = [];
  for (const n of lines) {
    const raw = code[n - 1];
    const seen = blank[n - 1];
    if (raw === undefined || !seen.trim() || ARID_RE.test(seen)) continue;
    // JSX/HTML: `<` and `>` are not comparisons there.
    const markup = !py && /<\/?[A-Za-z][^<>]*>|=>\s*</.test(seen);
    for (const [k, [re, to, what]] of (py ? PY : JS).entries()) {
      if (markup && what === 'boundary moved') continue;
      const cr = seen.endsWith('\r') ? '\r' : '';
      const m = re.exec(cr ? seen.slice(0, -1) : seen);
      if (!m) continue;
      const after = raw.slice(0, m.index) + to(m) + raw.slice(m.index + m[0].length);
      // `return {` opens a literal that continues below: dropping it breaks the syntax, not the logic.
      if (what === 'return value dropped' && !balanced(m[0])) continue;
      if (after === raw) continue;
      const copy = code.slice();
      copy[n - 1] = after;
      out.push({ line: n, what, before: raw.trim(), after: after.trim(), text: copy.join('\n'), rank: k });
      break;
    }
  }
  return out.sort((a, b) => a.rank - b.rank || a.line - b.line);
}

function balanced(s) {
  let d = 0;
  for (const c of s) {
    if ('([{'.includes(c)) d++;
    if (')]}'.includes(c)) d--;
    if (d < 0) return false;
  }
  return d === 0;
}

/** A line that makes the file fail as soon as anything loads it. */
const canary = (src, file) =>
  isPython(file) ? `${src}\nraise RuntimeError("veredicto canary")\n` : `${src}\n;throw new Error("veredicto canary");\n`;

module.exports = { mutants, canary };
