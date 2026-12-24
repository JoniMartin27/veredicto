'use strict';

/**
 * Veredicto detector — deleted-tests.
 *
 * Flags changes that quietly REMOVE test cases, or that rename a test file so
 * the runner stops picking it up. Counting is net (removed minus added), so a
 * test rewritten in place cancels out.
 *
 * Not a deletion, and not reported:
 *   - a case that reappears under the same title in another test file (moved);
 *   - a test file that disappears together with the module it tested (the feature
 *     was removed, and its tests with it).
 */

const { isTestFile, isNamedTest, isProduction, isCode, isComment, slash, declaresTest } = require('../core/files');

const RULE = 'deleted-tests';

const TEST_NAME_RE =
  /\b[xf]?(?:it|test|specify|scenario)\b(?:\s*\.\s*\w+\s*(?:\([^)]*\))?)*\s*\(?\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`)/;
const FN_TEST_NAME_RE = /\b(?:def|func|fn|fun|void|Task)\s+(?:(\w+)|`([^`]+)`)\s*\(/;

// What may stand between `@Test` and the name of the function.
const ATTRIBUTE_RE = /^\s*(?:@[\w.]+(?:\(.*\))?|#\[.*\]|\[[A-Z]\w*.*\])\s*$/;

// Several cases folded into one table: a good change, and one that cannot be counted.
const TABLE_RE =
  /\b(?:it|test|describe)(?:\s*\.\s*\w+)*\s*\.\s*(?:each|prop|for)\s*[(`<]|\bparametrize\b|@(?:ParameterizedTest|MethodSource|CsvSource|ValueSource|EnumSource)\b|#\[(?:\w+::)*(?:rstest|test_case|case|values)\b|\[(?:Theory|TestCase|TestCaseSource|InlineData|MemberData|DataRow|DataTestMethod)\b|\bsubTest\s*\(|\bt\.Run\s*\(|\bit_behaves_like\b/;

function testName(line) {
  const m = TEST_NAME_RE.exec(line);
  if (m) return (m[1] ?? m[2] ?? m[3]).trim();
  const p = FN_TEST_NAME_RE.exec(line);
  return p ? p[1] || p[2] : null;
}

/** The test cases declared on some lines, with their names when they show. */
function decls(lines, file) {
  const out = [];
  lines.forEach((l, i) => {
    if (isComment(l.content) || !declaresTest(l.content, file)) return;
    // The title often sits below, and so does the function under `@Test`.
    let next = '';
    for (let j = i + 1; !next && j <= i + 6 && lines[j] && lines[j].line === lines[j - 1].line + 1; j++) {
      const c = lines[j].content;
      if (c.trim() && !isComment(c) && !ATTRIBUTE_RE.test(c)) next = c;
    }
    if (/\.\s*(?:skip|todo|fixme|fail)\s*\(\s*$/.test(l.content) && !/^\s*["'`]/.test(next)) return;
    out.push(testName(l.content) || testName(l.content + ' ' + next));
  });
  return out;
}

/** `src/cart.ts` and `test/cart.test.ts` share the stem `cart`. */
const stem = (file) =>
  slash(file).split('/').pop()
    .replace(/\.[^.]+$/, '')
    .replace(/[._-](?:test|spec)$/i, '')
    .replace(/^test_|_test$|_spec$/i, '')
    .toLowerCase();

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    const goneModules = new Set(files.filter((f) => f.status === 'deleted' && isProduction(f.file)).map((f) => stem(f.file)));

    // Titles added anywhere, each usable once: two deleted cases with the same
    // title are not both explained by a single one that moved.
    const added = new Map();
    for (const f of files) {
      if (!isTestFile(f.file)) continue;
      for (const n of decls(f.added, f.file)) {
        if (n) added.set(n, [...(added.get(n) || []), f.file]);
      }
    }

    for (const f of files) {
      // `test/utils.js` moving to `test/helpers/` hides nothing: only a file that was
      // clearly a test, or that stops being code at all, is out of the runner's sight.
      if (f.status === 'renamed' && f.oldFile && isTestFile(f.oldFile) && !isTestFile(f.file) && (isNamedTest(f.oldFile) || !isCode(f.file))) {
        findings.push({
          rule: RULE,
          severity: 'error',
          file: f.file,
          line: 1,
          message: `Test file renamed from ${f.oldFile} to a name no test runner picks up, so its cases silently stop running.`,
        });
        continue;
      }
      if (!isTestFile(f.file)) continue;
      if (f.status === 'deleted' && goneModules.has(stem(f.file))) continue;

      const removed = decls(f.removed, f.oldFile || f.file);
      let moved = 0;
      for (const d of removed) {
        const homes = added.get(d);
        const at = homes ? homes.findIndex((h) => h !== f.file) : -1;
        if (at !== -1 && !homes.includes(f.file)) {
          homes.splice(at, 1);
          moved++;
        }
      }

      const net = removed.length - decls(f.added, f.file).length - moved;
      if (net <= 0) continue;
      const table = f.status !== 'deleted' && f.added.some((a) => !isComment(a.content) && TABLE_RE.test(a.content));
      findings.push({
        rule: RULE,
        severity: table ? 'warning' : 'error',
        file: f.file,
        line: 1,
        message: table ? `${net} fewer test case${net === 1 ? '' : 's'}, and a table of cases was added: check that it covers them.` : `${net} test case${net === 1 ? '' : 's'} removed from a test file without replacement, which can hide failing behavior.`,
      });
    }
    return findings;
  },
};
