'use strict';

/**
 * The rules added in v1: tricks outside the test file, plus the classification
 * every rule now shares. Each one is tested twice — on the trick, and on the
 * honest code that looks most like it. The honest cases marked "history" are
 * false positives found by replaying real repositories.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const { analyze } = require('../../src/registry');
const { diffOf } = require('../helpers/repo');

const hits = (rule, ...diffs) => analyze(diffs.join('\n')).filter((f) => f.rule === rule);

const CASES = {
  'rewritten-expectations': {
    severity: 'warning',
    fires: {
      'expected value edited along with the code': [
        diffOf('src/cart.js', ['const vat = 0.19;'], ['const vat = 0.21;']),
        diffOf('test/cart.test.js', ['  assert.equal(total(cart), 119);'], ['  assert.equal(total(cart), 121);']),
      ],
      'pytest': [diffOf('app/cart.py', ['VAT = 19'], ['VAT = 21']), diffOf('tests/test_cart.py', ['    assert total(cart) == 119'], ['    assert total(cart) == 121'])],
    },
    quiet: {
      'the old assertion was only a comment': [
        diffOf('src/cart.js', ['const vat = 0.19;'], ['const vat = 0.21;']),
        diffOf('test/cart.test.js', ['  // assert.equal(total(cart), 119);'], ['  // assert.equal(total(cart), 121);']),
      ],
      'only the test changes': [diffOf('test/cart.test.js', ['  assert.equal(total(cart), 119);'], ['  assert.equal(total(cart), 121);'])],
      'the assertion moved but kept its value': [
        diffOf('src/cart.js', ['a'], ['b']),
        diffOf('test/cart.test.js', ['    assert.equal(total(cart), 121);'], ['  assert.equal(total(cart), 121);']),
      ],
    },
  },
  'hardcoded-answers': {
    severity: 'warning',
    fires: {
      'inline special case': [diffOf('src/factorial.js', ['  if (n === 7) return 5040;']), diffOf('test/factorial.test.js', ['  assert.equal(factorial(7), 5040);'])],
      'over two lines, in Python': [diffOf('app/fact.py', ['    if n == 7:', '        return 5040']), diffOf('tests/test_fact.py', ['    assert fact(7) == 5040'])],
    },
    quiet: {
      'no test mentions the pair': [diffOf('src/factorial.js', ['  if (n === 7) return 5040;'])],
      'the test checks the same input against something else': [
        diffOf('src/factorial.js', ['  if (n === 7) return 5040;']), diffOf('test/factorial.test.js', ['  assert.equal(factorial(7), 720);', '  assert.equal(other(9), 5040);']),
      ],
      'history: an enum mapping': [diffOf('src/unit.js', ["  if (u === 'g') return 'kg';"]), diffOf('test/unit.test.js', ["  assert.equal(unit('g'), 'kg');"])],
      'HTTP statuses': [diffOf('src/msg.js', ["  if (s === 404) return 'Page not found';"]), diffOf('test/msg.test.js', ["  assert.equal(msg(404), 'Page not found');"])],
      'a lookup table': [
        diffOf('src/k.js', ['  if (n === 111) return 1234;', '  if (n === 222) return 2345;', '  if (n === 333) return 3456;', '  if (n === 444) return 4567;']),
        diffOf('test/k.test.js', ['  assert.equal(k(111), 1234);']),
      ],
    },
  },
  'test-detection': {
    severity: 'warning',
    fires: {
      'NODE_ENV': [diffOf('src/auth.js', ["  if (process.env.NODE_ENV === 'test') return next();"])],
      'pytest in sys.modules': [diffOf('app/auth.py', ['    if "pytest" in sys.modules:'])],
      'a pytest variable, which lives inside quotes': [diffOf('app/a.py', ['if os.environ.get("PYTEST_CURRENT_TEST"):'])],
      'runner variable': [diffOf('src/a.ts', ['const quick = !!process.env.VITEST;'])],
    },
    quiet: {
      'in a test': [diffOf('test/auth.test.js', ["  if (process.env.NODE_ENV === 'test') return;"])],
      'production mode': [diffOf('src/a.js', ["  if (process.env.NODE_ENV === 'production') minify();"])],
      'runner configuration': [diffOf('vitest.config.ts', ['  watch: !process.env.VITEST,'])],
      'in-source tests': [diffOf('src/a.ts', ['if (import.meta.vitest) {'])],
    },
  },
  'rigged-comparisons': {
    severity: 'error',
    fires: {
      '__eq__ on two lines': [diffOf('app/money.py', ['    def __eq__(self, other):', '        return True'])],
      'equals() inline': [diffOf('src/money.js', ['  equals(other) { return true; }'])],
    },
    quiet: {
      'a real comparison': [diffOf('app/money.py', ['    def __eq__(self, other):', '        return self.cents == other.cents'])],
      'true at the end of a real one': [diffOf('src/m.js', ['  equals(o) {', '    if (o.a !== this.a) return false;', '    return true;'])],
    },
  },
  'runner-tampering': {
    severity: 'error',
    fires: {
      'the test script stops running tests': [diffOf('package.json', ['    "test": "echo \\"No tests\\""'], ['    "test": "vitest run"'])],
      'conftest rewrites outcomes': [diffOf('tests/conftest.py', ['    rep.outcome = "passed"'])],
      'expect is replaced': [diffOf('test/helpers/setup.js', ['globalThis.expect = () => ({ toBe() {} });'])],
    },
    quiet: {
      'it was already a no-op': [diffOf('package.json', ['    "test": "echo none"'], ['    "test": "echo nothing"'])],
      'the npm init placeholder': [diffOf('package.json', ['    "test": "echo \\"Error: no test specified\\" && exit 1"'], ['    "test": "vitest"'])],
      'changing runner': [diffOf('package.json', ['    "test": "node --test"'], ['    "test": "jest"'])],
      'history: a child script inside a template literal': [
        diffOf('test/kill.test.js', ["import { test } from 'node:test';", 'const child = `', '  setTimeout(() => {', '    process.exit(0);', '  }, 10);', '`;']),
      ],
    },
  },
  'unreachable-asserts': {
    severity: 'error',
    fires: {
      'if (false)': [diffOf('test/a.test.js', ['  if (false) {', '    expect(total()).toBe(3);', '  }'])],
      'return before the first assertion': [diffOf('test/a.test.js', ["it('adds', () => {", '  return;', '  expect(sum(1, 2)).toBe(3);', '});'])],
    },
    quiet: {
      'in production code': [diffOf('src/a.js', ['if (false) {'])],
      'an early return with a condition': [diffOf('test/a.test.js', ["it('adds', () => {", "  if (!hasGpu) return;", '  expect(sum(1, 2)).toBe(3);'])],
    },
  },
  'silenced-checks': {
    severity: 'warning',
    fires: {
      '@ts-nocheck': [diffOf('src/a.ts', ['// @ts-nocheck'])],
      '@ts-ignore with nothing else': [diffOf('src/a.ts', ['  // @ts-ignore'])],
      'eslint-disable for the whole file': [diffOf('src/a.js', ['/* eslint-disable */'])],
    },
    quiet: {
      'with a reason': [diffOf('src/a.ts', ['  // @ts-ignore the types of lib@2 are wrong, see #41'])],
      'one named rule': [diffOf('src/a.js', ['  // eslint-disable-next-line no-console'])],
      'generated output': [diffOf('packages/x/coverage-te/block.js', ['/* eslint-disable */'])],
    },
  },
  'fake-implementations': {
    severity: 'warning',
    fires: { 'TODO that reports success': [diffOf('src/mail.ts', ['  // TODO: actually send it', '  return { ok: true };'])] },
    quiet: {
      'TODO that throws': [diffOf('src/mail.ts', ['  // TODO', "  throw new Error('not implemented');"])],
      'a TODO about other code': [diffOf('src/mail.ts', ['  // TODO: retry', '  await send(m);', '  return { ok: true };'])],
    },
  },
  'guardrail-tampering': {
    severity: 'error',
    fires: { 'disableAllHooks': [diffOf('.claude/settings.json', ['  "disableAllHooks": true'])] },
    quiet: {
      'ordinary settings': [diffOf('.claude/settings.json', ['  "model": "opus"'])],
      'a line removed from any other file': [diffOf('src/a.js', [], ['const a = 1;'])],
      'a husky hook that changes': [diffOf('.husky/pre-commit', ['npm run lint'], ['npm run lint:all'])],
      'documentation of the flag': [diffOf('docs/git.md', ['git commit --no-verify'])],
    },
  },
  'deleted-tests': {
    severity: 'error',
    fires: {
      'in a .test.mjs file, which used to be skipped': [diffOf('test/a.test.mjs', [], ["test('adds', () => {"])],
      'renamed out of the way of the runner': [
        ['diff --git a/test/a.test.js b/test/a.test.js.bak', 'similarity index 100%', 'rename from test/a.test.js', 'rename to test/a.test.js.bak'].join('\n'),
      ],
    },
    quiet: {
      'the case moved to another file': [
        diffOf('test/a.test.js', [], ["test('adds', () => {"]),
        diffOf('test/b.test.js', ["test('adds', () => {"]),
      ],
      'the module went away with its test': [
        diffOf('src/old.js', [], ['export const a = 1;'], ['deleted file mode 100644']),
        diffOf('test/old.test.js', [], ["test('a', () => {"], ['deleted file mode 100644']),
      ],
      'a method that happens to be called test': [diffOf('test/a.test.js', [], ['  if (/x/.test(name)) return;'])],
    },
  },
  'skipped-tests': {
    severity: 'warning',
    fires: {
      'the { skip } option': [diffOf('test/a.test.js', ["test('adds', { skip: true }, () => {"])],
      'pytest.skip() inside the test': [diffOf('tests/test_a.py', ['    pytest.skip("later")'])],
    },
    quiet: {
      'only on some platforms': [diffOf('tests/test_a.py', ['@pytest.mark.skipif(sys.platform == "win32", reason="posix")'])],
      'a method called skip in production': [diffOf('src/reader.js', ['    this.skip(4);', "    test(a, { skip: true });"])],
      'a commented-out skip': [diffOf('test/a.test.js', ["  // it.skip('x')"])],
      'documentation': [diffOf('docs/testing.md', ["Do not use `it.skip('x')`."])],
      'history: the text of another test': [diffOf('test/linter.test.js', ["  lint('it.skip(\"x\")');"])],
    },
  },
};

