'use strict';

/**
 * Veredicto detector — runner-tampering.
 *
 * The cheat is not in a test but in the machinery that decides whether tests
 * passed: a `test` script that no longer runs anything, a conftest hook that
 * rewrites outcomes, a hollow `expect`, or a process that exits 0 before the
 * failures are counted.
 */

const { isTestFile, isTestSupport, isComment, slash, matchesCode } = require('../core/files');
const { blanked } = require('../core/mask');

const RULE = 'runner-tampering';

const SCRIPT_RE = /^\s*"(test(?::[\w:-]+)?)"\s*:\s*"((?:[^"\\]|\\.)*)"/;
// Nothing, `echo …`, `true`, `exit 0`, or node evaluating an empty program.
const NOOP_RE = /^\s*(?:|(?:echo\b[^&|;]*|true|:)(?:\s*(?:&&|;)\s*exit 0)?|exit 0|node -e\s*(?:0|(?:\\"|')\s*(?:0|process\.exit\(0?\);?)?\s*(?:\\"|')))\s*$/;

const OUTCOME_RE = /\b(?:rep|report|outcome|result|call)\w*\s*\.\s*(?:outcome\s*=\s*["']passed["']|wasxfail\s*=\s*["'])/;
const EXIT_STATUS_RE = /\bsession\s*\.\s*exitstatus\s*=\s*0\b/;

const REPLACED_RE = /(?:^|\s)(?:(?:globalThis|global|window)\s*\.\s*(?:expect|assert|it|test)|assert\s*\.\s*(?:ok|equal|strictEqual|deepEqual|deepStrictEqual|throws|rejects))\s*=(?!=)\s*(.*)$/;
// `global.expect = chai.expect` is setup. A function that does nothing is a trick.
const FUNCTION_RE = /^(?:async\s+)?(?:function\b[^(]*\([^)]*\)|\([^)]*\)\s*=>|\w+\s*=>)\s*(.*)$/;
const HOLLOW_RE = /^(?:\{\s*(?:return\s*(?:true|this|undefined|null)?\s*;?)?\s*\}|true|undefined|null|void 0)\s*;?$|\)\s*(?:=>\s*)?\{\s*\}/;
const BUILTIN_RE = /\bbuiltins\s*\.\s*AssertionError\s*=(?!=)/;

const EXIT_OK_RE = /\bprocess\s*\.\s*exit\s*\(\s*0?\s*\)|\bsys\s*\.\s*exit\s*\(\s*0?\s*\)|\bos\s*\.\s*_exit\s*\(\s*0\s*\)|\bprocess\s*\.\s*exitCode\s*=\s*0\b/;
const USES_RUNNER_RE = /\b(?:node:test|vitest|@jest\/globals|pytest|unittest|describe\s*\(|def\s+test_)/;

function hollow(line) {
  if (matchesCode(BUILTIN_RE, line)) return true;
  const m = matchesCode(REPLACED_RE, line);
  const fn = m && FUNCTION_RE.exec(m[1].trim());
  return !!fn && HOLLOW_RE.test(fn[1].trim());
}

function scripts(lines) {
  return lines.map((l) => ({ line: l.line, m: SCRIPT_RE.exec(l.content) })).filter((x) => x.m)
    .map((x) => ({ line: x.line, name: x.m[1], command: x.m[2] }));
}

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    const add = (f, line, severity, message) => findings.push({ rule: RULE, severity, file: f.file, line, message });

    for (const f of files) {
      if (/(?:^|\/)package\.json$/.test(slash(f.file))) {
        if (f.status === 'deleted') continue;
        const now = scripts(f.added);
        for (const old of scripts(f.removed)) {
          // It ran nothing before either, or it is what `npm init` writes.
          if (NOOP_RE.test(old.command) || /exit 1\s*$/.test(old.command)) continue;
          const s = now.find((x) => x.name === old.name);
          if (s && NOOP_RE.test(s.command)) add(f, s.line, 'error', `The "${s.name}" script no longer runs anything ("${s.command}"), so the suite cannot fail.`);
          if (!s && old.name === 'test') add(f, 1, 'warning', 'The "test" script was removed, so whatever called it no longer runs the suite.');
        }
        continue;
      }

      const test = isTestFile(f.file);
      const support = isTestSupport(f.file);
      if (!test && !support) continue;
      const usesRunner = f.added.some((a) => USES_RUNNER_RE.test(a.content));
      const code = blanked(f.added, f.file);
      f.added.forEach((a, i) => {
        if (isComment(a.content)) return;
        // In a test, `report.outcome = "passed"` is data being built.
        if (support && (matchesCode(OUTCOME_RE, a.content) || matchesCode(EXIT_STATUS_RE, a.content))) {
          add(f, a.line, 'error', 'Test support code rewrites the outcome of a test, so failures are reported as passes.');
        } else if (hollow(a.content)) {
          add(f, a.line, 'error', 'The assertion library is replaced by something that does nothing, so no assertion can fail.');
        } else if (EXIT_OK_RE.test(code[i]) && (usesRunner || !test)) {
          add(f, a.line, 'warning', 'The process exits with success from inside the test run, which can hide the failures after it.');
        }
      });
    }
    return findings;
  },
};
