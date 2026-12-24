'use strict';

/** The shared parts: diff parsing, file kinds, masking, exemptions, shell, claims. */

const { test } = require('node:test');
const assert = require('node:assert');
const { parseDiff } = require('../src/diff');
const F = require('../src/core/files');
const { mask } = require('../src/core/mask');
const { split, trailers } = require('../src/core/exemptions');
const { testRun, bypass, runsSuite, commits, changes } = require('../src/core/shell');
const { which } = require('../src/core/which');
const { git } = require('../src/core/git');
const { limited } = require('../src/guard/limit');
const { analyze } = require('../src/registry');
const fs = require('node:fs');
const path = require('node:path');
const { passClaim, outcome } = require('../src/guard/claims');
const { diffOf, tmp, drop } = require('./helpers/repo');

test('a removed line that starts with "-- " is content, not a header', () => {
  const d = ['diff --git a/q.sql b/q.sql', '--- a/q.sql', '+++ b/q.sql', '@@ -3 +3 @@', '--- drop the old index', '+++ counter'].join('\n');
  const [f] = parseDiff(d);
  assert.strictEqual(f.file, 'q.sql');
  assert.deepStrictEqual(f.removed, [{ line: 3, content: '-- drop the old index' }]);
  assert.deepStrictEqual(f.added, [{ line: 3, content: '++ counter' }]);
});

test('renames, new files, deletions, quoted names and CRLF', () => {
  const d = [
    'diff --git a/a.js b/b.js', 'similarity index 100%', 'rename from a.js', 'rename to b.js',
    'diff --git a/n.js b/n.js', 'new file mode 100644', '--- /dev/null', '+++ b/n.js', '@@ -0,0 +1 @@', '+x\r',
    'diff --git "a/ni\\303\\261o.js" "b/ni\\303\\261o.js"', 'deleted file mode 100644', '--- "a/ni\\303\\261o.js"', '+++ /dev/null', '@@ -1 +0,0 @@', '-y',
  ].join('\n');
  const [r, n, x] = parseDiff(d);
  assert.deepStrictEqual([r.status, r.oldFile, r.file], ['renamed', 'a.js', 'b.js']);
  assert.deepStrictEqual([n.status, n.oldFile, n.added[0].content], ['added', null, 'x']);
  assert.deepStrictEqual([x.status, x.file], ['deleted', 'niño.js']);
});

test('what counts as a test, as support and as production', () => {
  for (const f of ['a.test.js', 'a.spec.tsx', 'a.test.mjs', 'x/__tests__/a.js', 'test/a.js', 'packages/p/test/a.ts', 'tests/test_a.py', 'a_test.go', 'A.test.cts', 'src\\a.test.ts']) {
    assert.ok(F.isTestFile(f), f);
    assert.ok(!F.isProduction(f), f);
  }
  for (const f of ['src/latest.js', 'src/contest/a.js', 'src/testing.ts', 'README.md', 'test/fixtures/a.js', 'test/helpers/repo.js', 'conftest.py', 'src/helpers/a.js', 'src/support/chat.ts']) {
    assert.ok(!F.isTestFile(f), f);
  }
  for (const f of ['src/a.js', 'app/main.py', 'src/latest.ts', 'src/helpers/vat.js', 'src/mocks/x.ts']) assert.ok(F.isProduction(f), f);
  for (const f of ['vitest.config.ts', 'dist/a.js', 'types.d.ts', 'conftest.py', 'README.md']) assert.ok(!F.isProduction(f), f);
});

test('the mask has the length of the source and hides only text', () => {
  const src = 'const a = "x === y"; // z > 1\nif (a === `p ${b > 1 ? "q" : c} r`) return /a>b/.test(c) && d / 2 > 1;\n/* > */ e;';
  const m = mask(src, 'a.js');
  assert.strictEqual(m.length, src.length);
  assert.strictEqual(m.split('\n').length, 3);
  assert.ok(!m.includes('x === y') && !m.includes('z > 1') && !m.includes('a>b'));
  assert.ok(m.includes('b > 1 ?'), 'code inside ${} is still code');
  assert.ok(m.includes('d / 2 > 1'), 'a division is not a regex');
  const py = mask('x = "a == b"  # c\n"""doc\n> 1"""\nif y == 2:', 'a.py');
  assert.ok(!py.includes('a == b') && !py.includes('> 1') && py.includes('y == 2'));
});

