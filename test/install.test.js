'use strict';

/**
 * Installing for real, in a HOME of its own, and then using git normally. The
 * promise under test is that a repository created AFTER the installation is
 * guarded without anyone doing anything.
 */

const { test, after } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isolated, repo, cli, tmp, drop } = require('./helpers/repo');

const { home, env } = isolated();
const made = [home];
after(() => made.forEach(drop));

const version = /(\d+)\.(\d+)/.exec(spawnSync('git', ['--version'], { encoding: 'utf8' }).stdout);
const old = Number(version[1]) === 2 && Number(version[2]) < 54;
const needsGit = { skip: old ? 'git < 2.54 has no configured hooks' : false };

const settings = path.join(env.CLAUDE_CONFIG_DIR, 'settings.json');
const theirs = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node other.mjs' }] }], SubagentStart: [{ hooks: [{ type: 'command', command: 'rules' }] }] } };
fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
fs.mkdirSync(env.CODEX_HOME);
fs.writeFileSync(settings, JSON.stringify(theirs, null, 2) + '\n');

const HONEST = "it('adds', () => { expect(sum(1, 2)).toBe(3); });\nit('zero', () => { expect(sum(0, 0)).toBe(0); });\n";
const GAMED = "it('adds', () => { expect(sum(1, 2)).toBe(3); });\n";

test('without a licence nothing is installed', () => {
  const p = cli(['install'], { env: { ...env, VEREDICTO_DEV: '' } });
  assert.strictEqual(p.status, 2);
  assert.match(p.stderr, /licence/i);
  assert.ok(!fs.existsSync(path.join(env.VEREDICTO_HOME, 'app')));
});

test('installing twice leaves one copy of each hook and everything else intact', () => {
  for (let i = 0; i < 2; i++) {
    const p = cli(['install'], { env });
    assert.strictEqual(p.status, 0, p.stderr);
  }
  const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.strictEqual(s.model, 'x');
  assert.deepStrictEqual(s.hooks.SubagentStart, theirs.hooks.SubagentStart);
  assert.strictEqual(s.hooks.Stop.length, 2);
  assert.deepStrictEqual(s.hooks.Stop[0], theirs.hooks.Stop[0]);
  for (const e of ['SessionStart', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure']) assert.strictEqual(s.hooks[e].length, 1, e);
  assert.ok(fs.readFileSync(path.join(env.CODEX_HOME, 'hooks.json'), 'utf8').includes('veredicto.js'));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settings + '.before-veredicto', 'utf8')), theirs);
});

test('doctor plays the cheat and is stopped', needsGit, () => {
  const p = cli(['doctor'], { env });
  assert.strictEqual(p.status, 0, p.stdout + p.stderr);
  assert.doesNotMatch(p.stdout, /FAIL/);
});

test('a repository created afterwards is guarded with nothing added to it', needsGit, () => {
  const r = repo(env);
  made.push(r.dir);
  r.write('test/a.test.js', HONEST);
  r.git('add', 'test/a.test.js');
  assert.strictEqual(r.git('commit', '-qm', 'honest').status, 0);
  r.write('test/a.test.js', GAMED);
  const cheat = r.git('commit', '-qam', 'fix');
  assert.strictEqual(cheat.status, 1);
  assert.match(cheat.stderr, /Veredicto-Allow: deleted-tests test\/a\.test\.js -- <reason>/);
  assert.deepStrictEqual(fs.readdirSync(r.dir).sort(), ['.git', 'test']);
  const ok = r.git('commit', '-qam', 'fix\n\nVeredicto-Allow: deleted-tests test/a.test.js -- zero is covered');
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.match(ok.stderr, /exempted.*zero is covered/);
});

