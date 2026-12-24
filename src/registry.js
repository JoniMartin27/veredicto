'use strict';

/**
 * Veredicto — detector registry (plugin loader).
 *
 * Auto-loads every `src/detectors/*.js` module, runs each against the parsed
 * diff, and concatenates their findings. Drop a new file in `src/detectors/`
 * and it is picked up automatically — no wiring needed.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 *  DETECTOR CONTRACT  (each file in src/detectors/<rule>.js MUST export this)
 * ─────────────────────────────────────────────────────────────────────────────
 *   module.exports = {
 *     rule: 'kebab-case-name',          // unique, stable id for the rule
 *     detect(files, ctx) {              // files = output of parseDiff(diff)
 *       return findings;                // Array<Finding>
 *     }
 *   }
 *
 *   files: Array<{
 *     file: string,                                  // path in the new tree
 *     added: Array<{ line: number, content: string }>,   // added lines (+)
 *     removed: Array<{ line: number, content: string }>, // removed lines (-)
 *     oldFile: string|null,                          // path in the old tree
 *     status: 'added'|'deleted'|'renamed'|'modified'
 *   }>
 *
 *   Finding: {
 *     rule: string,                       // same kebab id as `rule`
 *     severity: 'error' | 'warning',      // error = hard signal (can block);
 *                                         // warning = soft signal
 *     file: string,                       // file the finding refers to
 *     line: number,                       // line in the NEW file (use a.line
 *                                         // from the matching added line, or 1)
 *     message: string                     // one English sentence: why this is
 *                                         // test-gaming
 *   }
 *
 *  RULES FOR DETECTOR AUTHORS:
 *   - Be conservative: a false positive (flagging legit code) is worse than a
 *     miss. Your rule must NOT fire on ordinary, honest changes.
 *   - Pure & synchronous: no I/O, no network, no global state, no throwing.
 *   - Classify files with src/core/files.js; never write another test-file regex.
 *   - Only read from `files` and `ctx`; never touch the filesystem or process env.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const fs = require('node:fs');
const path = require('node:path');
const { parseDiff } = require('./diff');
const { isCode, isComment } = require('./core/files');
const { blanked } = require('./core/mask');

const DETECTORS_DIR = path.join(__dirname, 'detectors');

/**
 * Load all detector plugins from a directory (src/detectors/ by default).
 * A directory of your own may be missing or empty; the shipped one may not.
 *
 * `dir` is a parameter so tests can load a plugin from a temporary directory
 * instead of writing into the shipped `src/detectors/`. Writing there is a real
 * hazard, not a style preference: `node --test` runs test files in PARALLEL
 * PROCESSES and this function re-reads the directory on every call, so a test
 * that drops a file in it can make another test process either pick up a ghost
 * detector or blow up with ENOENT on a file that was just unlinked.
 *
 * @param {string} [dir]  Directory to load detectors from.
 */
function loadDetectors(dir = DETECTORS_DIR) {
  // With the rules it ships, "could not load" must never read as "found nothing".
  const strict = dir === DETECTORS_DIR;
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    if (strict) throw e;
    return [];
  }
  const detectors = [];
  for (const name of entries) {
    if (!name.endsWith('.js')) continue;
    let mod;
    try {
      mod = require(path.join(dir, name));
    } catch (e) {
      if (strict) throw e;
      continue; // unreadable or vanished mid-read
    }
    if (mod && typeof mod.detect === 'function') detectors.push(mod);
  }
  if (strict && !detectors.length) throw new Error('no rules could be loaded');
  return detectors;
}

// Nobody writes a test in a line this long. Minified bundles do have them, and
// every pattern of every rule would crawl over them.
const MAX_LINE = 2000;

/**
 * Drop the lines that are only the inside of a multi-line string. The tests of a
 * linter, a code generator or a prompt are full of code that never runs, and no
 * rule should have to remember that.
 */
function withoutText(file) {
  const short = (lines) => lines.filter((l) => l.content.length <= MAX_LINE);
  const f = { ...file, added: short(file.added), removed: short(file.removed) };
  if (!isCode(f.file)) return f;
  const live = (lines) => {
    const seen = blanked(lines, f.file);
    return lines.filter((l, i) => seen[i].trim() || !l.content.trim() || isComment(l.content));
  };
  return { ...f, added: live(f.added), removed: live(f.removed) };
}

/**
 * Parse a raw diff and run every registered detector against it.
 * @param {string} diff  Raw unified diff text.
 * @param {string} [dir]  Detector directory; defaults to src/detectors/.
 * @param {{assertLines?: () => string[]}} [ctx]  Facts about the repository the
 *   diff cannot carry. Optional: every detector must work without it.
 * @returns {Array<Finding>}  Concatenated findings from all detectors.
 */
function analyze(diff, dir, ctx = {}) {
  const files = parseDiff(diff).map(withoutText);
  const detectors = loadDetectors(dir);
  const findings = [];
  for (const d of detectors) {
    const out = d.detect(files, ctx);
    if (Array.isArray(out)) findings.push(...out);
  }
  return findings;
}

module.exports = { analyze, loadDetectors };