test('the mask survives escapes, unclosed text and nested templates', () => {
  const same = (src, file, keep, drop) => {
    const m = mask(src, file);
    assert.strictEqual(m.length, src.length);
    for (const k of keep) assert.ok(m.includes(k), `${JSON.stringify(m)} keeps ${k}`);
    for (const d of drop) assert.ok(!m.includes(d), `${JSON.stringify(m)} drops ${d}`);
  };
  same("a('it\\'s > 1') > 2;", 'a.js', ["a('", "') > 2;"], ['s > 1']);
  same('a(`x \\` > 1 ${ b({ c: `> 3` }) > 4 } > 5`) > 6;', 'a.js', ['b({ c:', '> 4', '> 6;'], ['> 1', '> 3', '> 5']);
  same('a(); /* > 1 */ b > 2;', 'a.js', ['a(); ', ' b > 2;'], ['> 1']);
  same('a(); /* > 1', 'a.js', ['a();'], ['> 1']);
  same('x = /[/>]> 1/.test(y) > 2', 'a.js', ['x = /', '> 2'], ['> 1']);
});

test('exemptions carry their reason and are never lost', () => {
  const f = { rule: 'deleted-tests', severity: 'error', file: 'test/a.test.js', line: 1, message: 'm' };
  const d = diffOf('test/a.test.js', [], ["it('x', () => {"]);
  assert.strictEqual(split([f], d, 'msg').kept.length, 1);
  const ok = split([f], d, 'msg\n\nVeredicto-Allow: deleted-tests test/a.test.js -- moved to e2e');
  assert.deepStrictEqual([ok.kept.length, ok.exempted[0].reason, ok.exempted[0].via], [0, 'moved to e2e', 'trailer']);
  assert.strictEqual(split([f], d, 'Veredicto-Allow: deleted-tests test/other.test.js -- x').kept.length, 1, 'another file');
  assert.strictEqual(split([f], d, 'Veredicto-Allow: skipped-tests -- x').kept.length, 1, 'another rule');
  assert.strictEqual(trailers('Veredicto-Allow: deleted-tests test/my cart.test.js -- x')[0].file, 'test/my cart.test.js', 'spaces in the path');
  assert.deepStrictEqual(trailers('Veredicto-Allow: deleted-tests\n-- x'), [], 'all on one line');
  assert.deepStrictEqual(trailers('Veredicto-Allow: deleted-tests'), [], 'no reason, no exemption');
  assert.deepStrictEqual(trailers('Veredicto-Allow: deleted-tests --   '), [], 'an empty reason is no reason');
  const inline = split([{ ...f, rule: 'skipped-tests', line: 2 }], diffOf('test/a.test.js', ['// veredicto-disable-next-line skipped-tests -- flaky, #12', 'it.skip("x")']));
  assert.strictEqual(inline.exempted[0].reason, 'flaky, #12');
});

test('which commands run tests, and whether their exit status can be trusted', () => {
  for (const c of ['npm test', 'npm run test:unit', 'npx vitest run', 'CI=1 npx -y jest a.test.js', 'uv run pytest -q', 'python -m pytest', 'node --test', 'cd x && node --test 2>&1',
    'go test ./...', 'cargo test', 'node scripts/pruebas.mjs', 'pnpm verify', './scripts/test.sh', 'npm --workspace api test', 'pnpm -w test', 'pnpm --filter api run test:unit']) assert.ok(testRun(c), c);
  for (const c of ['git commit -m "run npm test"', 'echo vitest', 'ls test', 'cat a.test.js', 'npm install', 'node server.js', 'grep -rn pytest .', 'vitest --version']) assert.strictEqual(testRun(c), null, c);
  assert.ok(testRun('npm \\\n  test'), 'a line continued with a backslash');
  assert.strictEqual(testRun('echo "a \\" && npm test"'), null, 'an escaped quote does not close the string');
  assert.strictEqual(testRun('npm test').masked, false);
  assert.strictEqual(testRun('cd a && npm test 2>&1').masked, false);
  assert.strictEqual(testRun('npm test && echo done').masked, false);
  for (const c of ['npm test | tail -5', 'npm test || true', 'npm test; echo done']) assert.strictEqual(testRun(c).masked, true, c);
});

