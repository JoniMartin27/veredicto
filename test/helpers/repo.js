'use strict';

/**
 * Throwaway repositories and a throwaway HOME.
 *
 * Several tests install Veredicto for real. They must never reach the
 * configuration of whoever is running them, so every environment built here
 * redirects all the places Veredicto writes to, and `isolated` refuses to hand
 * out one that does not.
 */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BIN = path.join(__dirname, '..', '..', 'bin', 'veredicto.js');

const tmp = (label) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `vtest-${label}-`)));
const drop = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

function isolated() {
  const home = tmp('home');
  const env = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'VEREDICTO_OFF', 'VEREDICTO_LICENSE', 'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete env[k];
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    VEREDICTO_HOME: path.join(home, '.veredicto'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CODEX_HOME: path.join(home, '.codex'),
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    VEREDICTO_DEV: '1',
  });
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Test\n\temail = test@localhost\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  const where = spawnSync(process.execPath, ['-p', 'require("os").homedir()'], { env, encoding: 'utf8' }).stdout.trim();
  if (path.resolve(where) !== path.resolve(home)) throw new Error(`HOME is not isolated: ${where}`);
  return { home, env };
}

/** A repository with the given files committed. */
function repo(env, files = {}) {
  const dir = tmp('repo');
  const git = (...a) => spawnSync('git', a, { cwd: dir, env, encoding: 'utf8' });
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  };
  git('init', '-q');
  for (const [f, t] of Object.entries(files)) write(f, t);
  if (Object.keys(files).length) {
    git('add', '--', ...Object.keys(files));
    git('commit', '-q', '--no-verify', '-m', 'start');
  }
  return { dir, git, write };
}

/** Run the CLI. */
const cli = (args, { env, cwd, input } = {}) =>
  spawnSync(process.execPath, [BIN, ...args], { env, cwd, input, encoding: 'utf8', timeout: 120000 });

/** The same without blocking, for tests that run side by side. */
const cliAsync = (args, { env, cwd } = {}) =>
  new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [BIN, ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', reject);
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });

/** A unified diff for one file, with everything added (and optionally removed). */
function diffOf(file, added = [], removed = [], header = []) {
  return [
    `diff --git a/${file} b/${file}`, ...header, `--- a/${file}`, `+++ b/${file}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((l) => '-' + l), ...added.map((l) => '+' + l),
  ].join('\n');
}

module.exports = { isolated, repo, cli, cliAsync, diffOf, tmp, drop, BIN };
