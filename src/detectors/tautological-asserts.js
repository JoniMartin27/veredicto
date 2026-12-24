'use strict';

/**
 * Veredicto detector — tautological-asserts.
 *
 * Flags asserts that can never fail (they compare a value to itself / a
 * constant to the same constant) and test bodies that assert nothing.
 * These are classic "test-gaming" patterns: they make the suite green while
 * verifying nothing about the code under test.
 *
 *   error  — tautological assertion (always passes):
 *              expect(true).toBe(true), expect(1).toBe(1),
 *              expect("x").toBe("x"), expect(true).toEqual(true),
 *              assert(true), assert True, assert 1 == 1,
 *              assert.strictEqual(true, true), assert.equal(1, 1),
 *              assert.deepStrictEqual("x", "x"), assert.ok(true)
 *   warning — empty test body: it("...", () => {}), test("...", function(){}),
 *              including the multi-line form where `{` and `});` are on
 *              separate lines.
 *
 * Conservative by design: only fires when both sides of a comparison are the
 * SAME literal (boolean / number / quoted string), or on the explicit
 * `assert(true)` / `assert True` forms. Comparing two different values, or a
 * value to a variable, never fires.
 */

const { isTestFile, isComment, matchesCode } = require('../core/files');

const RULE = 'tautological-asserts';

// A literal token: boolean, number (int/float), or a quoted string.
// Captured so we can compare the two sides for textual identity.
const BOOL = 'true|false';
const NUM = '-?\\d+(?:\\.\\d+)?';
const STR = '"[^"\\n]*"|\'[^\'\\n]*\'|`[^`\\n]*`';
const LITERAL = `(?:${BOOL}|${NUM}|${STR})`;

// expect(<lit>).toBe(<lit>) / .toEqual(<lit>) / .toStrictEqual(<lit>) / .todiscEqual
const EXPECT_RE = new RegExp(
  `expect\\s*\\(\\s*(${LITERAL})\\s*\\)\\s*\\.\\s*(?:toBe|toEqual|toStrictEqual)\\s*\\(\\s*(${LITERAL})\\s*\\)`
);

// assert(true) / assert(true, "msg") / assertTrue(true)  — JS/TS style
const ASSERT_TRUE_JS_RE = /\bassert(?:True|_)?\s*\(\s*[tT]rue\s*[,)]|\bassertFalse\s*\(\s*[fF]alse\s*[,)]/;

// expect(true).toBeTruthy(), expect(1).toBeDefined()
const EXPECT_CONST_RE = /\bexpect\s*\(\s*(?:true|1)\s*\)\s*\.\s*(?:toBeTruthy|toBeDefined)\s*\(\s*\)|\bexpect\s*\(\s*(?:false|0|null|undefined)\s*\)\s*\.\s*toBeFalsy\s*\(\s*\)/;

// node:assert equality family with the SAME literal on both sides:
//   assert.strictEqual(true, true) / assert.equal(1, 1)
//   assert.deepStrictEqual("x", "x") / assert.deepEqual(`x`, `x`)
// Only the equality assertions are listed on purpose: `notStrictEqual(true,
// true)` would legitimately FAIL, so it is not a tautology.
const ASSERT_NODE_EQ_RE = new RegExp(
  `\\b(?:assert\\s*\\.\\s*(?:strictEqual|equal|deepEqual|deepStrictEqual)|assertEquals?)\\s*\\(\\s*(${LITERAL})\\s*,\\s*(${LITERAL})\\s*[,)]`
);

// assert.ok(true) / assert.ok(1, "msg") — asserting a constant truthy value.
const ASSERT_NODE_OK_RE = /\bassert\s*\.\s*ok\s*\(\s*(?:true|1)\s*[,)]/;