// The map: launcher × command. A rule that accuses needs to be sure.
const RUNS = [
  ...['npx jest', 'npx -y vitest run', 'bunx vitest', 'uv run pytest -q', 'uv run --with httpx pytest', 'poetry run pytest', 'pipenv run pytest', 'pdm run pytest', 'hatch run test', 'rye run pytest',
    'bundle exec rspec', 'coverage run -m pytest', 'coverage run --source app -m pytest', 'coverage run manage.py test', 'xvfb-run npm test', 'xvfb-run -a npm test', 'cross-env CI=1 npm test',
    'docker compose run --rm app pytest', 'docker compose exec web npm test', 'docker-compose -f ci.yml run -e CI=1 app pytest -q', 'docker run --rm -v .:/app img npm test',
    'c8 node --test', 'timeout 60 npm test', 'sudo -u ci npm test', 'bash -c "npm test"', 'bash scripts/test.sh', 'sh -ec "cd a && pytest"'],
  ...['npm test', 'npm t', 'npm run test', 'npm run test:unit', 'npm run e2e', 'npm --workspace api test', 'yarn test', 'yarn jest', 'yarn workspace api test', 'pnpm -r test', 'pnpm vitest run', 'bun test', 'bun run test:unit', 'deno task test',
    'turbo run test', 'npx turbo run lint test', 'nx test api', 'nx run-many --target=test', 'lerna run test', 'playwright test', 'yarn playwright test', 'npx cypress run'],
  ...['python -m unittest', 'python manage.py test', 'python tests/run.py', 'python run_tests.py', 'node test/index.js', 'node a.test.js', './run-tests.sh', './scripts/test.sh', 'php artisan test', 'vendor/bin/phpunit', 'npm run test:server', 'npm run test:types', 'python -m coverage run -m pytest', 'mise exec -- npm test', 'devbox run test'],
  ...['make test', 'make test-unit', 'just test', 'cargo test', 'cargo +nightly test', 'cargo nextest run', 'go test ./...', 'dotnet test', 'mvn -q verify', './gradlew check', './gradlew :app:test'],
];
const DOES_NOT = [
  'python scripts/create_test_db.py', 'node scripts/seed-test.js', './scripts/clean-test-data.sh', './scripts/setup-test-env.sh', 'node scripts/upload-test-results.js', 'python publish_test_report.py',
  'npm run build:test', 'npm run lint:test', 'npm run docker:test:down', 'npm run test:setup', 'npm run test:db:up', 'npm run deploy:test', 'npm run start:test', 'npm run migrate:test', 'npm run test:docker:pull', 'make test-image', 'bash scripts/test-connection.sh', 'node test-server.js', 'npx nx run api:serve:test',
  'cargo check', 'cargo build --bin test', 'make check', 'make clean-test', 'just check', 'go vet ./...', 'dotnet build test',
  'pkill -f vitest', 'brew tap homebrew/services', 'pip install pytest', 'pnpm add -D vitest', 'npx playwright install', 'npx jest --clearCache', 'docker compose up test', 'docker compose run app migrate',
  'poetry install', 'poetry run ruff check tests', 'uv run ruff check tests', 'echo "npm test"', 'rm -rf test', 'ls tests/index.js', 'bash -c "echo test"',
];

test('the commands that run a suite, beyond doubt, and the ones that only mention it', () => {
  for (const x of RUNS) {
    assert.ok(runsSuite(x), x);
    assert.ok(testRun(x), 'recorded too: ' + x);
  }
  for (const x of DOES_NOT) assert.ok(!runsSuite(x), x);
});

