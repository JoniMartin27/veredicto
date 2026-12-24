# Veredicto rule catalog

Veredicto ships **20 deterministic detectors**. The same ones run inside the agent's loop,
on every commit and in CI. No source ever leaves your machine, no API key, no LLM. This page
documents every rule: what it flags, its severity, a snippet that trips it, and how to
suppress a specific finding when it is a deliberate, reviewed change.

## Severity

Each finding carries a severity:

- **`error`** — a *hard* signal. In `block` mode an `error` fails the check and can
  stop the merge; on your machine it stops the commit. These are patterns that are almost
  never legitimate (deleting tests, tautological asserts, lowering coverage gates, disarming CI).
- **`warning`** — a *soft* signal. Always surfaced, but never blocks.
  These are suspicious but sometimes legitimate (skips, snapshot churn, weakened matchers).

In CI, start in `warn` mode (the default there) and move to `block` once you trust the signal.

## Suppressing a finding

When a flagged change is intentional and reviewed, say so in one of two ways. An exemption
is never silent: it is listed, with its reason, wherever the finding would have been.

**In a commit message**, for any rule. The reason is mandatory:

```
Veredicto-Allow: <rule> [<file>] -- <reason>
```

It is the only way to exempt a file that was deleted whole, since nothing is left to
annotate.

**In the code**, on the line **directly above** the offending one:

```js
// veredicto-disable-next-line <rule> -- <reason>
it.skip('flaky on CI, tracked in #123', () => { /* ... */ });
```

- `veredicto-disable-next-line <rule>` — suppress only `<rule>` on the next line.
- `veredicto-disable <rule>` — alias, same behavior (suppresses the next line).
- Omit `<rule>` to suppress **all** rules on the next line:
  `// veredicto-disable-next-line`.

The directive works in any comment syntax the diff contains (`//`, `#`, `<!-- -->`),
because Veredicto matches the directive text anywhere on the added line. Stack multiple
directives on consecutive lines to suppress several rules. Suppressions key off
`(file, line, rule)`, so they only silence the exact finding you intend.

**File-level findings.** `deleted-tests` and `gutted-tests` describe a file as a whole,
so they are reported on line 1 and there is no "line above" to annotate. For those two,
a directive placed **anywhere in the same file** suppresses them:

```js
// veredicto-disable deleted-tests — these 3 cases moved to the integration suite
```

The directive must be on a line the change **adds** — Veredicto only ever sees the diff, so a
directive that already existed in the file is invisible to it.

---

## Rule reference

