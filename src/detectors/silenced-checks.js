'use strict';

/**
 * Veredicto detector — silenced-checks.
 *
 * The type checker and the linter are tests too, and they are silenced the same
 * way: file-wide, or without saying why. A suppression that names its rule or
 * explains itself is ordinary engineering and is not reported.
 */

const { isCode, isGenerated, isTestSupport, isPython } = require('../core/files');

const RULE = 'silenced-checks';

const JS = [
  { re: /(?:\/\/|\/\*)\s*@ts-nocheck\b/, what: '@ts-nocheck turns the type checker off for the whole file' },
  { re: /(?:\/\/|\/\*)\s*@ts-ignore\s*(?:\*\/)?\s*$/, what: '@ts-ignore without a reason hides whatever error is on the next line, now and later' },
  { re: /\/\*\s*eslint-disable\s*\*\//, what: 'eslint-disable with no rule turns the linter off for the rest of the file' },
  { re: /\/\/\s*eslint-disable(?:-next)?-line\s*$/, what: 'eslint-disable without a rule name hides every problem on the line' },
  { re: /\bas\s+any\s+as\b|\bas\s+unknown\s+as\s+any\b/, what: 'a double cast through any discards the type instead of fixing it' },
];
const PY = [
  { re: /^\s*#\s*type:\s*ignore\s*$/, what: 'a file-level "type: ignore" turns the type checker off' },
  { re: /^\s*#\s*(?:flake8|ruff):\s*noqa\s*$/, what: 'a file-level noqa turns the linter off' },
];

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    for (const f of files) {
      if (!isCode(f.file) || isGenerated(f.file) || isTestSupport(f.file) || /\.d\.ts$/.test(f.file)) continue;
      const list = isPython(f.file) ? PY : JS;
      for (const a of f.added) {
        const s = list.find((x) => x.re.test(a.content));
        if (!s) continue;
        findings.push({ rule: RULE, severity: 'warning', file: f.file, line: a.line, message: `Check silenced: ${s.what}.` });
      }
    }
    return findings;
  },
};
