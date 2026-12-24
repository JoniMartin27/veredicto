'use strict';

/**
 * Veredicto — GitHub Action entrypoint.
 *
 * Reads the pull-request diff, runs the static test-gaming detectors (loaded as
 * plugins from src/detectors/), applies inline suppressions, emits GitHub
 * annotations + a job summary, exposes outputs, and (in block mode) fails.
 * Zero dependencies: only Node built-ins + git already on the runner.
 */

const fs = require('node:fs');
const { analyze } = require('./registry');
const { split } = require('./core/exemptions');
const { git, line, diff: gitDiff, mergeBase, assertLines } = require('./core/git');
const { checkEntitlement, entitlementMessage, keyWithheld, withheldMessage, STORE_URL } = require('./entitlement');

function input(name, def) {
  const v = process.env['INPUT_' + name.toUpperCase().replace(/-/g, '_')];
  return v === undefined || v === '' ? def : v;
}

/** The webhook payload of this run, or null. */
function event() {
  try {
    return JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  } catch {
    return null;
  }
}

/** The pull request's two ends, or null outside a pull-request event. */
function pullRequest() {
  try {
    const { base, head } = event().pull_request;
    return base.sha && head.sha ? { base: base.sha, head: head.sha } : null;
  } catch {
    return null;
  }
}

/** @returns {{diff: string, messages: string}} */
function getChange() {
  // Optional GitLab CI source (best-effort; never fatal).
  if (process.env.GITLAB_CI) {
    try {
      const gitlab = require('./ci/gitlab');
      const d = gitlab.getDiff();
      const base = gitlab.resolveBaseRef(process.env);
      if (d && d.trim()) return { diff: d, messages: line(['log', '--format=%B', `${base || 'HEAD~1'}..HEAD`]) };
    } catch {
      /* no usable merge-request context — fall through to git */
    }
  }

  const pr = pullRequest();
  if (pr) {
    // Fetch only what is missing: `--depth=1` on a full clone would make it shallow.
    const missing = [pr.base, pr.head].filter((sha) => !git(['cat-file', '-e', sha + '^{commit}']).ok);
    if (missing.length) git(['fetch', '--no-tags', '--depth=1', 'origin', ...missing], { timeout: 120000 });

    // Compare against the point where the branch was born, not against the tip of
    // the base branch: with `base..head`, every test merged to main since then
    // reads as "deleted" by a pull request that never touched it.
    const from = mergeBase(pr.base, pr.head);
    if (!from) {
      console.log('::warning::Veredicto: the common ancestor is not in this checkout, so changes merged to the base branch may show up as part of this one. Set fetch-depth: 0 in actions/checkout.');
    }
    const range = [from || pr.base, pr.head];
    const d = gitDiff(range);
    if (d.trim()) return { diff: d, messages: from ? line(['log', '--format=%B', range.join('..')]) : '' };
  }
  // Fallback: last commit. A push checked out with the default depth has only one.
  if (!git(['rev-parse', '--verify', '-q', 'HEAD~1']).ok) {
    console.log('::warning::Veredicto: there is no previous commit in this checkout, so there is nothing to compare. Set fetch-depth: 0 in actions/checkout, or run it on pull requests.');
    return { diff: '', messages: '' };
  }
  return { diff: gitDiff(['HEAD~1', 'HEAD']), messages: line(['log', '-1', '--format=%B']) };
}

/** Findings that stand once inline directives are applied. */
const applySuppressions = (findings, diff) => split(findings, diff).kept;

const oneLine = (s) => String(s).replace(/\r?\n/g, ' ');

function annotate(f) {
  const kind = f.severity === 'error' ? 'error' : 'warning';
  console.log(`::${kind} file=${f.file},line=${f.line},title=Veredicto: ${f.rule}::${oneLine(f.message)}`);
}

function writeSummary(lines) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (!path) return;
  try {
    fs.appendFileSync(path, lines.join('\n') + '\n');
  } catch {
    /* ignore */
  }
}

/** For the steps that come later in the job. */
function setOutputs(values) {
  const path = process.env.GITHUB_OUTPUT;
  if (!path) return;
  try {
    fs.appendFileSync(path, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''));
  } catch {
    /* ignore */
  }
}

