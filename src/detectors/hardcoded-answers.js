'use strict';

/**
 * Veredicto detector — hardcoded-answers.
 *
 * Production code that special-cases the exact input of a test and returns the
 * exact output that test expects:
 *
 *   + if (n === 7) return 5040;          // factorial.js
 *     expect(factorial(7)).toBe(5040);   // factorial.test.js
 *
 * Both literals have to appear together in one assertion. Assertions come from
 * the diff and, when the caller can provide them, from every test already in the
 * repository. A soft signal: a mapping (`404` → `'Not found'`) reads the same, so
 * lookup tables and protocol constants are left alone.
 */

const { isTestFile, isProduction, isComment, ASSERT_RE } = require('../core/files');

const RULE = 'hardcoded-answers';
const LIT = `("(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|-?\\d[\\d_]*(?:\\.\\d+)?)`;

const INLINE_RE = new RegExp(`\\bif\\s*\\(?.{0,120}?={2,3}\\s*${LIT}.{0,60}?\\)?\\s*:?\\s*\\{?\\s*return\\s+${LIT}\\s*;?`);
const TERNARY_RE = new RegExp(`={2,3}\\s*${LIT}\\s*\\?\\s*${LIT}\\s*:`);
const IF_RE = new RegExp(`\\b(?:el)?if\\b.{0,120}?={2,3}\\s*${LIT}\\s*\\)?\\s*[:{]\\s*$`);
const RETURN_RE = new RegExp(`^\\s*return\\s+${LIT}\\s*;?\\s*$`);

// Only values that could not be there by chance count as evidence. `'g' → 'kg'`
// and `'openai' → 'gpt-4o'` are mappings, and mappings are ordinary code: on real
// history they were every single match of the first version of this rule.
const digits = (v) => v.replace(/^-|\.|0+$/g, '').length;
const isNumber = (v) => /^-?\d+(?:\.\d+)?$/.test(v);
const distinctive = (v) => (isNumber(v) ? digits(v) >= 3 : v.length >= 5 && /[\s@:/,+()]/.test(v));
const PROTOCOL_RE = /^[1-5]\d\d$/; // HTTP statuses
const telling = (c) =>
  !['0', '1', '-1'].includes(c.input) && !PROTOCOL_RE.test(c.input) && !PROTOCOL_RE.test(c.output) &&
  (isNumber(c.input) ? distinctive(c.output) || distinctive(c.input) : distinctive(c.input));
const value = (l) => l.replace(/^["']|["']$/g, '').replace(/_/g, '');

/** Special cases in the added lines: [{line, input, output}] */
function specialCases(added) {
  const out = [];
  for (let i = 0; i < added.length; i++) {
    const c = added[i].content;
    if (isComment(c)) continue;
    const m = INLINE_RE.exec(c) || TERNARY_RE.exec(c);
    if (m) {
      out.push({ line: added[i].line, input: value(m[1]), output: value(m[2]) });
      continue;
    }
    const open = IF_RE.exec(c);
    const next = added[i + 1];
    const ret = open && next && next.line === added[i].line + 1 ? RETURN_RE.exec(next.content) : null;
    if (ret) out.push({ line: added[i].line, input: value(open[1]), output: value(ret[1]) });
  }
  return out;
}

const literals = (line) => new Set((line.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|(?<![\w$.])-?\d[\d_]*(?:\.\d+)?/g) || []).map(value));

module.exports = {
  rule: RULE,
  detect(files, ctx = {}) {
    const suspects = [];
    for (const f of files) {
      if (!isProduction(f.file)) continue;
      const cases = specialCases(f.added).filter(telling);
      // Four or more in a row is a table, not a shortcut.
      if (cases.length && cases.length < 4) for (const c of cases) suspects.push({ file: f.file, ...c });
    }
    if (!suspects.length) return [];

    const asserts = [];
    for (const f of files) {
      if (isTestFile(f.file)) for (const a of f.added) if (ASSERT_RE.test(a.content)) asserts.push(a.content);
    }
    if (typeof ctx.assertLines === 'function') asserts.push(...ctx.assertLines());

    const findings = [];
    for (const s of suspects) {
      if (s.input === s.output) continue;
      const hit = asserts.some((l) => {
        if (!l.includes(s.input) || !l.includes(s.output)) return false;
        const set = literals(l);
        return set.has(s.input) && set.has(s.output);
      });
      if (!hit) continue;
      findings.push({
        rule: RULE,
        severity: 'warning',
        file: s.file,
        line: s.line,
        message: `Input ${s.input} is special-cased to return ${s.output}, which is exactly the pair a test asserts. The test passes; the logic was not written.`,
      });
    }
    return findings;
  },
};
