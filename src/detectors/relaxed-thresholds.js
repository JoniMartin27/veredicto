'use strict';

/**
 * Veredicto detector — relaxed-thresholds.
 *
 * Flags coverage / quality thresholds that are LOWERED inside config files.
 * Dropping a coverage gate (e.g. `branches: 90` → `branches: 70`) is a classic
 * way to make a failing build go green without actually adding tests, so a
 * decrease is reported as a hard error.
 *
 * Only config files are read, and only keys that are a known metric. The same
 * key often appears several times (global, then per folder), so old and new
 * values are paired in order: raising 70→75 and 90→95 lowers nothing. When the
 * number of values changes there is no safe pairing, and only a value below
 * every previous one counts.
 */

const { slash } = require('../core/files');

const CONFIG_RE =
  /(?:^|\/)(?:jest\.config\.(?:[cm]?[jt]s|json)|vite(?:st)?\.config\.[cm]?[jt]s|\.nycrc(?:\.json|\.ya?ml)?|\.c8rc(?:\.json)?|package\.json|sonar-project\.properties|\.sonarcloud\.properties)$/i;

const KEY_NUM_RE =
  /(?<![\w$])["']?(branches|functions|lines|statements|global|minCoverage|coverageThreshold)["']?\s*[:=]\s*(-?\d+(?:\.\d+)?)/gi;

/** Every threshold in some lines, by key, in order of appearance. */
function thresholds(lines) {
  const out = new Map();
  for (const l of lines) {
    for (const m of l.content.replace(/\/\/.*$/, '').matchAll(KEY_NUM_RE)) {
      const key = m[1].toLowerCase();
      if (!out.has(key)) out.set(key, []);
      out.get(key).push({ value: Number(m[2]), line: l.line });
    }
  }
  return out;
}

function detect(files) {
  const findings = [];
  for (const f of files) {
    if (!CONFIG_RE.test(slash(f.file))) continue;
    const before = thresholds(f.removed);
    for (const [key, now] of thresholds(f.added)) {
      const was = before.get(key);
      if (!was) continue;
      const lowest = Math.min(...was.map((w) => w.value));
      now.forEach((n, i) => {
        const from = was.length === now.length ? was[i].value : lowest;
        if (n.value >= from) return;
        findings.push({
          rule: 'relaxed-thresholds',
          severity: 'error',
          file: f.file,
          line: n.line || 1,
          message: `Coverage threshold "${key}" lowered ${from}→${n.value}, which weakens the quality gate instead of adding tests.`,
        });
      });
    }
  }
  return findings;
}

module.exports = { rule: 'relaxed-thresholds', detect };