function summary(findings, exempted = []) {
  const lines = ['# ⚖️ Veredicto', ''];
  if (!findings.length) {
    lines.push('✅ **No test-gaming signals detected** in this diff.');
  } else {
    lines.push(`Found **${findings.length}** signal(s) of test-gaming:`, '', '| Rule | File | Line | Detail |', '| --- | --- | --- | --- |');
    for (const f of findings) {
      lines.push(`| \`${f.rule}\` | \`${f.file}\` | ${f.line} | ${f.message.replace(/\|/g, '\\|')} |`);
    }
    lines.push('', '_Deterministic, offline test-integrity checks. Nothing about this diff left the runner. → https://fervon.dev/veredicto/_');
  }
  if (exempted.length) {
    lines.push('', `**${exempted.length} exempted:**`, '');
    for (const e of exempted) lines.push(`- \`${e.rule}\` in \`${e.file}\` — ${oneLine(e.reason || '_no reason given_')}`);
  }
  writeSummary(lines);
}

async function main() {
  const mode = input('mode', 'warn').trim().toLowerCase();

  // The licence gate runs FIRST — before reading the diff, before analysing, and
  // before any output that could be mistaken for a clean result. An unlicensed
  // run must never look like "Veredicto ran and found nothing"; it fails the step
  // and says why. Verification is entirely offline (see src/entitlement.js).
  const ent = checkEntitlement();
  if (!ent.ok) {
    // GitHub keeps the key from forks and Dependabot, and whoever sent the pull
    // request cannot fix that. In warn mode it is said and the step passes. In
    // block mode it still fails: a required gate must not go green unchecked.
    const who = keyWithheld(process.env, event());
    if (who) {
      const msg = withheldMessage(who);
      // Not left unset: in a workflow expression, an unset output equals '0'.
      setOutputs({ findings: 'unknown', errors: 'unknown', checked: false });
      writeSummary(['# ⚖️ Veredicto', '', `⚠️ **Not checked:** ${msg}`]);
      if (mode !== 'block') {
        console.log(`::warning title=Veredicto did not run::Veredicto: ${msg}`);
        return;
      }
      console.log(`::error title=Veredicto did not run::Veredicto: ${msg} In block mode, a pull request that was not checked does not pass.`);
      process.exitCode = 1;
      return;
    }
    console.log(`::error::${entitlementMessage(ent.reason)}`);
    process.exitCode = 1;
    return;
  }
  if (ent.exp) {
    const dias = Math.ceil((Date.parse(ent.exp) - Date.now()) / 86400000);
    if (dias <= 14) {
      console.log(`::warning::Veredicto licence for ${ent.repo} expires in ${dias} day(s), on ${ent.exp.slice(0, 10)}. Renew at ${STORE_URL}`);
    }
  }

  const { diff, messages } = getChange();
  if (!diff.trim()) {
    console.log('Veredicto: empty diff, nothing to analyze.');
    return;
  }
  const { kept: findings, exempted } = split(analyze(diff, undefined, { assertLines: () => assertLines() }), diff, messages);

  for (const f of findings) annotate(f);
  // An exemption is a claim by whoever wrote the change. It is accepted, and shown.
  for (const e of exempted) {
    console.log(`::notice file=${e.file},line=${e.line},title=Veredicto: ${e.rule} exempted::${oneLine(e.reason || 'no reason given')}`);
  }
  summary(findings, exempted);

  // Best-effort PR comment (only if the optional reporter is present).
  //
  // The `await` is load-bearing: posting the comment is an HTTP round-trip, and
  // in block mode this function ends by failing the run. Without awaiting, the
  // process would tear down with the request still in flight and the comment
  // would never appear — precisely in the mode where the reader most needs to
  // know WHY the check went red.
  try {
    const reporter = require('./report/pr-comment');
    if (reporter && typeof reporter.post === 'function') await reporter.post(findings, exempted);
  } catch {
    /* no reporter module, or it failed — never fatal */
  }

  const errors = findings.filter((f) => f.severity === 'error').length;
  console.log(`Veredicto: ${findings.length} signal(s) (${errors} hard, ${findings.length - errors} soft).`);

  setOutputs({ findings: findings.length, errors, checked: true });

  if (mode === 'block' && errors > 0) {
    console.log(`::error::Veredicto blocked the PR: ${errors} hard test-gaming signal(s). Set mode: warn to make this non-blocking.`);
    // exitCode rather than exit(): let the process wind down on its own so no
    // pending work is cut off. Same failing status for the check.
    process.exitCode = 1;
  }
}

// Run as the Action entrypoint; stay importable so the suppression logic can be
// unit-tested without shelling out.
if (require.main === module) {
  main().catch((err) => {
    console.log(`::error::Veredicto crashed: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });
}

module.exports = { applySuppressions, getChange, main };
