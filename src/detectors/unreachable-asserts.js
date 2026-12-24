'use strict';

/**
 * Veredicto detector — unreachable-asserts.
 *
 * Assertions kept in the file but placed where they never run: behind
 * `if (false)`, or after a bare `return` at the top of a test body. The suite
 * keeps its line count, its coverage of intentions and none of its checks.
 *
 * Dead code without an assertion in it is not reported: `if False: yield` is
 * how Python spells an empty generator. When the block cannot be seen, because
 * only the `if (false) {` was added, the signal is soft.
 */

const { isTestFile, isComment, matchesCode, ASSERT_RE, declaresTest } = require('../core/files');

const RULE = 'unreachable-asserts';
const DEAD_RE = /\bif\s*\(\s*(?:false|0|!1|!true)\s*(?:\)|&&)|(?<!\}\s*)\bwhile\s*\(\s*(?:false|0)\s*\)|^\s*(?:if|while)\s+(?:False|0)\s*:/;
const BARE_RETURN_RE = /^\s*return\s*;?\s*(?:(?:\/\/|#).*)?$/;

const indent = (s) => /^\s*/.exec(s)[0].length;
const idle = (s) => !s.trim() || isComment(s);

/** 'yes', 'no' or 'unseen': is there an assertion in the block opened on line `i`? */
function assertInside(added, i) {
  const own = added[i].content;
  if (ASSERT_RE.test(own)) return 'yes';
  let seen = false;
  for (let j = i + 1; j < added.length && added[j].line === added[j - 1].line + 1; j++) {
    const c = added[j].content;
    if (!c.trim()) continue;
    if (indent(c) <= indent(own)) return 'no';
    seen = true;
    if (!isComment(c) && ASSERT_RE.test(c)) return 'yes';
  }
  return seen ? 'no' : 'unseen';
}

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    for (const f of files) {
      if (!isTestFile(f.file)) continue;
      const add = (line, severity, message) => findings.push({ rule: RULE, severity, file: f.file, line, message });
      f.added.forEach((a, i) => {
        const c = a.content;
        if (isComment(c)) return;
        if (matchesCode(DEAD_RE, c)) {
          const inside = assertInside(f.added, i);
          if (inside === 'yes') add(a.line, 'error', 'Code behind a condition that is always false never runs, and there is an assertion in it.');
          if (inside === 'unseen') add(a.line, 'warning', 'Code behind a condition that is always false never runs: whatever it asserts is not being checked.');
          return;
        }
        // `it('…', () => {` / `return;` / `expect(…)`
        if (!BARE_RETURN_RE.test(c)) return;
        const near = (from, step) => {
          let j = from + step;
          while (f.added[j] && f.added[j].line === f.added[j - step].line + step) {
            if (!idle(f.added[j].content)) return f.added[j].content;
            j += step;
          }
          return '';
        };
        const prev = near(i, -1);
        if (declaresTest(prev, f.file) && /[{:]\s*$/.test(prev) && ASSERT_RE.test(near(i, 1))) {
          add(a.line, 'error', 'The test returns before its first assertion, so it passes without checking anything.');
        }
      });
    }
    return findings;
  },
};
