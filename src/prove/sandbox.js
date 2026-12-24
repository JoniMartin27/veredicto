'use strict';

/**
 * Veredicto — disposable copies of a repository.
 *
 * Every experiment runs in a copy under the system temp folder. The developer's
 * tree, index, refs and worktree list are never written to, so there is nothing
 * to restore if the machine goes to sleep half-way: the copy is just garbage.
 *
 * `git worktree add` would be shorter, but it registers itself in the repository
 * and fires `post-checkout`, which in real repositories installs and uploads
 * things. A private index plus `checkout-index` has neither side effect.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const G = require('../core/git');

/** Copy a revision into a fresh directory. */
function checkout(root, rev, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `veredicto-${label}-`));
  const index = dir + '.index';
  const env = { GIT_INDEX_FILE: index };
  const read = G.git(['read-tree', rev], { cwd: root, env, timeout: 60000 });
  const out = read.ok && G.git(['checkout-index', '-a', '-f', '-q', `--prefix=${dir.replace(/\\/g, '/')}/`], { cwd: root, env, timeout: 180000 });
  fs.rmSync(index, { force: true });
  if (!read.ok || !out.ok) {
    remove(dir);
    throw new Error(`could not copy ${rev}: ${(read.err || out.err || '').trim().split('\n')[0]}`);
  }
  linkDependencies(root, dir, rev);
  return dir;
}

/** Bring uncommitted work into a copy of HEAD. */
function overlayWorkingTree(root, dir) {
  const changed = G.git(['diff', '--name-only', '-z', '--no-renames', 'HEAD'], { cwd: root }).out.split('\0').filter(Boolean);
  for (const f of [...changed, ...G.untracked(root)]) {
    const from = path.join(root, f);
    const to = path.join(dir, f);
    if (!fs.existsSync(from)) fs.rmSync(to, { force: true });
    else if (fs.statSync(from).isFile()) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}

/** Installed packages are shared by link, for the root and every workspace. */
function linkDependencies(root, dir, rev) {
  const manifests = G.git(['ls-tree', '-r', '--name-only', '-z', rev], { cwd: root }).out
    .split('\0').filter((f) => /(?:^|\/)package\.json$/.test(f)).map((f) => path.dirname(f));
  for (const d of new Set(['.', ...manifests])) {
    const from = path.join(root, d, 'node_modules');
    const to = path.join(dir, d, 'node_modules');
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to, 'junction');
  }
}

/**
 * Delete a copy. The dependency links go first and on their own: a recursive
 * delete that followed one would empty the real `node_modules`.
 */
function remove(dir) {
  if (!dir || !path.basename(dir).startsWith('veredicto-') || !fs.existsSync(dir)) return;
  const unlink = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) fs.unlinkSync(p);
      else if (e.isDirectory()) unlink(p);
    }
  };
  try {
    unlink(dir);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* a file still open on Windows: it is in the temp folder, and harmless */
  }
}

module.exports = { checkout, overlayWorkingTree, remove };
