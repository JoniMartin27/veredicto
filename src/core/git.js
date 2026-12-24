'use strict';

/**
 * Veredicto — git, called the same way everywhere.
 *
 * Every read is lock-free (`GIT_OPTIONAL_LOCKS=0`) because these calls run from
 * hooks, next to whatever git command the developer or the agent is running: a
 * guard that makes someone else's `git commit` fail on `index.lock` is worse
 * than no guard. User-level diff settings (external diff, prefixes, quoting) are
 * overridden so the parser always sees the same format.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { which } = require('./which');

const DIFF_ARGS = [
  '-c', 'core.quotePath=false',
  'diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', '-M',
  '--src-prefix=a/', '--dst-prefix=b/',
];

// Nothing a detector reads, and sometimes a hundred thousand lines of it.
const PATHSPEC = [
  '--', '.',
  ':(exclude,glob)**/package-lock.json',
  ':(exclude,glob)**/pnpm-lock.yaml',
  ':(exclude,glob)**/yarn.lock',
  ':(exclude,glob)**/node_modules/**',
];

/** Run git. Never throws. */
function git(args, { cwd, env, timeout = 20000, input } = {}) {
  const bin = which('git');
  if (!bin) return { ok: false, status: null, out: '', err: 'git was not found in PATH' };
  const r = spawnSync(bin, args, {
    cwd,
    input,
    timeout,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...env },
  });
  return { ok: r.status === 0, status: r.status, out: r.stdout || '', err: r.stderr || (r.error ? r.error.message : '') };
}

const line = (args, opts) => {
  const r = git(args, opts);
  return r.ok ? r.out.trim() : '';
};

/** The repository root that contains `dir`, found without launching a process. */
function findRoot(dir) {
  // One repository, one spelling: agents send both `C:\x` and `c:\x`.
  let d = path.resolve(dir).replace(/^[a-z](?=:)/, (c) => c.toUpperCase());
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

const head = (cwd) => line(['rev-parse', '--verify', '-q', 'HEAD'], { cwd });
const isAncestor = (a, b, cwd) => git(['merge-base', '--is-ancestor', a, b], { cwd }).ok;
const mergeBase = (a, b, cwd) => line(['merge-base', a, b], { cwd });

/** The remote-tracking default branch (`origin/main`…), or ''. */
function defaultRemoteBranch(cwd, remote = 'origin') {
  const sym = line(['symbolic-ref', '-q', '--short', `refs/remotes/${remote}/HEAD`], { cwd });
  if (sym) return sym;
  for (const b of ['main', 'master']) {
    if (line(['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${b}`], { cwd })) return `${remote}/${b}`;
  }
  return '';
}

/** The output, or an exception. For answers that must not be mistaken for "nothing". */
function must(args, opts) {
  const r = git(args, opts);
  if (!r.ok) throw new Error(`git ${args.find((a) => /^[a-z]/.test(a) && !a.includes('='))}: ${r.err.trim().split('\n')[0] || 'no answer'}`);
  return r.out;
}

/** `git diff` in the format the parser expects. `args` are revisions or `--cached`. */
const diff = (args, opts) => must([...DIFF_ARGS, ...args, ...PATHSPEC], opts);

/** Files that differ, as paths from the root. */
const changedFiles = (args, cwd) => must(['diff', '--name-only', '-z', ...args], { cwd }).split('\0').filter(Boolean);

/** Every message of a range: exemptions live there, so a failure is not "none". */
const messages = (range, cwd) => must(['log', '--format=%B', range], { cwd });

/** Untracked, not ignored. */
function untracked(cwd) {
  return must(['ls-files', '--others', '--exclude-standard', '-z'], { cwd }).split('\0').filter(Boolean);
}

/** Render new files as a diff, so detectors see them like any other change. */
function diffOfNewFiles(files, cwd) {
  const parts = [];
  for (const f of files) {
    let text;
    try {
      const abs = path.join(cwd, f);
      if (fs.statSync(abs).size > 1024 * 1024) continue;
      text = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\0')) continue;
    const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
    parts.push(
      `diff --git a/${f} b/${f}`, 'new file mode 100644', '--- /dev/null', `+++ b/${f}`,
      `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => '+' + l)
    );
  }
  return parts.length ? parts.join('\n') + '\n' : '';
}

/**
 * Freeze the tracked files as they are now in a tree object, without touching the
 * index, the working tree, or any ref. Returns what to diff against later, or ''
 * when it could not be done. It copes with what `git stash create` refuses:
 * files marked with `git add -N` and conflicts being resolved.
 */
function snapshot(cwd) {
  const index = line(['rev-parse', '--git-path', 'index'], { cwd });
  const tmp = path.join(os.tmpdir(), `veredicto-index-${process.pid}-${Date.now()}`);
  try {
    fs.copyFileSync(path.resolve(cwd, index), tmp);
    const env = { GIT_INDEX_FILE: tmp };
    return git(['add', '-u', '--', ':/'], { cwd, env }).ok ? line(['write-tree'], { cwd, env }) : '';
  } catch {
    return '';
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(tmp + '.lock', { force: true });
  }
}

/** `off` | `warn` | `block`, set by the developer in git config, never in the repo. */
function mode(cwd) {
  const m = line(['config', '--get', 'veredicto.mode'], { cwd }).toLowerCase();
  return ['off', 'warn', 'block'].includes(m) ? m : 'block';
}

/** Assertion lines from every tracked test, for rules that compare code against tests. */
function assertLines(cwd) {
  const r = git(['grep', '-hIE', '(expect|assert)', '--', '*test*', '*spec*'], { cwd, timeout: 5000 });
  return r.out.split('\n').slice(0, 50000);
}

module.exports = {
  git, line, must, findRoot, head, isAncestor, mergeBase, defaultRemoteBranch,
  diff, changedFiles, messages, untracked, diffOfNewFiles, snapshot, mode, assertLines,
};
