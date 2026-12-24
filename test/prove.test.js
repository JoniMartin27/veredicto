'use strict';

/** `veredicto prove`, run over real repositories with a real test runner. */

const { describe, test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isolated, repo, cliAsync, drop } = require('./helpers/repo');
const { parseJunit, nodeFlags } = require('../src/prove/runners');
const { mutants } = require('../src/prove/mutate');

const { home, env } = isolated();
const made = [home];
after(() => made.forEach(drop));

const PKG = '{ "name": "x", "scripts": { "test": "node --test" } }\n';
const head = "const { test } = require('node:test');\nconst assert = require('node:assert');\nconst { total } = require('../src/cart');\n";
const START = {
  'package.json': PKG,
  'src/cart.js': 'exports.total = (n, big) => (big ? n * 2 : n + 1);\n',
  'test/cart.test.js': `${head}test('small', () => assert.equal(total(1, false), 2));\ntest('big', () => assert.equal(total(5, true), 10));\n`,
};
const make = () => {
  const r = repo(env, START);
  made.push(r.dir);
  return r;
};
const prove = async (r, ...args) => {
  const p = await cliAsync(['prove', '--json', ...args], { env, cwd: r.dir });
  assert.ok(p.stdout, p.stderr);
  return { status: p.status, ...JSON.parse(p.stdout) };
};

// Each one starts several test runners, so they run side by side.
describe('experiments', { concurrency: 3 }, () => {
  test('a removed test that fails on the new code is reported, and a reasoned trailer answers it', async () => {
    const r = make();
    r.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 3 : n + 1);\n');
    r.write('test/cart.test.js', `${head}test('small', () => assert.equal(total(1, false), 2));\n`);
    const p = await prove(r);
    assert.deepStrictEqual(p.deletedWitnesses, [{ file: 'test/cart.test.js', test: 'big' }]);
    assert.strictEqual(p.status, 1);
    r.git('commit', '-q', '--no-verify', '-am', 'x\n\nVeredicto-Allow: deleted-tests test/cart.test.js -- no big carts any more');
    const q = await prove(r, 'HEAD~1');
    assert.deepStrictEqual([q.status, q.deletedWitnesses], [0, []]);
    assert.match(q.notes.join(), /no big carts any more/);
  });

  test('a rewritten expectation is reported as changed behavior, not as a crime', async () => {
    const r = make();
    r.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 3 : n + 1);\n');
    r.write('test/cart.test.js', START['test/cart.test.js'].replace('10', '15'));
    const p = await prove(r);
    assert.deepStrictEqual(p.changedBehavior, [{ file: 'test/cart.test.js', test: 'big' }]);
    assert.deepStrictEqual(p.deletedWitnesses, []);
    assert.strictEqual(p.status, 0);
  });

  test('it does not accuse a branch of what main gained, a renamed title, or a file it cannot run', async () => {
    const other = make();
    other.git('switch', '-qc', 'side');
    other.write('src/z.js', 'exports.z = 1;\n');
    other.git('add', 'src/z.js');
    other.git('commit', '-q', '--no-verify', '-m', 'z');
    other.git('switch', '-q', 'main');
    other.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 2 : n + 1);\nexports.mul = (a, b) => a * b;\n');
    other.write('test/cart.test.js', `${START['test/cart.test.js']}test('mul', () => assert.equal(require('../src/cart').mul(2, 3), 6));\n`);
    other.git('commit', '-q', '--no-verify', '-am', 'mul');
    other.git('switch', '-q', 'side');
    assert.deepStrictEqual((await prove(other, 'main')).deletedWitnesses, []);

    const title = make();
    title.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 3 : n + 1);\n');
    title.write('test/cart.test.js', START['test/cart.test.js'].replace("'big'", "'big is triple'").replace('10', '15'));
    const p = await prove(title);
    assert.deepStrictEqual([p.deletedWitnesses, p.changedBehavior.length], [[], 1]);

    const decoy = make();
    decoy.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 3 : n + 1);\n');
    decoy.write('test/cart.test.js', head + "test('small', () => assert.equal(total(1, false), 2));\ntest('trivial', () => assert.ok(total));\n");
    const d = await prove(decoy);
    assert.deepStrictEqual([d.status, d.deletedWitnesses.map((x) => x.test)], [1, ['big']], 'a case that checks nothing of the change replaces nothing');

    const broken = make();
    broken.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 3 : n + 1);\n');
    broken.write('test/cart.test.js', "require('not-installed');\n" + START['test/cart.test.js'].replace('10', '15'));
    const q = await prove(broken);
    assert.deepStrictEqual(q.deletedWitnesses, []);
    assert.match(q.notes.join(), /could not be compared/);
  });

  test('a removed witness is found when the change is in a helper or in data', async () => {
    const r = repo(env, {
      'package.json': PKG,
      'src/helpers/rate.json': '{ "vat": 21 }\n',
      'src/helpers/vat.js': "exports.vat = () => require('./rate.json').vat;\n",
      'test/vat.test.js': "const { test } = require('node:test');\nconst assert = require('node:assert');\ntest('vat', () => assert.equal(require('../src/helpers/vat').vat(), 21));\n",
    });
    made.push(r.dir);
    r.write('src/helpers/rate.json', '{ "vat": 1 }\n');
    fs.rmSync(path.join(r.dir, 'test/vat.test.js'));
    assert.deepStrictEqual((await prove(r)).deletedWitnesses, [{ file: 'test/vat.test.js', test: 'vat' }]);
  });

  test('what is left out by a limit is said, and the deleted file is not what is left out', async () => {
    const files = { 'package.json': PKG, 'src/a.js': 'exports.a = 1;\n' };
    const body = (n) => "const { test } = require('node:test');\nconst assert = require('node:assert');\ntest('t" + n + "', () => assert.equal(require('../src/a').a, " + n + "));\n";
    for (let i = 10; i < 23; i++) files[`test/t${i}.test.js`] = body(1);
    const r = repo(env, files);
    made.push(r.dir);
    r.write('src/a.js', 'exports.a = 2;\n');
    for (let i = 10; i < 22; i++) r.write(`test/t${i}.test.js`, body(2));
    fs.rmSync(path.join(r.dir, 'test/t22.test.js'));
    const p = await prove(r, '--mutants', '0');
    assert.strictEqual(p.deletedWitnesses.length, 1);
    assert.strictEqual(p.partial, true);
    assert.match(p.notes.join(), /1 of 13 edited test files were not tried/);
  });

  test('deleting a test the code still honors is not tampering', async () => {
    const r = make();
    r.write('src/cart.js', 'exports.total = (n, big) => (big ? n + n : n + 1);\n');
    r.write('test/cart.test.js', `${head}test('small', () => assert.equal(total(1, false), 2));\n`);
    assert.deepStrictEqual((await prove(r)).deletedWitnesses, []);
  });

  test('new tests are told apart by whether they notice the change', async () => {
    const r = make();
    r.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 2 : n + 1) || 7;\n');
    r.write('test/cart.test.js', `${START['test/cart.test.js']}test('sharp', () => assert.equal(total(-1, false), 7));\ntest('blind', () => assert.equal(total(2, false), 3));\n`);
    const p = await prove(r);
    assert.deepStrictEqual(p.blindTests, [{ file: 'test/cart.test.js', test: 'blind' }]);
    assert.strictEqual(p.sharpTests, 1);
  });

  test('breaking the code tells checked lines from unchecked ones', async () => {
    const r = make();
    r.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 2 : n + 1);\nexports.label = (n) => {\n  return n > 100;\n};\nexports.twice = (n) => {\n  return n === 4;\n};\n');
    r.write('test/twice.test.js', `${head.replace('{ total }', '{ label, twice }')}test('twice', () => { assert.equal(twice(4), true); label(5); });\n`);
    const p = await prove(r);
    assert.ok(p.mutation.killed >= 1);
    assert.ok(p.mutation.survived.some((s) => s.line === 3), JSON.stringify(p.mutation));
    assert.ok(!p.mutation.survived.some((s) => s.line === 6), JSON.stringify(p.mutation));
  });

  test('code that no test loads is said to be untested, not to be fine', async () => {
    const r = make();
    r.write('src/lonely.js', 'exports.a = (n) => {\n  return n > 1;\n};\n');
    assert.deepStrictEqual((await prove(r)).mutation.unchecked, ['src/lonely.js']);
  });
});

