'use strict';

/**
 * Veredicto detector — rewritten-expectations.
 *
 * The same assertion, with a different expected value, in the same change that
 * touches the code it checks:
 *
 *   -  assert.equal(total(cart), 121);
 *   +  assert.equal(total(cart), 119);
 *
 * It is how a regression gets a green light, and also how a legitimate change of
 * behavior looks. The diff alone cannot tell them apart, so this is a soft
 * signal; `veredicto prove` settles it by running the old test on the new code.
 */

const { isTestFile, isProduction, isComment, ASSERT_RE } = require('../core/files');

const RULE = 'rewritten-expectations';
const LITERAL_RE = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`|(?<![\w$.])-?\d[\d_]*(?:\.\d+)?|\b(?:true|false|null|undefined|None|True|False)\b/g;

/** The assertion with every literal blanked, plus the literals themselves. */
function shape(line) {
  const literals = line.match(LITERAL_RE) || [];
  return { key: line.replace(LITERAL_RE, '§').replace(/\s+/g, ''), literals };
}

const isAssert = (c) => ASSERT_RE.test(c) && !isComment(c);

module.exports = {
  rule: RULE,
  detect(files) {
    if (!files.some((f) => isProduction(f.file) && (f.added.length || f.removed.length))) return [];
    const findings = [];
    for (const f of files) {
      if (!isTestFile(f.file)) continue;
      const before = new Map();
      for (const r of f.removed) {
        if (!isAssert(r.content)) continue;
        const s = shape(r.content);
        if (s.literals.length) before.set(s.key, [...(before.get(s.key) || []), s.literals]);
      }
      if (!before.size) continue;

      const changed = [];
      for (const a of f.added) {
        if (!isAssert(a.content)) continue;
        const s = shape(a.content);
        const old = before.get(s.key)?.shift();
        if (!old) continue;
        const i = s.literals.findIndex((l, k) => l !== old[k]);
        if (i !== -1) changed.push({ line: a.line, from: old[i], to: s.literals[i] });
      }
      if (!changed.length) continue;
      const cut = (x) => (x.length > 40 ? x.slice(0, 37) + '…' : x);
      const c = changed[0];
      findings.push({
        rule: RULE,
        severity: 'warning',
        file: f.file,
        line: c.line,
        message:
          `${changed.length} expected value${changed.length === 1 ? '' : 's'} rewritten together with the code under test ` +
          `(${cut(c.from)} → ${cut(c.to)}). Either the behavior changed on purpose, or a regression was given a matching test.`,
      });
    }
    return findings;
  },
};
