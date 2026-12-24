'use strict';

/**
 * Veredicto — exemptions.
 *
 * A deliberate, reviewed change needs a way through. Two of them exist:
 *
 *   1. A directive in the code, on the line above the finding:
 *        // veredicto-disable-next-line <rule> -- why
 *      File-level findings (reported on line 1) accept `veredicto-disable <rule>`
 *      anywhere in the same file.
 *
 *   2. A commit trailer, for changes that leave no line to annotate — a deleted
 *      file is the obvious one:
 *        Veredicto-Allow: deleted-tests test/old.test.js -- feature removed
 *      The path is optional; the reason is not. Without one it is ignored.
 *
 * An exemption is never silent. The agent that wrote the change can also write
 * the exemption, so exempted findings are returned next to the live ones and
 * every layer shows them to a human.
 */

const { parseDiff } = require('../diff');

const DIRECTIVE = /veredicto-disable(?:-next-line)?(?:\s+([a-z][a-z0-9-]*))?(?:\s*(?:--+|—|–|:)\s*(.*?))?\s*(?:\*\/|-->)?\s*$/i;
const TRAILER = /^[ \t]*Veredicto-Allow:[ \t]*([a-z][a-z0-9-]*)(?:[ \t]+(?!--)(\S.*?))?[ \t]+--[ \t]*(\S.*)$/gim;

/** Exemptions declared in commit messages. */
function trailers(messages) {
  const out = [];
  for (const m of String(messages || '').matchAll(TRAILER)) {
    out.push({ rule: m[1].toLowerCase(), file: m[2] ? m[2].replace(/^(["'`])(.*)\1$/, '$2').replace(/\\/g, '/') : null, reason: m[3].trim() });
  }
  return out;
}

/** Directives added by the diff. */
function directives(files) {
  const out = [];
  for (const f of files) {
    for (const a of f.added) {
      if (!/veredicto-disable/i.test(a.content)) continue;
      const m = DIRECTIVE.exec(a.content) || /veredicto-disable(?:-next-line)?(?:\s+([a-z][a-z0-9-]*))?/i.exec(a.content);
      out.push({ file: f.file, line: a.line, rule: m[1] ? m[1].toLowerCase() : '*', reason: (m[2] || '').trim() });
    }
  }
  return out;
}

/**
 * Split findings into the ones that stand and the ones someone exempted.
 * @returns {{kept: Array, exempted: Array<{reason: string, via: string}>}}
 */
function split(findings, diff, messages = '') {
  const dirs = directives(typeof diff === 'string' ? parseDiff(diff) : diff);
  const trs = trailers(messages);
  const kept = [];
  const exempted = [];
  for (const f of findings) {
    const rule = String(f.rule).toLowerCase();
    const d = dirs.find((x) =>
      x.file === f.file && (x.rule === '*' || x.rule === rule) && (x.line + 1 === f.line || f.line === 1));
    const t = d ? null : trs.find((x) => x.rule === rule && (!x.file || x.file === f.file));
    if (d) exempted.push({ ...f, reason: d.reason, via: 'directive' });
    else if (t) exempted.push({ ...f, reason: t.reason, via: 'trailer' });
    else kept.push(f);
  }
  return { kept, exempted };
}

module.exports = { split, trailers, directives };