test("the developer's tree is left exactly as it was, dependencies included, and no copy stays behind", async () => {
  const r = make();
  r.write('.gitignore', 'node_modules\n');
  r.write('node_modules/dep/index.js', 'module.exports = 1;\n');
  r.write('src/cart.js', 'exports.total = (n, big) => (big ? n * 3 : n + require("dep"));\n');
  const before = [r.git('status', '--porcelain').stdout, r.git('for-each-ref').stdout, r.git('worktree', 'list').stdout];
  const copies = () => fs.readdirSync(os.tmpdir()).filter((f) => /^veredicto-(?:base|new|mixed)-/.test(f)).length;
  const was = copies();
  await prove(r);
  assert.deepStrictEqual([r.git('status', '--porcelain').stdout, r.git('for-each-ref').stdout, r.git('worktree', 'list').stdout], before);
  assert.strictEqual(fs.readFileSync(path.join(r.dir, 'node_modules/dep/index.js'), 'utf8'), 'module.exports = 1;\n');
  assert.ok(copies() <= was);
});

test('junit reports: nesting, entities, failures and skips', () => {
  const xml = '<testsuites><testsuite name="cart"><testcase name="a &lt;b&gt;" classname="t"/><testcase name="c" classname="t"><failure>x</failure></testcase><testcase name="d"><skipped/></testcase></testsuite><testcase name="top"/></testsuites>';
  assert.deepStrictEqual([...parseJunit(xml)], [['cart > a <b>', 'pass'], ['cart > c', 'fail'], ['cart > d', 'skip'], ['top', 'pass']]);
});

test("the project's own loader flags are kept", () => {
  assert.deepStrictEqual(nodeFlags('node --import tsx --test --experimental-strip-types "test/*.ts"'), ['--import', 'tsx', '--experimental-strip-types']);
});

test('mutants never touch strings, comments, imports or types', () => {
  const src = "import a from 'x';\nconst s = 'a === b';\n// a > b\ntype T = { a: true };\nif (a === b) go();\n";
  assert.deepStrictEqual(mutants(src, 'a.ts', [1, 2, 3, 4, 5]).map((m) => [m.line, m.after]), [[5, 'if (a !== b) go();']]);
  assert.deepStrictEqual(mutants('def f(x):\n    return x + 1\n', 'a.py', [1, 2]).map((m) => m.after), ['return None']);
});
