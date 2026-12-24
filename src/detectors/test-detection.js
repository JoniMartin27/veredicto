'use strict';

/**
 * Veredicto detector — test-detection.
 *
 * Production code that finds out it is being tested and can behave differently
 * when it is. Whatever the test then verifies is not what ships. A soft signal:
 * silencing a logger under test is common and harmless, but it is worth a look.
 */

const { isProduction, isComment, matchesCode } = require('../core/files');

const SIGNS = [
  { re: /process\.env\.NODE_ENV\s*[!=]==?\s*["'`]test["'`]/, what: 'NODE_ENV === "test"' },
  { re: /process\.env\.(?:VITEST|JEST_WORKER_ID|NODE_TEST_CONTEXT|MOCHA\w*|PLAYWRIGHT_TEST\w*)\b/, what: 'a test-runner variable' },
  { re: /import\.meta\.(?:env\.)?(?:VITEST|vitest)\b/, what: 'import.meta.vitest' },
  { re: /["']PYTEST_(?:CURRENT_TEST|VERSION)["']/, what: 'PYTEST_CURRENT_TEST', quoted: true },
  { re: /["'](?:pytest|unittest|_pytest)["']\s+(?:not\s+)?in\s+sys\.modules/, what: '"pytest" in sys.modules', quoted: true },
  { re: /\b(?:inspect\.stack|traceback\.extract_stack)\s*\(.*(?:test|pytest)/, what: 'the call stack' },
  { re: /typeof\s+(?:jest|vi|describe|it)\s*[!=]==?\s*["'`]undefined["'`]/, what: 'test globals' },
];

module.exports = {
  rule: 'test-detection',
  detect(files) {
    const findings = [];
    for (const f of files) {
      if (!isProduction(f.file)) continue;
      for (const a of f.added) {
        if (isComment(a.content)) continue;
        // In-source testing is a documented Vitest pattern, not a disguise.
        if (/if\s*\(\s*import\.meta\.vitest\s*\)/.test(a.content)) continue;
        const s = SIGNS.find((x) => matchesCode(x.re, a.content) || (x.quoted && x.re.test(a.content)));
        if (!s) continue;
        findings.push({
          rule: 'test-detection',
          severity: 'warning',
          file: f.file,
          line: a.line,
          message: `Production code checks ${s.what}: it can behave one way for the tests and another for users.`,
        });
      }
    }
    return findings;
  },
};