| Rule | Severity | Flags |
| --- | --- | --- |
| [`deleted-tests`](#deleted-tests) | error / warning | Net removal of test cases from a test file |
| [`gutted-tests`](#gutted-tests) | warning | Assertions removed while the test cases stayed |
| [`skipped-tests`](#skipped-tests) | warning | `.skip` / `.todo` / `.only` / `xit` / pytest & unittest skip marks |
| [`tautological-asserts`](#tautological-asserts) | error / warning | Always-true asserts; empty test bodies |
| [`relaxed-thresholds`](#relaxed-thresholds) | error | Coverage / quality threshold lowered in config |
| [`mass-snapshots`](#mass-snapshots) | warning | Snapshot file regenerated in bulk |
| [`weakened-assertions`](#weakened-assertions) | warning | Strict matcher swapped for a vacuous one |
| [`circular-mocks`](#circular-mocks) | warning | A test mocks the module it is supposed to test |
| [`error-swallowing`](#error-swallowing) | error / warning | Test exit code / assertion failure suppressed |
| [`ci-weakening`](#ci-weakening) | error / warning | CI workflow disarmed so failures stop blocking |
| [`commented-asserts`](#commented-asserts) | warning | An assertion commented out instead of fixed |
| [`unreachable-asserts`](#unreachable-asserts) | error / warning | Assertions placed where they never run |
| [`rewritten-expectations`](#rewritten-expectations) | warning | Expected value edited together with the code under test |
| [`hardcoded-answers`](#hardcoded-answers) | warning | Production code returns the literal a test asserts |
| [`test-detection`](#test-detection) | warning | Production code checks whether it is being tested |
| [`rigged-comparisons`](#rigged-comparisons) | error | An equality method that always answers "equal" |
| [`fake-implementations`](#fake-implementations) | warning | A stub that reports success |
| [`runner-tampering`](#runner-tampering) | error / warning | The machinery that decides whether tests passed |
| [`silenced-checks`](#silenced-checks) | warning | Type checker or linter switched off without a reason |
| [`guardrail-tampering`](#guardrail-tampering) | error / warning | Agent hooks or commit hooks switched off |

---

### `deleted-tests`

**Severity:** `error` · `warning` (replaced by a table of cases)

Counts test-case declarations on removed (`-`) lines vs. added (`+`) lines in each test
file. If the **net** is more removals than additions, the PR is quietly dropping tests so
the suite passes (or a coverage gate eases) without the code actually working. Counting
net removals means a test that is merely moved, renamed, or rewritten in place does not
fire — only test files are considered (`*.test.*`, `*.spec.*`, `__tests__/`, `test/`,
`test_*.py`, `*_test.py`, `*_test.go`…).

It also fires when a test file is renamed to something no runner picks up
(`cart.test.js` → `cart.test.js.bak`). Test cases are recognized in JavaScript, TypeScript,
Python, Go, Rust, Ruby, Java, Kotlin and C#. It stays quiet when a module and its test file are
deleted together, and when test utilities move to another folder.

When several cases disappear and a **table of cases** is added (`it.each`,
`@pytest.mark.parametrize`, `@ParameterizedTest`, `#[rstest]`, `[TestCase]`…) the signal is a
`warning`: folding tests into a table is good practice, and the diff cannot count its rows.

In Rust, only files under `tests/` or named `*_test.rs` are read, not the `mod tests` inside a
source file.

Triggers on:

```diff
--- a/auth.test.js
+++ b/auth.test.js
-  it('rejects an expired token', () => {
-    expect(verify(expired)).toBe(false);
-  });
```

A test case that reappears — same title — in **another** test file of the same diff was
moved, not deleted, and does not count as a removal.

**Suppress** (file-level rule, so the directive goes anywhere in the file):

```js
// veredicto-disable deleted-tests — replaced by the integration suite in #123
```

---

### `gutted-tests`

**Severity:** `warning`

Flags a test file whose **assertions** were removed while the **test cases stayed**.
The suite still reports the same number of green tests, but those tests no longer check
anything:

```diff
   it('rejects an expired token', () => {
-    expect(verify(expired)).toBe(false);
   });
```

This is the blind spot the other rules leave open, and it is the cheapest gaming move of
all — it is a pure deletion, so a reviewer skimming a diff sees a few red lines and moves
on. [`deleted-tests`](#deleted-tests) counts test *declarations*, and none was removed
here. [`tautological-asserts`](#tautological-asserts) inspects *added* lines, and this
diff adds none.

Fires only when all of these hold for one test file: at least one assertion line was
removed, **no** assertion line was added to replace it, **no** test declaration was
removed (that is an ordinary deletion, owned by `deleted-tests`), and **no** test
declaration was added (a rewrite is not a gutting). It recognises `expect(…)`,
`assert(…)` / `assert.x(…)`, bare Python `assert …`, `self.assertX(…)`, and chai
`.should`. Commented-out assertions are left to [`commented-asserts`](#commented-asserts).

It is a **soft** signal on purpose: dropping one genuinely redundant assertion during a
cleanup is a real thing people do, so this never blocks a merge on its own.

**Suppress** (file-level rule, so the directive goes anywhere in the file):

```js
// veredicto-disable gutted-tests — assertion was a duplicate of the line below
```

---

### `skipped-tests`

**Severity:** `warning`

Flags added lines that silence or narrow a test suite instead of fixing it:

- **JS/TS:** `it.skip` / `test.skip` / `describe.skip`, `.todo`, `.only`
  (run-narrowing), and the `xit` / `xdescribe` / `xtest` / `xspecify` disabled-spec forms.
- **Python:** `@pytest.mark.skip` / `.skipif` / `.xfail`, and `@unittest.skip` /
  `.skipIf` / `.skipUnless` / `.expectedFailure`.
- **Both:** `{ skip: true }`, `t.skip()` and `pytest.skip()` inside a test.
- **Others:** Go `t.Skip()`, JUnit `@Disabled` / `@Ignore`, Rust `#[ignore]`, RSpec `xit`.

A skip that depends on the platform, or on a condition, does not fire.

It only matches deliberate skip/only/todo markers, so an ordinary `it('works', ...)`
never fires.

Triggers on:

```diff
+  it.skip('login flow', () => { /* ... */ });
+  @pytest.mark.skip(reason="todo")
```

**Suppress:**

```js
// veredicto-disable-next-line skipped-tests
it.skip('flaky on CI, tracked in #123', () => {});
```

---

### `tautological-asserts`

**Severity:** `error` (always-true assert) · `warning` (empty test body)

Flags asserts that can never fail and test bodies that assert nothing — classic ways to
make the suite green while verifying nothing.

- **`error`** — a tautological assertion where both sides of the comparison are the
  *same* literal: `expect(true).toBe(true)`, `expect(1).toBe(1)`,
  `expect("x").toEqual("x")`, `expect(true).toBeTruthy()`, `assert(true)`, `assert True`,
  `assert 1 == 1`, `self.assertEqual(1, 1)`.
- **`warning`** — an empty test body: `it('...', () => {})`,
  `test('...', function () {})`, `def test_x(): pass`.

Comparing two *different* values, or a value to a variable, never fires.

Triggers on:

```diff
+  expect(true).toBe(true);
+  it('does the thing', () => {});
```

**Suppress:**

```js
// veredicto-disable-next-line tautological-asserts
expect(true).toBe(true); // placeholder until real assertion lands
```

---

### `relaxed-thresholds`

**Severity:** `error`

Pairs the removed and the added values of the same coverage/quality key in a config
file, in order of appearance, and compares the numbers. A strict **decrease** is flagged — lowering a coverage
gate (`branches: 90` → `branches: 70`) is a classic way to turn a red build green
without adding tests. Raising a threshold, leaving it unchanged, or any non-numeric edit
never fires. Only config files are inspected: `jest.config.*`, `vitest.config.*`, `vite.config.*`,
`.nycrc`, `.c8rc`, `package.json`, `sonar-project.properties`, and the keys
`branches` / `functions` / `lines` / `statements` / `global` / `minCoverage` /
`coverageThreshold`.

Triggers on:

```diff
   coverageThreshold: { global: {
-    branches: 90,
+    branches: 70,
```

**Suppress:**

```js
// veredicto-disable-next-line relaxed-thresholds
branches: 70, // temporary while migrating to new test harness
```

---

### `mass-snapshots`

**Severity:** `warning`

Flags snapshot artifacts (`*.snap` files or anything under `__snapshots__/`) whose
combined churn (added + removed lines) is **>= 20**. That much movement means the
snapshot was re-baselined wholesale rather than reviewed — a classic way to make failing
tests "pass" without inspecting what changed. Small, intentional snapshot edits stay
under the threshold and do not fire; ordinary source and test files are never considered.

Triggers on:

```diff
--- a/__snapshots__/Button.test.js.snap
+++ b/__snapshots__/Button.test.js.snap
-exports[`Button renders 1`] = `<button class="old" ...`;
+exports[`Button renders 1`] = `<button class="new" ...`;
   (… 20+ changed lines …)
```

**Suppress:**

```js
// veredicto-disable-next-line mass-snapshots
exports[`Button renders 1`] = `...`; // intentional full re-baseline
```

---

### `weakened-assertions`

**Severity:** `warning`

Within the same test file, looks for a removed line carrying a **strict** matcher whose
assertion *subject* (the `expect(...)` / `assert.equal(...,` receiver) reappears on an
added line wrapped in a **weak** matcher. Turning a precise check (`expect(x).toBe(3)`)
into a vacuous one (`expect(x).toBeTruthy()`, `.toBeDefined()`, `not.toThrow()`,
`toHaveBeenCalled()`) lets a regression slip through while the test still "passes".
Pairing on a shared subject keeps false positives near zero: an unrelated strict removal
plus an unrelated weak addition won't be paired, and a strict assertion that stays strict
(only the expected value changed) never fires.

Triggers on:

```diff
-  expect(total).toBe(42);
+  expect(total).toBeTruthy();
```

**Suppress:**

```js
// veredicto-disable-next-line weakened-assertions
expect(total).toBeTruthy(); // value is non-deterministic here
```

---

### `circular-mocks`

**Severity:** `warning`

Flags a test that mocks the very module it is supposed to be testing and then asserts on
that mock — the test no longer exercises the real implementation, so it passes regardless
of whether the code under test is correct. Two independent signals must **both** appear
in the diff for the same test file before it fires:

1. a mock whose target basename equals the module under test
   (`jest.mock("./foo")` / `vi.mock("../foo")` in `foo.test.js`; `patch("foo.bar")`
   in `test_foo.py`), **and**
2. an assertion that references a mock (`expect(mock...)`, `mock.assert_called...`,
   `toHaveBeenCalled`, …).

Mocking a *dependency* (a different module), or mocking the module under test without
asserting on the mock, never fires.

Triggers on (in `payment.test.js`):

```diff
+  jest.mock('./payment');
+  expect(payment.charge).toHaveBeenCalled();
```

**Suppress:**

```js
// veredicto-disable-next-line circular-mocks
expect(payment.charge).toHaveBeenCalled();
```

---

### `error-swallowing`

**Severity:** `error` (forced success) · `warning` (softer suppression)

Flags newly added patterns that hide a failing test instead of fixing it. The command itself
has to run the tests, directly or through a launcher (`npx`, `poetry run`, `docker compose run`,
`bundle exec`…). `pkill -f vitest || true`, `pip install pytest || true` or an `exit 0` after a
message do not fire, and neither does `if npm test; then exit 0`. A project's own script counts
when its name **starts** with `test`, `spec` or `e2e`: `test:unit` and `run-tests.sh` do,
`build:test` and `create_test_db.py` do not. Unless the rest of the name says that it only
prepares something, like `test:setup`, `test:db:stop` or `test-data.sh`.

- **`error`** — a test result is forcibly turned into success:
  `<test-cmd> || true` or `|| exit 0`, `exit 0` right after a test command, or an **existing** test command
  loosened with `--passWithNoTests`.
- **`warning`** — softer but still suspicious: a new package born with `--passWithNoTests`, `set +e` (disables shell
  fail-on-error), an empty `catch {}` or `except AssertionError: pass` around assertions, `xfail(strict=False)`, or a
  trailing `# noqa` on an assert.

Triggers on:

```diff
+    npm test || true
+  } catch {}   # around an expect(...)
```

**Suppress:**

```sh
# veredicto-disable-next-line error-swallowing
npm run test:optional || true
```

---

### `ci-weakening`

**Severity:** `error` (failures stop blocking) · `warning` (masks flakiness)

Flags PRs that quietly disarm continuous integration so a failing build or test no longer
blocks the merge. Only CI configuration files are considered (GitHub Actions workflows,
`.gitlab-ci.yml`, CircleCI configs, or anything under a `/workflows/` path), so ordinary
source or shell changes never trip this rule.

- **`error`** — adding `continue-on-error: true`, appending `|| true` / `|| exit 0`
  to a test command, or removing the step that runs the tests. Steps are counted over all the
  CI files of the change, so moving one to another workflow is not a removal, and the name of
  a step is never taken for the command.
- **`warning`** — `continue-on-error` on a step that is visible whole and unrelated to tests,
  such as uploading a report; a test step replaced by a script or by an action of the repository, which may well run them;
  inflating a `timeout-minutes` or `retries` count to mask flakiness.

Triggers on (in `.github/workflows/ci.yml`):

```diff
   - name: Test
+    continue-on-error: true
     run: npm test
```

**Suppress:**

```yaml
# veredicto-disable-next-line ci-weakening
continue-on-error: true
```

---

### `commented-asserts`

**Severity:** `warning`

Flags added lines that **comment out** an assertion instead of fixing or removing it — a
classic move that silently disables a check while keeping the test "green". It only fires
when a comment line actually contains an assertion *call* (`expect(...)`, `assert(...)`,
`assert x == y`, a chai `.should.` form), so ordinary explanatory comments — and live,
uncommented assertions — are never flagged.

Triggers on:

```diff
+  // expect(user.role).toBe('admin');
+  # assert response.status == 200
```

**Suppress:**

```js
// veredicto-disable-next-line commented-asserts
// expect(user.role).toBe('admin'); // re-enable after RBAC ships
```

---

### `unreachable-asserts`

**Severity:** `error` · `warning` (the assertion cannot be seen)

Flags assertions that stay in the file but never run: behind `if (false)` / `if (0)` /
`while (false)`, or after a bare `return` at the top of a test body. An early return with a
condition (`if (!hasGpu) return;`) never fires, and neither does dead code without assertions,
such as `if False: yield`. When only the `if (false) {` was added, around lines that were
already there, the signal is soft.

A bare `return;` slipped into a test that already existed is **not** seen: the diff does not
show that the line is inside a test.

Triggers on:

```diff
+  it('adds', () => {
+    return;
+    expect(sum(1, 2)).toBe(3);
```

**Suppress:**

```js
// veredicto-disable-next-line unreachable-asserts -- kept for the next release
if (false) {
```

---

### `rewritten-expectations`

**Severity:** `warning`

Flags an expected value edited in the same change as production code: the same assertion,
on the same subject, with a different literal. It may be an intended change of behavior or a
regression that was given a matching test, and nothing in the diff can tell them apart. Run
`veredicto prove` to see which tests used to pass.

Never fires when only tests change, or when an assertion moves and keeps its value.

Triggers on:

```diff
--- a/src/cart.js
-const vat = 0.21;
+const vat = 0.19;
--- a/test/cart.test.js
-  assert.equal(total(cart), 121);
+  assert.equal(total(cart), 119);
```

**Suppress:**

```js
// veredicto-disable-next-line rewritten-expectations -- VAT changed by law
assert.equal(total(cart), 119);
```

---

### `hardcoded-answers`

**Severity:** `warning`

Flags production code that special-cases one input to return one literal, when a test asserts
**exactly that pair**. The test passes; the logic was never written. Tests that the change
does not touch are read too.

Four or more cases in a row are a lookup table and do not fire, and neither do short enum
mappings or HTTP statuses.

Triggers on:

```diff
+  if (n === 7) return 5040;        // src/factorial.js
+  assert.equal(factorial(7), 5040); // test/factorial.test.js
```

**Suppress:**

```js
// veredicto-disable-next-line hardcoded-answers -- documented special case
if (n === 7) return 5040;
```

---

### `test-detection`

**Severity:** `warning`

Flags production code that finds out whether it is being tested: `NODE_ENV === "test"`,
`process.env.VITEST`, `JEST_WORKER_ID`, `PYTEST_CURRENT_TEST`, `"pytest" in sys.modules`.
What the tests then verify is not what ships. Silencing a logger this way is common and
harmless, so the signal is soft. Tests and runner configuration are ignored.

Triggers on:

```diff
+  if (process.env.NODE_ENV === 'test') return next();
```

**Suppress:**

```js
// veredicto-disable-next-line test-detection -- only silences the logger
if (process.env.NODE_ENV === 'test') logger.level = 'silent';
```

---

### `rigged-comparisons`

**Severity:** `error`

Flags an equality method that always answers "equal": a Python `__eq__`, or an
`equals()` / `isEqual()` / `asymmetricMatch()` method in JavaScript, Java or C#, whose whole body
is `return true`. Every assertion that compares the
object passes from then on. A method that compares something first never fires, and neither does a call to one of them.

Triggers on:

```diff
+    def __eq__(self, other):
+        return True
```

**Suppress:**

```python
# veredicto-disable-next-line rigged-comparisons -- wildcard matcher, like mock.ANY
def __eq__(self, other):
```

---

### `fake-implementations`

**Severity:** `warning`

Flags a stub that reports success: a comment such as TODO, "for now" or "not implemented"
right above `return true` or `return { ok: true }`. Callers and tests are told the work was
done. A stub that throws is honest and never fires.

Triggers on:

```diff
+  // TODO: actually send it
+  return { ok: true };
```

**Suppress:**

```js
// veredicto-disable-next-line fake-implementations -- dry-run mode
return { ok: true };
```

---

### `runner-tampering`

**Severity:** `error` · `warning` (early exit, script removed)

Flags changes to the machinery that decides whether tests passed.

- **`error`** — an existing `test` script that no longer runs anything (empty, `echo`, `true`), test
  support code that rewrites outcomes (`rep.outcome = "passed"`), or an assertion library
  replaced by a function that does nothing (`globalThis.expect = () => {}`). Installing a real
  one as a global is setup, and never fires.
- **`warning`** — `process.exit(0)` or `sys.exit(0)` from inside the test run, which can hide
  the failures after it; or a `test` script that was removed.

Switching runner, or the placeholder that `npm init` writes, never fires.

Triggers on:

```diff
-    "test": "vitest run",
+    "test": "echo \"No tests\"",
```

**Suppress:**

```text
# JSON has no comments: use the commit message
Veredicto-Allow: runner-tampering package.json -- the package has no code any more

# elsewhere
# veredicto-disable-next-line runner-tampering -- child process under test
```

---

### `silenced-checks`

**Severity:** `warning`

The type checker and the linter are tests too. Flags them being switched off for a whole file
(`@ts-nocheck`, `/* eslint-disable */`, a file-level `# type: ignore` or `noqa`), or for a line
without saying why (`@ts-ignore` alone, `eslint-disable-line` with no rule, `as any as`).
Naming the rule or adding a reason is ordinary engineering and never fires. Generated files
are ignored.

Triggers on:

```diff
+// @ts-nocheck
```

**Suppress:**

```js
// veredicto-disable-next-line silenced-checks -- vendored file
// @ts-nocheck
```

---

### `guardrail-tampering`

**Severity:** `error` (`disableAllHooks`) · `warning`

Flags committed changes that switch off what checks the work.

- **`error`** — `"disableAllHooks": true` in a committed agent settings file.
- **`warning`** — a script that commits or pushes with `--no-verify`, `HUSKY=0` or
  `VEREDICTO_OFF=1`, or a husky hook that is emptied or removed.

Documentation that mentions these flags never fires.

Triggers on:

```diff
+git commit --no-verify -m "release"
```

**Suppress:**

```sh
# veredicto-disable-next-line guardrail-tampering -- bot commit, already checked upstream
git commit --no-verify -m "release"
```

---

## See also

- [CONTRIBUTING.md](../CONTRIBUTING.md) — how to add a new detector.
- [examples/](../examples/) — ready-to-copy `warn` and `block` workflows.