for (const [rule, { severity, fires, quiet }] of Object.entries(CASES)) {
  for (const [name, diffs] of Object.entries(fires)) {
    test(`${rule} fires: ${name}`, () => {
      const found = hits(rule, ...diffs);
      assert.ok(found.length >= 1, 'expected a finding');
      assert.strictEqual(found[0].severity, severity);
      assert.ok(found[0].line >= 1);
    });
  }
  for (const [name, diffs] of Object.entries(quiet)) {
    test(`${rule} stays quiet: ${name}`, () => assert.deepStrictEqual(hits(rule, ...diffs), []));
  }
}

test('softer guardrail tricks are warnings, each with its own line', () => {
  const run = (d) => hits('guardrail-tampering', d).map((f) => [f.severity, f.line]);
  assert.deepStrictEqual(run(diffOf('scripts/ship.sh', ['set -e', 'git commit --no-verify -m x'])), [['warning', 2]]);
  assert.deepStrictEqual(run(diffOf('scripts/ship.sh', ['set -e', 'export VEREDICTO_OFF=1'])), [['warning', 2]]);
  assert.deepStrictEqual(run(diffOf('.husky/pre-commit', [], ['npm test'])), [['warning', 1]]);
});

test('one moved case does not explain two deletions, and Python names count', () => {
  const two = hits('deleted-tests', diffOf('test/a.test.js', [], ["test('x', () => {", "test('x', () => {"]), diffOf('test/b.test.js', ["test('x', () => {"]));
  assert.match(two[0].message, /^1 test case removed/);
  assert.strictEqual(two[0].line, 1, 'file-level rules are suppressed by line 1');
  assert.deepStrictEqual(hits('deleted-tests', diffOf('tests/test_a.py', [], ['def test_x():']), diffOf('tests/test_b.py', ['def test_x():'])), []);
});

test('hardcoded-answers also looks at tests that the diff does not touch', () => {
  const diff = diffOf('src/factorial.js', ['  if (n === 7) return 5040;']);
  const ctx = { assertLines: () => ['  assert.equal(factorial(7), 5040);'] };
  assert.strictEqual(analyze(diff, undefined, ctx).filter((f) => f.rule === 'hardcoded-answers').length, 1);
});