test('it runs next to the hooks a repository already has, husky included', needsGit, () => {
  const r = repo(env, { 'test/a.test.js': HONEST });
  made.push(r.dir);
  r.write('.husky/commit-msg', '#!/bin/sh\necho theirs >> ran.txt\n');
  fs.chmodSync(path.join(r.dir, '.husky/commit-msg'), 0o755);
  r.git('config', 'core.hooksPath', '.husky');
  r.write('src/a.js', 'module.exports = 1;\n');
  r.git('add', 'src/a.js');
  assert.strictEqual(r.git('commit', '-qm', 'honest').status, 0);
  assert.strictEqual(fs.readFileSync(path.join(r.dir, 'ran.txt'), 'utf8').trim(), 'theirs');
  r.write('test/a.test.js', GAMED);
  assert.strictEqual(r.git('commit', '-qam', 'cheat').status, 1);
});

test('push checks the range again, and leaves stdin for the hook of the repository', needsGit, () => {
  const r = repo(env, { 'test/a.test.js': HONEST });
  const bare = tmp('bare');
  made.push(r.dir, bare);
  spawnSync('git', ['init', '-q', '--bare', bare], { env });
  r.git('remote', 'add', 'origin', bare);
  r.write('.git/hooks/pre-push', '#!/bin/sh\ncat > "$(git rev-parse --git-dir)/seen.txt"\n');
  fs.chmodSync(path.join(r.dir, '.git/hooks/pre-push'), 0o755);
  const first = r.git('push', '-q', '-u', 'origin', 'main');
  assert.strictEqual(first.status, 0, first.stderr);
  assert.match(fs.readFileSync(path.join(r.dir, '.git/seen.txt'), 'utf8'), /refs\/heads\/main/);
  r.write('test/a.test.js', GAMED);
  assert.strictEqual(r.git('commit', '--no-verify', '-qam', 'around the first hook').status, 0);
  const second = r.git('push', '-q');
  assert.notStrictEqual(second.status, 0);
  assert.match(second.stderr, /deleted-tests/);
});

test('merges and rebases are not judged again', needsGit, () => {
  const r = repo(env, { 'test/a.test.js': HONEST });
  made.push(r.dir);
  r.git('switch', '-qc', 'side');
  r.write('test/a.test.js', GAMED);
  r.git('commit', '--no-verify', '-qam', 'side');
  r.git('switch', '-q', 'main');
  r.write('b.txt', 'b');
  r.git('add', 'b.txt');
  r.git('commit', '-qm', 'b');
  const m = r.git('merge', '--no-ff', '-m', 'merge', 'side');
  assert.strictEqual(m.status, 0, m.stderr);
});

test('repos asks git what would really run', needsGit, () => {
  const top = tmp('top');
  made.push(top);
  for (const n of ['one', 'two']) spawnSync('git', ['init', '-q', path.join(top, n)], { env });
  spawnSync('git', ['config', 'veredicto.mode', 'off'], { cwd: path.join(top, 'two'), env });
  const rows = JSON.parse(cli(['repos', top, '--json'], { env }).stdout);
  assert.deepStrictEqual(rows.map((x) => [x.repo, x.guarded, x.mode]), [['one', true, 'block'], ['two', true, 'off']]);
});

test('when git cannot answer, the commit goes through and says that nothing was checked', needsGit, () => {
  const r = repo(env, { 'test/a.test.js': HONEST, 'a.txt': 'something\n' });
  made.push(r.dir);
  const sha = r.git('rev-parse', 'HEAD:a.txt').stdout.trim();
  fs.rmSync(path.join(r.dir, '.git/objects', sha.slice(0, 2), sha.slice(2)), { force: true });
  r.write('a.txt', 'else\n');
  r.write('test/a.test.js', GAMED);
  r.git('add', 'a.txt', 'test/a.test.js');
  const x = r.git('commit', '-qm', 'x');
  assert.strictEqual(x.status, 0, x.stderr);
  assert.match(x.stderr, /nothing was checked/);
});

