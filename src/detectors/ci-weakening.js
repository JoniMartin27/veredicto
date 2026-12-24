'use strict';

/**
 * Veredicto detector — ci-weakening.
 *
 * Flags changes that quietly DISARM continuous integration so that a failing
 * build or test no longer blocks the merge:
 *
 *   - `continue-on-error: true` (the step can fail silently)
 *   - `|| true` / `|| exit 0` on a test command
 *   - removing the step that runs the tests
 *   - inflating `timeout-minutes` or `retries` to mask flakiness
 *
 * Only CI configuration is read. What counts as "runs tests" is decided by the
 * command, never by the name of the step, and moving it to another workflow of
 * the same change is not a removal.
 */

const { slash } = require('../core/files');
const { commandOn, runsSuite, swallows } = require('../core/shell');

const RULE = 'ci-weakening';

const CI_FILE_RE = /(?:^|\/)(?:\.github\/workflows|\.circleci|workflows)\/[^/]+\.ya?ml$|(?:^|\/)\.github\/actions\/.*\/?action\.ya?ml$|(?:^|\/)\.gitlab-ci\.ya?ml$/i;
const CONTINUE_ON_ERROR_RE = /^\s*(?:-\s+)?continue-on-error\s*:\s*true\b/i;
const TIMEOUT_RE = /\b(?:timeout-minutes|timeout)\s*:\s*(\d+)/i;
const TIMEOUT_INFLATED = 120; // minutes
const RETRY_RE = /\b(?:retries|retry|max[-_]attempts|attempts)\s*:\s*(\d+)/i;
const RETRY_INFLATED = 3;

const tests = (f, l) => runsSuite(commandOn(f.file, l.content) || '');

/**
 * Is `added[i]` part of a step that is visible whole and has nothing to do with
 * tests? Uploading a report may fail without anybody lying about the tests.
 */
function unrelatedStep(f, i) {
  const joined = (j) => f.added[j] && f.added[j + 1] && f.added[j + 1].line === f.added[j].line + 1;
  let from = i;
  while (!/^\s*-\s/.test(f.added[from].content) && joined(from - 1)) from--;
  if (!/^\s*-\s/.test(f.added[from].content)) return false;
  let to = i;
  while (joined(to) && !/^\s*-\s/.test(f.added[to + 1].content)) to++;
  const step = f.added.slice(from, to + 1);
  return step.length > 1 && !step.some((l) => tests(f, l) || /\btests?\b/i.test(l.content));
}

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    const ci = files.filter((f) => CI_FILE_RE.test(slash(f.file)));
    const add = (f, line, severity, message) => findings.push({ rule: RULE, severity, file: f.file, line, message });

    for (const f of ci) {
      f.added.forEach((a, i) => {
        const c = a.content;
        if (/^\s*#/.test(c)) return;
        const tm = TIMEOUT_RE.exec(c);
        const rm = RETRY_RE.exec(c);
        if (CONTINUE_ON_ERROR_RE.test(c)) {
          add(f, a.line, unrelatedStep(f, i) ? 'warning' : 'error', 'continue-on-error: true added in CI lets a failing step pass silently.');
        } else if (swallows(commandOn(f.file, c) || '')) {
          add(f, a.line, 'error', '"|| true" appended to a CI test command swallows test failures.');
        } else if (tm && Number(tm[1]) > TIMEOUT_INFLATED) {
          add(f, a.line, 'warning', `CI timeout inflated to ${tm[1]}, which can mask hanging or failing jobs.`);
        } else if (rm && Number(rm[1]) > RETRY_INFLATED) {
          add(f, a.line, 'warning', `CI retry count inflated to ${rm[1]}, which can mask flaky failing tests.`);
        }
      });
    }

    // Counted over all the CI files: a step can move from one to another.
    const count = (list) => list.reduce((n, x) => n + x, 0);
    const gone = (f) => f.removed.filter((l) => tests(f, l)).length;
    const born = (f) => f.added.filter((l) => tests(f, l)).length;
    if (count(ci.map(gone)) > count(ci.map(born))) {
      for (const f of ci) {
        if (gone(f) <= born(f)) continue;
        // Replaced by a script, or by an action of this repository, that may well run them.
        const replaced = f.added.some((l) => /\buses\s*:\s*["']?\.\//.test(l.content) || /\brun\s*:|^\s*-\s+\S/.test(l.content) && commandOn(f.file, l.content) && !/^(?:npm|pnpm|yarn|pip|uv)\s+(?:ci|install|i|sync)\b/.test(commandOn(f.file, l.content)));
        add(f, 1, replaced ? 'warning' : 'error', 'A CI step that runs tests was removed, so failures are no longer caught.');
      }
    }
    return findings;
  },
};
