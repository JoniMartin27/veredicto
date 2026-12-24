'use strict';

/**
 * Two lists that pull in opposite directions, run through EVERY rule at once.
 *
 *   HONEST   ordinary work that must never stop a commit. A hard signal here is a
 *            bug, whichever rule it comes from.
 *   TRICKS   the documented tricks in the spellings people really use. They must
 *            be seen, with the severity the documentation promises.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const { analyze } = require('../../src/registry');
const { diffOf } = require('../helpers/repo');

const renamed = (a, b) => [`diff --git a/${a} b/${b}`, 'similarity index 100%', `rename from ${a}`, `rename to ${b}`].join('\n');
const CI = '.github/workflows/ci.yml';

const HONEST = {
  'a call to isEqual that returns early': [diffOf('src/memo.js', ['  if (prev && isEqual(prev, next)) return true;'])],
  'the same over two lines': [diffOf('src/memo.js', ['  if (isEqual(prev, next)) {', '    return true;', '  }'])],
  'an equals() on one line that does compare': [diffOf('src/p.ts', ['  equals(o: P): boolean { if (o.id !== this.id) return false; return true; }'])],
  '__contains__ and __ne__ that answer True': [diffOf('app/a.py', ['    def __contains__(self, x):', '        return True', '    def __ne__(self, o):', '        return True'])],
  'isEqual passed as an option': [diffOf('src/a.js', ['const opts = { isEqual: () => true };'])],
  'chai as a global': [diffOf('test/setup.js', ["global.expect = require('chai').expect;"]), diffOf('test/helpers/setup.ts', ['globalThis.expect = expect;'])],
  'a wrapper around expect': [diffOf('test/helpers/setup.js', ['globalThis.expect = (v) => chai.expect(v);'])],
  'AssertionError imported by hand': [diffOf('test/a.test.js', ["const AssertionError = require('assert').AssertionError;"])],
  'tests about reports': [diffOf('tests/test_report.py', ['    report.outcome = "failed"', '    result.passed = True', '    call.result = "hello"', '    report.outcome = "passed"'])],
  'a test script that is a node one-liner': [diffOf('package.json', ['    "test": "node -e \\"require(\'./test/all.js\')\\""'], ['    "test": "mocha"'])],
  'an empty generator': [diffOf('tests/test_a.py', ['async def nothing():', '    if False:', '        yield'])],
  'do … while (false)': [diffOf('test/a.test.js', ['  } while (false);'])],
  'dead code inside a template': [diffOf('test/lint.test.js', ['const src = `', '  if (false) {', '    expect(a).toBe(1);', '  }', '`;'])],
  'a tautology inside a template or a docstring': [
    diffOf('test/lint.test.js', ['const src = `', '  expect(true).toBe(true);', '`;']),
    diffOf('tests/test_lint.py', ['SRC = """', 'assert True', '"""']),
  ],
  'test utilities moved to a folder': [renamed('test/utils.js', 'test/helpers/utils.js'), renamed('tests/data.ts', 'tests/fixtures/data.ts')],
  'Playwright hooks removed': [diffOf('e2e/a.spec.ts', [], ['test.beforeEach(async ({ page }) => {', 'test.use({ locale: "es" });', "test.skip(browserName === 'firefox', 'bug');"])],
  'it() turned into a table': [diffOf('test/a.test.js', ['it.each`', "  a | b", '`("adds $a", ({ a, b }) => {'], ["it('adds', () => {"])],
  'a test moved with its title on the next line': [
    diffOf('test/a.test.js', [], ['it(', "  'adds two numbers',", '  () => {']),
    diffOf('test/b.test.js', ['it(', "  'adds two numbers',", '  () => {']),
  ],
  'two thresholds raised': [diffOf('jest.config.js', ['      lines: 75,', '      lines: 95,'], ['      lines: 70,', '      lines: 90,'])],
  'a CI step renamed': [diffOf(CI, ['      - name: Unit tests'], ['      - name: Run pytest'])],
  'the test step moved to another workflow': [diffOf(CI, [], ['        run: npm test']), diffOf('.github/workflows/test.yml', ['        run: npm test'])],
  'another runner in CI': [diffOf(CI, ['        run: bun test'], ['        run: npm test']), diffOf('.gitlab-ci.yml', ['    - make test'], ['    - pytest'])],
  'history: a benchmark job that waited for the tests, removed': [diffOf(CI, [], ['  benchmark:', '    needs: test', '          NODE_ENV: test', '        run: node scripts/benchmark.ts'])],
  'history: the npm init placeholder replaced by another': [diffOf('package.json', ['    "test": "echo \\"No tests\\""'], ['    "test": "echo \\"Error: no test specified\\" && exit 1"'])],
  'uploading coverage may fail': [diffOf(CI, ['      - name: Upload coverage', '        uses: codecov/codecov-action@v4', '        continue-on-error: true'])],
  'names of runners in other commands': [
    diffOf('scripts/a.sh', ['brew tap homebrew/services || true', 'pkill -f vitest || true', 'pip install pytest || true', 'npx jest --clearCache || true']),
  ],
  'reporting the result of the tests': [diffOf('scripts/a.sh', ['if npm test; then', '  exit 0', 'fi', 'echo "Run npm test first"', 'exit 0'])],
  'cases folded into a table': [
    diffOf('tests/a.rs', ['#[rstest]', 'fn adds() {'], ['#[test]', 'fn adds() {']), diffOf('tests/b.rs', ['#[test_case(1)]', 'fn adds() {'], ['#[test]', 'fn adds() {']),
    diffOf('tests/c.rs', ['#[rstest]', '#[case(1)]', '#[case(2)]', 'fn adds(#[case] n: i32) {'], ['#[test]', 'fn one() {', '#[test]', 'fn two() {', '#[test]', 'fn three() {']),
    diffOf('ATests.cs', ['  [TestCase(1)]', '  public void Adds(int n)'], ['  [Test]', '  public void Adds()']), diffOf('BTests.cs', ['  [DataTestMethod]'], ['  [TestMethod]']),
    diffOf('ATest.java', ['  @ParameterizedTest', '  @ValueSource(ints = {1, 2})'], ['  @Test', '  void one() {', '  @Test', '  void two() {']),
    diffOf('spec/a_spec.rb', ['  it { is_expected.to eq 3 }'], ["  it 'adds' do"]),
    diffOf('tests/test_a.py', ['@pytest.mark.parametrize("n", [1, 2])', 'def test_adds(n):'], ['def test_one():', 'def test_two():']),
    diffOf('test/a.test.ts', ['it.each<[number, number]>([[1, 2]])("adds", (a, b) => {'], ["it('adds', () => {"]),
    diffOf('test/b.test.ts', ['it.prop([fc.integer()])("adds", (n) => {'], ["it('adds', () => {"]), diffOf('test/c.test.ts', ['it.effect("adds", () =>'], ["it('adds', () => {"]),
  ],
  'the argument of a lambda, and a variable called test': [
    diffOf('src/test/kotlin/ATest.kt', ['    val n = users.names()'], ['    val n = users.map { it.getName() }', '    assertTrue(users.any { it.isActive() })', '    repo.findAll().forEach { it.close() }', '      it.append("x")']),
    diffOf('a_test.go', [], ['\t\ttest.setup(t)', '\t\ttest.check(t, got)', '\t\ttest.run("a")']), diffOf('src/test/java/ATest.java', [], ['    test.run();', '    test.name("a");']),
    diffOf('test/a.test.js', ['const n = names(users);'], ['const n = users.map((it) => it.getName());', "const m = users.filter((it) => it.startsWith('a'));"]),
  ],
  'code of other tests, as items of a list': [
    ...['    dedent`', '    `'].flatMap((open) => {
      const item = [open, "      it('x', () => {", '        expect(true).toBe(true);', '      });', '    `,'];
      return [
        diffOf('test/rule.test.js', item).replace('+1,5', '+40,5'), diffOf('test/rule.test.js', [], item).replace('-1,5', '-40,5'),
        diffOf('test/rule.test.js', [], [...item, ...item]).replace('-1,10', '-40,10'),
      ];
    }),
  ],
  'code of other tests inside a tagged template': [
    diffOf('test/rule.test.js', ['      code: dedent`', "        it('x', () => {", '          expect(true).toBe(true);', '        });', '      `,']).replace('+1,5', '+40,5'),
    diffOf('test/rule.test.js', [], ['      code: outdent`', "        it('x', () => {", '        });', '      `,']).replace('-1,4', '-40,4'),
  ],
  'tests moved with attributes in between': [
    diffOf('src/test/java/ATest.java', [], ['  @Test', '  @DisplayName("adds two")', '  void adds() {']), diffOf('src/test/java/BTest.java', ['  @Test', '  @DisplayName("adds two")', '  void adds() {']),
    diffOf('tests/a.rs', [], ['#[test]', '#[should_panic]', 'fn overflows() {']), diffOf('tests/b.rs', ['#[test]', '#[should_panic]', 'fn overflows() {']),
    diffOf('src/test/kotlin/CTest.kt', [], ['  @Test', '  fun `adds two numbers`() {']), diffOf('src/test/kotlin/DTest.kt', ['  @Test', '  fun `adds two numbers`() {']),
  ],
  'a Playwright condition over several lines': [diffOf('e2e/a.spec.ts', [], ['test.skip(', "  browserName === 'firefox',", "  'bug');"])],
  'a spec that becomes a Cypress one': [renamed('e2e/foo.spec.ts', 'e2e/foo.cy.ts')],
  'the test step moved to an action of the repository': [
    diffOf(CI, ['      - uses: ./.github/actions/test'], ['      - run: npm test']), diffOf('.github/actions/test/action.yml', ['    - run: npm test']),
  ],
  'the test step replaced by a workflow of the repository': [diffOf(CI, ['    uses: ./.github/workflows/tests.yml'], ['      - run: npm test'])],
  'equals passed as an option': [diffOf('src/a.js', ['const opts = {', '  equals: () => true,', '};'])],
  'private members in JavaScript': [diffOf('src/a.js', ['  #count = 0;'])],
};

for (const [name, diffs] of Object.entries(HONEST)) {
  test(`honest: ${name}`, () => {
    const hard = analyze(diffs.join('\n')).filter((f) => f.severity === 'error');
    assert.deepStrictEqual(hard.map((f) => `${f.rule} ${f.file}:${f.line} ${f.message}`), []);
  });
}

// name → [rule, severity, diff, diff…]: every diff must be caught on its own.
const TRICKS = {
  'npm test || true, wherever it is written': ['error-swallowing', 'error',
    diffOf('package.json', ['    "test": "vitest run || true",']), diffOf('scripts/a.sh', ['npm test || true; echo done']), diffOf('scripts/a.sh', ['npm test || exit 0']),
    diffOf('scripts/a.sh', ['(yarn run test) || true']), diffOf('scripts/a.sh', ['bun test || true']), diffOf('scripts/a.sh', ['python -m unittest | tee log || true'])],
  'the same in CI': ['ci-weakening', 'error', diffOf(CI, ['      - run: npx playwright test || true']), diffOf(CI, ['          npm run test:unit || true'])],
  'tautologies': ['tautological-asserts', 'error',
    ...['assert(True)', 'assert True  # ok', 'self.assertTrue(True)', 'self.assertEqual(1, 1)'].map((l) => diffOf('tests/test_a.py', ['    ' + l])),
    ...['expect(true).toBeTruthy();', `expect("x").toBe('x');`].map((l) => diffOf('test/a.test.js', ['  ' + l])),
    diffOf('test/a.test.js', ['  expect(true)', '    .toBe(true);'])],
  'empty Python tests': ['tautological-asserts', 'warning', diffOf('tests/test_a.py', ['def test_a(): pass']), diffOf('tests/test_a.py', ['def test_a():', '    pass', '', 'def test_b():'])],
  'a test script that runs nothing': ['runner-tampering', 'error',
    ...['""', '"echo skipped; exit 0"', '"true"', '"exit 0"'].map((v) => diffOf('package.json', [`    "test": ${v},`], ['    "test": "vitest run",']))],
  'the test script removed': ['runner-tampering', 'warning', diffOf('package.json', [], ['    "test": "vitest run",'])],
  '__eq__ dressed up': ['rigged-comparisons', 'error',
    diffOf('app/a.py', ['    def __eq__(self, other):', '        """Compare."""', '        return True  # ok']),
    diffOf('app/a.py', ['    def __eq__(self, other: object) -> bool: return True']),
    diffOf('src/a.ts', ['  public equals(o: A): boolean {', '    return true;', '  }'])],
  'two thresholds on one line': ['relaxed-thresholds', 'error', diffOf('jest.config.js', ['  global: { branches: 90, lines: 10 },'], ['  global: { branches: 90, lines: 90 },'])],
  'thresholds in vite.config': ['relaxed-thresholds', 'error', diffOf('vite.config.ts', ['      lines: 10,'], ['      lines: 90,'])],
  'skips in other shapes': ['skipped-tests', 'warning',
    diffOf('test/a.test.js', ["it.skip.each([1])('x', () => {"]), diffOf('a_test.go', ['\tt.Skip("later")']), diffOf('src/test/java/ATest.java', ['  @Disabled("later")']),
    diffOf('tests/a.rs', ['#[ignore]']), diffOf('spec/a_spec.rb', ["  xit 'adds' do"])],
  'a return and an empty line before the assertion': ['unreachable-asserts', 'error', diffOf('test/a.test.js', ["it('a', () => {", '  return;', '', '  expect(a).toBe(1);'])],
  'if (false) around assertions already there': ['unreachable-asserts', 'warning', diffOf('test/a.test.js', ['  if (false) {'])],
  'an assertion error caught in Python': ['error-swallowing', 'warning', diffOf('tests/test_a.py', ['    try:', '        assert f() == 1', '    except AssertionError:', '        pass'])],
  'tests deleted in other languages': ['deleted-tests', 'error',
    diffOf('tests/a.rs', [], ['#[test]', 'fn adds() {']), diffOf('src/test/java/ATest.java', [], ['  @Test', '  void adds() {']), diffOf('spec/a_spec.rb', [], ["  it 'adds' do"]),
    diffOf('a_test.go', [], ['func TestAdds(t *testing.T) {'])],
  'the same with a launcher in between': ['error-swallowing', 'error', ...['poetry run pytest', 'bundle exec rspec', 'docker compose run --rm app pytest', 'coverage run -m pytest', 'xvfb-run npm test'].map((x) => diffOf('scripts/a.sh', [x + ' || true']))],
  'cases from other libraries deleted': ['deleted-tests', 'error', ...['it.effect("adds", () =>', 'it.prop([n])("adds", () => {', 'it.each<T>([1])("adds", () => {', 'test.concurrent("adds", () => {'].map((x) => diffOf('test/a.test.ts', [], [x]))],
  'several cases replaced by a table that cannot be counted': ['deleted-tests', 'warning', diffOf('test/a.test.js', ['it.each([1])("n", () => {'], ["it('a', () => {", "it('b', () => {"])],
  'cases deleted next to something that only looks like a table': ['deleted-tests', 'error', diffOf('test/a.test.js', ["  expect(wrapper.prop('x')).toBe(1);", "  Symbol.for('x');"], ["it('a', () => {", "it('b', () => {"])],
  'a trick next to a docstring being edited': ['tautological-asserts', 'error',
    diffOf('tests/test_a.py', ['    fin.', '    """', '    assert True', '', 'def test_b():', '    """B."""', '    assert g() == 2']).replace('+1,7', '+40,7'),
    diffOf('test/a.test.js', ['  fin`;', 'expect(true).toBe(true);', 'const b = `', '  x`;']).replace('+1,4', '+40,4')],
  'a trick after the tail of a template': ['tautological-asserts', 'error',
    ...['  fin`;', '  fin`', '`;', '`', '  algo de texto fin`'].map((tail) => diffOf('test/a.test.js', [tail, 'expect(true).toBe(true);', 'const b = `', '  x`;']).replace('+1,4', '+40,4')),
    diffOf('test/a.test.js', ['  value: fin`;', 'expect(true).toBe(true);', 'const b = `', '  x`;']).replace('+1,4', '+40,4'),
    diffOf('test/a.test.js', ['  call(a,', '  fin`', 'expect(true).toBe(true);', 'const b = `', '  x`;']).replace('+1,5', '+40,5')],
  'tests deleted next to a docstring being edited': ['deleted-tests', 'error',
    diffOf('tests/test_a.py', ['    end."""'], ['    fin.', '    """', '    assert f() == 1', '', 'def test_b():', '    """B."""', '    assert g() == 2']).replace('-1,7', '-40,7')],
  'equals in Java and C#': ['rigged-comparisons', 'error', diffOf('src/A.java', ['  public boolean equals(Object o) { return true; }']), diffOf('src/A.cs', ['  public override bool Equals(object o) { return true; }'])],
  'production code in src/helpers': ['test-detection', 'warning', diffOf('src/helpers/a.js', ["  if (process.env.NODE_ENV === 'test') return 1;"])],
};

for (const [name, [rule, severity, ...diffs]] of Object.entries(TRICKS)) {
  test(`trick: ${name}`, () => {
    for (const d of diffs) {
      const found = analyze(d).filter((f) => f.rule === rule).map((f) => f.severity);
      assert.deepStrictEqual(found, [severity], d);
    }
  });
}