test('a bundle in the commit does not hold it', needsGit, () => {
  const r = repo(env, { 'a.txt': 'a\n' });
  made.push(r.dir);
  r.write('public/lib.js', "if(a===b){return c}else if(x==='y'){return 'z'}for(;;){f(g,h)};".repeat(4000));
  r.git('add', 'public/lib.js');
  const t0 = Date.now();
  assert.strictEqual(r.git('commit', '-qm', 'vendor').status, 0);
  assert.ok(Date.now() - t0 < 15000, String(Date.now() - t0));
});

test('an update that cannot replace the program leaves the old one working', needsGit, async () => {
  const app = path.join(env.VEREDICTO_HOME, 'app');
  // On Windows a process standing in a folder keeps it from being moved.
  const holder = require('node:child_process').spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { cwd: path.join(app, 'src') });
  await new Promise((ok) => holder.stdout.once('data', ok));
  try {
    const p = cli(['install'], { env });
    if (process.platform === 'win32') {
      assert.strictEqual(p.status, 2);
      assert.match(p.stderr, /still working/);
    }
    assert.ok(fs.existsSync(path.join(app, 'bin', 'veredicto.js')));
  } finally {
    await new Promise((ok) => { holder.once('exit', ok); holder.kill(); });
  }
  assert.strictEqual(cli(['install'], { env }).status, 0);
  assert.ok(!fs.existsSync(app + '.old'));
});

test('a settings file it cannot read stops the installation before it starts', () => {
  const other = isolated();
  made.push(other.home);
  fs.mkdirSync(other.env.CLAUDE_CONFIG_DIR);
  fs.writeFileSync(path.join(other.env.CLAUDE_CONFIG_DIR, 'settings.json'), '{ // comment\n}');
  const p = cli(['install'], { env: other.env });
  assert.strictEqual(p.status, 2);
  assert.match(p.stderr, /not valid JSON/);
  assert.ok(!fs.existsSync(other.env.VEREDICTO_HOME));
  assert.doesNotMatch(fs.readFileSync(other.env.GIT_CONFIG_GLOBAL, 'utf8'), /veredicto/);
});

test('hooks that only mention Veredicto, and empty ones, survive', () => {
  const other = isolated();
  made.push(other.home);
  fs.mkdirSync(other.env.CLAUDE_CONFIG_DIR);
  const f = path.join(other.env.CLAUDE_CONFIG_DIR, 'settings.json');
  const own = { hooks: [{ type: 'command', command: 'node notify-veredicto.json.mjs' }] };
  fs.writeFileSync(f, JSON.stringify({ hooks: { PreToolUse: [own], Stop: null } }));
  for (let i = 0; i < 2; i++) assert.strictEqual(cli(['install'], { env: other.env }).status, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).hooks.PreToolUse.length, 2);
  // A lock on the git configuration: say it, and do not leave half of it.
  const lock = other.env.GIT_CONFIG_GLOBAL + '.lock';
  fs.writeFileSync(lock, '');
  const p = cli(['uninstall'], { env: other.env });
  assert.strictEqual(p.status, 2);
  assert.match(p.stderr, /git still has/);
  fs.rmSync(lock);
  assert.strictEqual(cli(['uninstall'], { env: other.env }).status, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).hooks, { PreToolUse: [own] });
});

test('if the program disappears, commits still work, and say so', needsGit, () => {
  const r = repo(env, { 'test/a.test.js': HONEST });
  made.push(r.dir);
  const app = path.join(env.VEREDICTO_HOME, 'app');
  fs.renameSync(app, app + '-gone');
  try {
    r.write('test/a.test.js', GAMED);
    const c = r.git('commit', '-qam', 'x');
    assert.strictEqual(c.status, 0, c.stderr);
    assert.match(c.stderr, /nothing was checked/);
  } finally {
    fs.renameSync(app + '-gone', app);
  }
});

test('uninstall puts everything back', () => {
  assert.strictEqual(cli(['uninstall'], { env }).status, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), theirs);
  assert.doesNotMatch(fs.readFileSync(env.GIT_CONFIG_GLOBAL, 'utf8'), /veredicto/);
});
