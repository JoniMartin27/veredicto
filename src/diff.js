'use strict';

/**
 * Veredicto — unified-diff parser.
 *
 * Parses `git diff` output into per-file added/removed line records. Pure and
 * dependency-free; shared by every layer (Action, git hooks, agent hooks, CLI).
 *
 * Inside a hunk the line COUNTS in the `@@` header decide what is content, not
 * what the line looks like: deleting the SQL comment `-- drop it` produces the
 * diff line `--- drop it`, which is not a file header.
 *
 * @param {string} diff  Raw unified diff text (e.g. from `git diff --unified=0`).
 * @returns {Array<{
 *   file: string, oldFile: string|null, status: 'added'|'deleted'|'renamed'|'modified',
 *   added: Array<{line:number, content:string}>,
 *   removed: Array<{line:number, content:string}>
 * }>}
 *   `added[].line` is the line number in the NEW file, `removed[].line` in the old one.
 */
function parseDiff(diff) {
  const files = [];
  let cur = null;
  let newLine = 0;
  let oldLine = 0;
  let oldLeft = 0;
  let newLeft = 0;

  for (const rawLine of String(diff).split('\n')) {
    // `diff --git` at column 0 is never content: content lines start with + - or space.
    if (rawLine.startsWith('diff --git')) {
      cur = { file: null, oldFile: null, status: 'modified', added: [], removed: [] };
      files.push(cur);
      oldLeft = newLeft = 0;
      continue;
    }
    if (!cur) continue;
    const raw = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    if (raw.startsWith('@@')) {
      const m = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(raw);
      oldLine = m ? Number(m[1]) : 0;
      oldLeft = m ? Number(m[2] ?? 1) : 0;
      newLine = m ? Number(m[3]) : 0;
      newLeft = m ? Number(m[4] ?? 1) : 0;
      continue;
    }

    if (raw.startsWith('-') && (oldLeft > 0 || !raw.startsWith('--- '))) {
      cur.removed.push({ line: oldLine, content: raw.slice(1) });
      oldLine++;
      oldLeft--;
      continue;
    }
    if (raw.startsWith('+') && (newLeft > 0 || !raw.startsWith('+++ '))) {
      cur.added.push({ line: newLine, content: raw.slice(1) });
      newLine++;
      newLeft--;
      continue;
    }

    if (raw.startsWith('--- ')) {
      const p = headerPath(raw.slice(4), 'a/');
      if (p) cur.oldFile = p;
      if (!cur.file && p) cur.file = p;
    } else if (raw.startsWith('+++ ')) {
      const p = headerPath(raw.slice(4), 'b/');
      if (p) cur.file = p;
    } else if (raw.startsWith('rename from ')) {
      cur.oldFile = unquote(raw.slice(12));
      cur.status = 'renamed';
    } else if (raw.startsWith('rename to ')) {
      cur.file = unquote(raw.slice(10));
    } else if (raw.startsWith('new file mode')) {
      cur.status = 'added';
    } else if (raw.startsWith('deleted file mode')) {
      cur.status = 'deleted';
    } else if (raw.startsWith(' ')) {
      newLine++;
      oldLine++;
      newLeft--;
      oldLeft--;
    }
  }
  return files.filter((f) => f.file);
}

/** The path of a `---`/`+++` header, or null for /dev/null. */
function headerPath(text, prefix) {
  const p = unquote(text.replace(/\t.*$/, '').trim());
  if (p === '/dev/null') return null;
  return p.startsWith(prefix) ? p.slice(2) : p;
}

/** Undo git's C-style quoting of unusual paths (`"a/a\303\261o.js"`). */
function unquote(p) {
  if (!p.startsWith('"') || !p.endsWith('"')) return p;
  const bytes = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\') {
      bytes.push(...Buffer.from(s[i]));
      continue;
    }
    const oct = /^[0-7]{3}/.exec(s.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else {
      i++;
      bytes.push(...Buffer.from({ n: '\n', t: '\t' }[s[i]] ?? s[i] ?? ''));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

module.exports = { parseDiff };
