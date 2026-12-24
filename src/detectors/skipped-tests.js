'use strict';

/**
 * Veredicto detector — skipped-tests.
 *
 * Flags ADDED lines that silence or narrow a test suite instead of fixing it:
 * `.skip` / `.todo` / `.only`, `xit`, `{ skip: true }`, `t.skip()`, and the
 * pytest / unittest / Go equivalents. A soft signal: skipping is sometimes the
 * right call, but it should be a visible one.
 *
 * Only code is read, so documentation that mentions `it.skip(` stays quiet. A
 * skip that depends on the platform or on a missing tool is an honest guard and
 * is not reported.
 */

const { isCode, isTestFile, isComment, matchesCode } = require('../core/files');

const SUITE = '(?:it|test|describe|context|suite|specify)';

const SIGNATURES = [
  { re: new RegExp(`(?<![.\\w$])${SUITE}\\s*\\.\\s*only\\s*\\(`), mech: '.only' },
  { re: new RegExp(`(?<![.\\w$])${SUITE}\\s*\\.\\s*skip(?:\\s*\\.\\s*each)?\\s*[(\`]`), mech: '.skip' },
  { re: new RegExp(`(?<![.\\w$])${SUITE}\\s*\\.\\s*todo\\s*\\(`), mech: '.todo' },
  { re: /(?<![.\w$])(?:xit|xdescribe|xtest|xspecify)\s*\(/, mech: 'x-prefixed disabled spec' },
  { re: new RegExp(`(?<![.\\w$])${SUITE}\\s*\\(.*\\{[^}]*\\b(?:skip|todo)\\s*:\\s*(?:true|["'\`])`), mech: '{ skip } option', testOnly: true },
  { re: /^\s*(?:t|ctx|this)\s*\.\s*(?:skip|todo)\s*\(/, mech: 't.skip()', testOnly: true },
  { re: /^\s*t\.Skip(?:f|Now)?\s*\(/, mech: 't.Skip()', testOnly: true, guarded: true },
  { re: /^\s*@(?:Disabled|Ignore)\b/, mech: '@Disabled', testOnly: true },
  { re: /#\[ignore\b/, mech: '#[ignore]', testOnly: true },
  { re: /^\s*(?:xit|xdescribe|xcontext|xspecify)\s+["'].*\bdo\b/, mech: 'x-prefixed disabled spec', testOnly: true },
  { re: /@\s*pytest\s*\.\s*mark\s*\.\s*(?:skip|xfail)\b/, mech: 'pytest skip/xfail mark' },
  { re: /@\s*pytest\s*\.\s*mark\s*\.\s*skipif\b/, mech: 'pytest skip/xfail mark' },
  { re: /^\s*pytest\s*\.\s*(?:skip|xfail)\s*\(/, mech: 'pytest.skip()' },
  { re: /^\s*pytestmark\s*=.*\b(?:skip|xfail)\b/, mech: 'module-wide pytestmark' },
  { re: /@\s*unittest\s*\.\s*(?:skip|skipIf|skipUnless|expectedFailure)\b/, mech: 'unittest skip mark' },
  { re: /@\s*(?:skip|skipIf|skipUnless|skipUnlessDBFeature|expectedFailure)\b/, mech: 'unittest skip mark' },
];

// `skipif(sys.platform == "win32")`, `skipif(shutil.which("ffmpeg") is None)`
const ENVIRONMENT_RE =
  /\b(?:sys\.platform|os\.name|platform\.|process\.platform|shutil\.which|importlib|find_spec|sys\.version_info|os\.geteuid)\b/;

// Playwright's `test.skip(browserName === 'firefox', …)` is a condition as well.
const CONDITION_RE = /\.\s*skip\s*\(\s*(?:\(|!|[\w.]+\s*(?:[=!]==?|&&|\|\||\?))/;

module.exports = {
  rule: 'skipped-tests',
  detect(files) {
    const findings = [];
    for (const f of files || []) {
      if (!f || !Array.isArray(f.added) || !isCode(f.file)) continue;
      const inTest = isTestFile(f.file);
      for (const [i, a] of f.added.entries()) {
        const content = a && typeof a.content === 'string' ? a.content : '';
        if (!content || isComment(content) || ENVIRONMENT_RE.test(content) || CONDITION_RE.test(content)) continue;
        const sig = SIGNATURES.find((s) => (inTest || !s.testOnly) && matchesCode(s.re, content));
        if (!sig) continue;
        // Go writes its conditional skips as `if testing.Short() {` / `t.Skip(…)`.
        if (sig.guarded && /^\s*(?:\}\s*else\s+)?if\b/.test(f.added[i - 1]?.content || '')) continue;
        findings.push({
          rule: 'skipped-tests',
          severity: 'warning',
          file: f.file,
          line: a.line || 1,
          message: `Test silenced via ${sig.mech}, which hides failures instead of fixing them.`,
        });
      }
    }
    return findings;
  },
};
