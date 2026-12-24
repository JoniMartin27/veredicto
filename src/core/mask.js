'use strict';

/**
 * Veredicto — blank out strings and comments.
 *
 * Returns a text of exactly the same length and the same line breaks, where the
 * characters inside strings, template literals, regex literals and comments are
 * spaces. Anything found in the mask can be located in the original at the same
 * offset, which is how the mutation engine edits code without an AST and without
 * ever "mutating" a word inside an error message.
 *
 * When a construct is ambiguous the choice is to mask more: a missed mutation
 * costs nothing, a mutated string costs a false survivor. The exception is a
 * multi-line string that never closes. In a piece of a file that quote is the
 * END of a string that started outside, and what follows it is code.
 */

const REGEX_AHEAD = /(?:^|[=(,:;!&|?{}[+\-*%~^<>]|\b(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield))\s*$/;

function maskJs(src) {
  const out = src.split('');
  const blank = (from, to) => {
    for (let i = from; i < to && i < out.length; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  // Stack of brace depths: `${` opens code inside a template, its `}` returns to it.
  const templates = [];
  let depth = 0;
  let i = 0;

  const template = (from) => {
    let j = from;
    while (j < src.length) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === '`') { blank(from, j); return j + 1; }
      if (src[j] === '$' && src[j + 1] === '{') {
        blank(from, j);
        templates.push(depth);
        depth++;
        return j + 2;
      }
      j++;
    }
    return from;
  };

  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      let j = src.indexOf('\n', i);
      if (j === -1) j = src.length;
      blank(i, j);
      i = j;
    } else if (c === '/' && n === '*') {
      let j = src.indexOf('*/', i + 2);
      j = j === -1 ? src.length : j + 2;
      blank(i, j);
      i = j;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
    } else if (c === '`') {
      i = template(i + 1);
    } else if (c === '/' && REGEX_AHEAD.test(out.slice(Math.max(0, i - 24), i).join(''))) {
      let j = i + 1;
      let cls = false;
      while (j < src.length && src[j] !== '\n' && (cls || src[j] !== '/')) {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') cls = true;
        else if (src[j] === ']') cls = false;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
    } else {
      if (c === '{') depth++;
      if (c === '}') {
        depth--;
        if (templates.length && templates[templates.length - 1] === depth) {
          templates.pop();
          i = template(i + 1);
          continue;
        }
      }
      i++;
    }
  }
  return out.join('');
}

function maskPy(src) {
  const out = src.split('');
  const blank = (from, to) => {
    for (let i = from; i < to && i < out.length; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '#') {
      let j = src.indexOf('\n', i);
      if (j === -1) j = src.length;
      blank(i, j);
      i = j;
    } else if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i);
      const close = triple ? c.repeat(3) : c;
      let j = i + close.length;
      while (j < src.length && !src.startsWith(close, j) && (triple || src[j] !== '\n')) j += src[j] === '\\' ? 2 : 1;
      if (triple && j >= src.length) {
        i += close.length;
        continue;
      }
      blank(i + close.length, j);
      i = j + close.length;
    } else i++;
  }
  return out.join('');
}

const mask = (src, file) => (/\.py$/i.test(file) ? maskPy(src) : maskJs(src));

const READABLE = /\.(?:[cm]?[jt]sx?|py)$/i;

/**
 * The lines of a diff with strings and comments blanked, masked one run of
 * consecutive lines at a time so that text spread over several lines reads as
 * text. Languages this file cannot read come back untouched.
 *
 * A run can also begin in the MIDDLE of a string, when somebody edits the end of
 * a docstring and the test after it. Its first quote is then a closing one, and
 * pairing it with the next would hide the code in between. Unless that quote is
 * plainly an opening one, each line is read on its own.
 * @param {{line: number, content: string}[]} lines
 * @returns {string[]}
 */
function blanked(lines, file) {
  const opens = (run) => {
    if (run[0].line === 1) return true;
    const quote = /\.py$/i.test(file) ? /"""|'''/ : /`/;
    const i = run.findIndex((l) => quote.test(l.content));
    if (i === -1) return true;
    const at = quote.exec(run[i].content).index;
    // Alone on its line, it opens when what follows is indented deeper.
    const indent = (l) => l.content.search(/\S/);
    if (!/\.py$/i.test(file) && /^\s*[\w$.]*`$/.test(run[i].content) && run[i + 1] && indent(run[i + 1]) > indent(run[i])) return true;
    // `dedent`` opens when the line ends there; `end`;` closes.
    if (!/\.py$/i.test(file) && /[\w$]/.test(run[i].content[at - 1] || '') && (/^\s*[\w$.]+$/.test(run[i].content.slice(0, at)) || run[i].content.slice(at + 1).trim())) return false;
    const before = run[i].content.slice(0, at).replace(/\.py$/i.test(file) ? /\b[rbfu]{1,2}$/i : /[\w$.]+$/, '').trimEnd() || (i ? run[i - 1].content.trimEnd() : '');
    return /(?:[=(,:[{+?&|]|=>|\breturn|\byield|\bawait)$/.test(before);
  };
  if (!READABLE.test(file)) return lines.map((l) => l.content);
  const out = [];
  for (let i = 0; i < lines.length;) {
    let j = i + 1;
    while (j < lines.length && lines[j].line === lines[j - 1].line + 1) j++;
    const run = lines.slice(i, j);
    if (opens(run)) out.push(...mask(run.map((l) => l.content).join('\n'), file).split('\n'));
    else out.push(...run.map((l) => mask(l.content, file)));
    i = j;
  }
  return out;
}

module.exports = { mask, blanked };
