'use strict';

/** The Action itself, run as GitHub runs it, over real checkouts. */

const { test, after } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isolated, repo, tmp, drop } = require('./helpers/repo');

const ENTRY = path.join(__dirname, '..', 'src', 'index.js');
const { home, env } = isolated();
const made = [home];
after(() => made.forEach(drop));

const TESTS = "it('adds', () => { expect(sum(1, 2)).toBe(3); });\nit('adds zero', () => { expect(sum(1, 0)).toBe(1); });\n";

function run(dir, pr) {
  const e = { ...env, INPUT_MODE: 'block' };
  for (const k of Object.keys(e)) if (/^(?:GITHUB_|GITLAB_|CI_|CI$)/.test(k)) delete e[k];
  e.GITHUB_OUTPUT = path.join(dir, '.git', 'output');
  if (pr) {
    e.GITHUB_EVENT_PATH = path.join(dir, '.git', 'event.json');
    fs.writeFileSync(e.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { base: { sha: pr[0] }, head: { sha: pr[1] } } }));
  }
  const p = spawnSync(process.execPath, [ENTRY], { cwd: dir, env: e, encoding: 'utf8' });
  const output = fs.existsSync(e.GITHUB_OUTPUT) ? fs.readFileSync(e.GITHUB_OUTPUT, 'utf8') : '';
  return { status: p.status, out: p.stdout + p.stderr, output };
}

/** main gains a test after the branch is born; the branch changes `files`. */
function branched(files) {
  const r = repo(env, { 'src/sum.js': 'exports.sum = 1;\n', 'test/sum.test.js': TESTS });
  made.push(r.dir);
  const sha = () => r.git('rev-parse', 'HEAD').stdout.trim();
  r.git('switch', '-qc', 'work');
  for (const [f, t] of Object.entries(files)) r.write(f, t);
  r.git('commit', '-qam', 'work');
  const head = sha();
  r.git('switch', '-q', 'main');
  r.write('test/later.test.js', TESTS);
  r.git('add', 'test/later.test.js');
  r.git('commit', '-qm', 'later');
  const base = sha();
  r.git('switch', '-q', 'work');
  return { r, base, head };
}

/** The checkout of `actions/checkout` with its default depth of one commit. */
function shallow(r) {
  const dir = tmp('shallow');
  made.push(dir);
  r.git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  const p = spawnSync('git', ['clone', '-q', '--depth=1', '--branch', 'work', pathToFileURL(r.dir).href, dir], { env, encoding: 'utf8' });
  assert.strictEqual(p.status, 0, p.stderr);
  return dir;
}

test('a pull request that deletes a test fails, and one that only is behind main does not', () => {
  const bad = branched({ 'test/sum.test.js': '// gone\n' });
  const x = run(bad.r.dir, [bad.base, bad.head]);
  assert.strictEqual(x.status, 1, x.out);
  assert.match(x.out, /deleted-tests/);
  assert.match(x.output, /^errors=[1-9]\d*$/m);
  assert.match(x.output, /^checked=true$/m);
  const good = branched({ 'src/sum.js': 'exports.sum = 2;\n' });
  const y = run(good.r.dir, [good.base, good.head]);
  assert.strictEqual(y.status, 0, y.out);
  assert.doesNotMatch(y.out, /deleted-tests|::error/);
  assert.strictEqual(y.output, 'findings=0\nerrors=0\nchecked=true\n');
});

test('a shallow checkout of a pull request is analyzed, with a warning', () => {
  const bad = branched({ 'test/sum.test.js': '// gone\n' });
  const x = run(shallow(bad.r), [bad.base, bad.head]);
  assert.strictEqual(x.status, 1, x.out);
  assert.match(x.out, /fetch-depth: 0/);
  assert.match(x.out, /deleted-tests/);
});

test('without a previous commit in the checkout, a push passes and says that nothing was compared', () => {
  const { r } = branched({ 'src/sum.js': 'exports.sum = 2;\n' });
  const x = run(shallow(r));
  assert.strictEqual(x.status, 0, x.out);
  assert.match(x.out, /::warning::.*nothing to compare/);
  assert.strictEqual(x.output, '');
});

test('a pull request whose commits cannot be found fails instead of passing for clean', () => {
  const { r } = branched({ 'src/sum.js': 'exports.sum = 2;\n' });
  const x = run(r.dir, ['1'.repeat(40), '2'.repeat(40)]);
  assert.strictEqual(x.status, 1, x.out);
  assert.match(x.out, /::error::/);
});