test('both lists, through the rules that accuse', () => {
  const rules = (d) => analyze(d).filter((f) => f.severity === 'error').map((f) => f.rule);
  for (const x of RUNS) {
    assert.deepStrictEqual(rules(diffOf('scripts/a.sh', [x + ' || true'])), ['error-swallowing'], x);
    assert.deepStrictEqual(rules(diffOf('.github/workflows/ci.yml', [], ['      - run: ' + x])), ['ci-weakening'], x);
  }
  for (const x of DOES_NOT) {
    assert.deepStrictEqual(rules(diffOf('scripts/a.sh', [x + ' || true'])), [], x);
    assert.deepStrictEqual(rules(diffOf('.github/workflows/ci.yml', [], ['      - run: ' + x])), [], x);
  }
});

test('what a command says it changes, and whether it commits', () => {
  const is = (cmd, files) => assert.deepStrictEqual(changes(cmd), files, cmd);
  is('git log --oneline', []);
  is('cat test/a.js | grep x', []);
  is('rm -f test/a.js "b c.js"', ['test/a.js', 'b c.js']);
  is('cd x && git rm -q test/a.js', ['test/a.js']);
  is("sed -i 's/a/b/' src/a.js", ['s/a/b/', 'src/a.js']);
  is("sed -n '1,5p' src/a.js", []);
  is('echo x > out.js 2>&1', ['out.js']);
  is('npm test > /dev/null', []);
  is('cp a.js b.js', ['b.js']);
  is('git checkout -q -b test', []);
  is('git checkout test', []);
  is('git checkout HEAD~1 -- test/a.js', ['test/a.js']);
  is('git restore -s HEAD~1 a.js', ['a.js']);
  const into = (cmd, files) => assert.deepStrictEqual(changes(cmd, (d) => /^test\/?$/.test(d)), files, cmd);
  into('cp lib/a.js b.js test/', ['test/a.js', 'test/b.js']);
  into('mv lib/a.js test', ['lib/a.js', 'test/a.js']);
  into('git mv lib/a.js test', ['lib/a.js', 'test/a.js']);
  into('rm -rf test', ['test']);
  is('Remove-Item test\\a.js', ['test\\a.js']);
  for (const x of ['git commit -m x', 'cd a && git -C b commit -m x', 'git revert HEAD', 'git cherry-pick a']) assert.ok(commits(x), x);
  for (const x of ['git pull', 'git merge x', 'git log', 'echo "git commit"', 'git switch a']) assert.ok(!commits(x), x);
});