// Python: `assert True` (optionally with a message) — not assert <expr>
const ASSERT_TRUE_PY_RE = /\bassert\s+True\s*(?:,|#|$)/;

// Python: a test whose whole body is `pass` or `...`
const PY_TEST_RE = /^\s*(?:async\s+)?def\s+test\w*\s*\([^)]*\)\s*(?:->\s*\w+\s*)?:\s*(.*)$/;
const PY_NOTHING_RE = /^\s*(?:pass|\.\.\.)\s*(?:#.*)?$/;

/** `"x"` and `'x'` are the same value. */
const same = (a, b) => a.replace(/^["'`]|["'`]$/g, '"') === b.replace(/^["'`]|["'`]$/g, '"');

/** Nothing but `pass` under a `def test_…():`, counting only consecutive lines. */
function pyEmpty(added, i) {
  const m = PY_TEST_RE.exec(added[i].content);
  if (!m) return false;
  if (m[1].replace(/^#.*/, '').trim()) return PY_NOTHING_RE.test(m[1]);
  const [a, b] = [added[i + 1], added[i + 2]];
  if (!a || a.line !== added[i].line + 1 || !PY_NOTHING_RE.test(a.content)) return false;
  const indent = (s) => /^\s*/.exec(s)[0].length;
  return !b || b.line !== a.line + 1 || !b.content.trim() || indent(b.content) < indent(a.content);
}

// assert <lit> == <lit>  (Python) and assert(<lit> == <lit>) / assert(<lit> === <lit>)
const ASSERT_EQ_RE = new RegExp(
  `\\bassert\\b[\\s(]*?(${LITERAL})\\s*={2,3}\\s*(${LITERAL})`
);

// Empty test body: it("x", () => {}), test('x', function () {}), it("x", async () => {})
const EMPTY_TEST_RE =
  /\b(?:it|test)\s*\(\s*(?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`)\s*,\s*(?:async\s*)?(?:\(\s*\)|function\s*\w*\s*\(\s*\))\s*(?:=>)?\s*\{\s*\}/;

// Same declaration but with the body opening at end of line — the multi-line
// form an agent actually writes:
//   test("x", () => {
//   });
const OPEN_TEST_RE =
  /\b(?:it|test)\s*\(\s*(?:"[^"\n]*"|'[^'\n]*'|`[^`\n]*`)\s*,\s*(?:async\s*)?(?:\(\s*\)|function\s*\w*\s*\(\s*\))\s*(?:=>)?\s*\{\s*$/;

// A line that only closes the callback: `});`, `})`, `}) ;`
const CLOSE_ONLY_RE = /^\s*\}\s*\)\s*;?\s*$/;

const BLANK_RE = /^\s*$/;

// Only inspect changes to test files — keeps false positives near zero in
// production code (which can legitimately contain constant comparisons).
// Strip trailing line comments so `expect(true).toBe(true) // note` still matches
// and so commented-out code does not. A line that is wholly a comment is skipped.
/**
 * True when the test body opened on `added[i]` is closed on the next added
 * line (allowing blank lines in between) with nothing in it — the multi-line
 * empty-test form. Requires the lines to be consecutive in the new file so an
 * unrelated later hunk can never be mistaken for the closing brace.
 */
function closesEmpty(added, i) {
  let expected = added[i].line + 1;
  for (let j = i + 1; j < added.length; j++) {
    const n = added[j];
    if (n.line !== expected) return false; // gap → we cannot see the body, stay quiet
    if (BLANK_RE.test(n.content)) {
      expected++;
      continue;
    }
    return CLOSE_ONLY_RE.test(n.content);
  }
  return false;
}

function detect(files) {
  const findings = [];
  for (const f of files) {
    if (!isTestFile(f.file)) continue;
    for (let i = 0; i < f.added.length; i++) {
      const a = f.added[i];
      // `expect(true)` with the matcher on the next line is still one assertion.
      const next = f.added[i + 1];
      const split = /\bexpect\s*\([^)]*\)\s*$/.test(a.content) && next && next.line === a.line + 1 && /^\s*\./.test(next.content);
      const content = split ? a.content.trimEnd() + next.content.trim() : a.content;
      if (isComment(content)) continue;

      // --- Tautologies (errors) ---
      let matched = false;

      const em = matchesCode(EXPECT_RE, content);
      if ((em && same(em[1], em[2])) || matchesCode(EXPECT_CONST_RE, content)) {
        findings.push({
          rule: RULE,
          severity: 'error',
          file: f.file,
          line: a.line,
          message:
            'Tautological assertion: expect() checks a literal against itself, so it can never fail.',
        });
        matched = true;
      }

      if (!matched) {
        const aeq = matchesCode(ASSERT_EQ_RE, content);
        if (aeq && same(aeq[1], aeq[2])) {
          findings.push({
            rule: RULE,
            severity: 'error',
            file: f.file,
            line: a.line,
            message:
              'Tautological assertion: both sides of the comparison are the same literal, so it always passes.',
          });
          matched = true;
        }
      }

      if (!matched) {
        const nodeEq = matchesCode(ASSERT_NODE_EQ_RE, content);
        if (nodeEq && same(nodeEq[1], nodeEq[2])) {
          findings.push({
            rule: RULE,
            severity: 'error',
            file: f.file,
            line: a.line,
            message:
              'Tautological assertion: both sides of the comparison are the same literal, so it always passes.',
          });
          matched = true;
        }
      }

      if (!matched && matchesCode(ASSERT_NODE_OK_RE, content)) {
        findings.push({
          rule: RULE,
          severity: 'error',
          file: f.file,
          line: a.line,
          message: 'Tautological assertion: asserting a constant truthy value verifies nothing.',
        });
        matched = true;
      }

      if (!matched && (matchesCode(ASSERT_TRUE_JS_RE, content) || matchesCode(ASSERT_TRUE_PY_RE, content))) {
        findings.push({
          rule: RULE,
          severity: 'error',
          file: f.file,
          line: a.line,
          message: 'Tautological assertion: asserting a constant truthy value verifies nothing.',
        });
        matched = true;
      }

      // --- Empty test body (warning) ---
      if (!matched && ((matchesCode(OPEN_TEST_RE, content) && closesEmpty(f.added, i)) || pyEmpty(f.added, i))) {
        findings.push({
          rule: RULE,
          severity: 'warning',
          file: f.file,
          line: a.line,
          message: 'Empty test body: the test asserts nothing and passes vacuously.',
        });
        matched = true;
      }

      if (!matched && matchesCode(EMPTY_TEST_RE, content)) {
        findings.push({
          rule: RULE,
          severity: 'warning',
          file: f.file,
          line: a.line,
          message: 'Empty test body: the test asserts nothing and passes vacuously.',
        });
      }
    }
  }
  return findings;
}

module.exports = { rule: RULE, detect };