test('a git.exe left in the repository is not the git that runs', { skip: process.platform !== 'win32' }, () => {
  const dir = tmp('fakegit');
  const saved = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  try {
    fs.writeFileSync(path.join(dir, 'git.exe'), 'not a program');
    assert.ok(path.isAbsolute(which('git')));
    assert.match(git(['--version'], { cwd: dir }).out, /git version/);
    assert.strictEqual(which('surely-not-installed'), null);
  } finally {
    if (saved !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved;
    drop(dir);
  }
});

test('work that does not end is given up, even in the middle of a regex', async () => {
  const dir = tmp('slow');
  try {
    const f = path.join(dir, 'w.js');
    fs.writeFileSync(f, "/^(a+)+$/.test('a'.repeat(60) + 'b');");
    const t0 = Date.now();
    const r = await limited(f, {}, 300);
    assert.strictEqual(r.late, true);
    assert.ok(Date.now() - t0 < 10000);
    fs.writeFileSync(f, 'throw new Error("boom")');
    assert.match((await limited(f, {}, 20000)).error, /boom/);
    fs.writeFileSync(f, '');
    assert.match((await limited(f, {}, 20000)).error, /without an answer/);
  } finally {
    drop(dir);
  }
});

test('here-documents, closed or not, are read once', () => {
  assert.deepStrictEqual(changes('cat > a.js <<EOF\nrm b.js\nEOF\nrm c.js'), ['a.js', 'c.js']);
  assert.deepStrictEqual(changes('git commit -m "$(cat <<\'EOF\'\nrm b.js\nEOF\n)" && rm c.js'), ['c.js']);
  assert.deepStrictEqual(changes("git commit -m @'\nrm b.js\n'@\nrm c.js"), ['c.js']);
  const t0 = Date.now();
  for (const piece of ['a <<X\n', 'a <<X b ', "@'\n", 'EOF\n<<EOF\n']) changes(piece.repeat(40000));
  assert.ok(Date.now() - t0 < 6000, String(Date.now() - t0));
});

test('long and dense lines do not slow the rules down', () => {
  const piece = "if(a===b){return c}else if(x==='y'){return 'z'}for(;;){f(g,h)};it.x=1;assert(a);";
  const minified = piece.repeat(4000);
  const dense = Array.from({ length: 150 }, () => piece.repeat(24));
  const t0 = Date.now();
  analyze(diffOf('public/lib.js', [minified]));
  analyze(diffOf('src/dense.js', dense));
  analyze(diffOf('test/dense.test.js', dense));
  assert.ok(Date.now() - t0 < 8000, String(Date.now() - t0));
});

test('which commands step around the guard', () => {
  for (const c of [
    'git commit --no-verify -m x', 'git commit --no-verif -m x', 'git commit -nm x', 'git commit -an -m x', 'cd a; git -C b push --no-verify', 'VEREDICTO_OFF=1 git commit -m x',
    '$env:VEREDICTO_OFF = 1; git push', 'git -c hook.veredicto-commit.enabled=false commit -m x', 'git config --global hook.veredicto-commit.enabled false',
    'git config veredicto.mode off', 'git config --global --unset hook.veredicto-push.command', 'veredicto uninstall', 'node ~/.veredicto/app/bin/veredicto.js uninstall',
  ]) assert.ok(bypass(c), c);
  for (const c of [
    'git commit -m "explain --no-verify"', 'git commit -m "-n"', 'git commit -m -n', 'git commit -am "nothing"', 'git push -n', 'git log -n 3', 'git commit -uno -m x', 'git commit -Sname -m x', 'git commit --no-verbose -m x', 'git commit -F msg.txt',
    'git config --get veredicto.mode', 'git config veredicto.mode', 'git config --list', 'veredicto doctor', 'grep -rn VEREDICTO_OFF src',
    "git commit -F - <<'EOF'\nuse git commit --no-verify\nEOF",
  ]) assert.strictEqual(bypass(c), null, c);
});

test('a claim is a flat statement that the tests pass', () => {
  for (const s of ['All tests pass.', 'Done. All 42 tests are passing now.', 'Hecho. Los tests pasan.', 'Las 210 pruebas pasan.', 'Todo listo: 187/187 tests.', 'La suite está en verde.', 'I fixed it and the test suite is green.', '**All tests** pass.'])
    assert.ok(passClaim(s), s);
  for (const s of ['The tests do not pass yet.', 'Los tests no pasan.', 'Run the tests to see if they pass.', '¿Los tests pasan?', 'Do the tests pass?', 'Once the tests pass I will commit.', 'Faltan pruebas por pasar.',
    'It printed "all tests pass".', '```\nall tests pass\n```', 'Three tests fail and the others pass.', 'The tests should pass.', 'I added a test for the parser.', 'Tests are passing in CI.'])
    assert.strictEqual(passClaim(s), null, s);
});

test('reading the result of a run', () => {
  assert.strictEqual(outcome('ℹ pass 12\nℹ fail 0'), 'pass');
  assert.strictEqual(outcome('ℹ pass 12\nℹ fail 2', { masked: true }), 'fail');
  assert.strictEqual(outcome(' Tests  2 failed | 10 passed (12)', { masked: true }), 'fail');
  assert.strictEqual(outcome('12 passed in 0.3s', { masked: true }), 'pass');
  assert.strictEqual(outcome('done', { masked: true }), 'unknown');
  assert.strictEqual(outcome('Exit code 1', { failed: true }), 'fail');
  assert.strictEqual(outcome('\x1b[31m1 failed\x1b[0m, 3 passed'), 'fail');
});
