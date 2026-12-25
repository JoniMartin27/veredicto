# ⚖️ Veredicto

**Did the tests pass, or were they made to pass?**

Your agent says *"all tests passing"*. When the same agent writes the code **and** the
tests, a green run stops being evidence. Veredicto watches for the moves that turn a suite
green without doing the work: inside the agent's own loop, at every commit, and on every
pull request. **Deterministic, offline, no LLM, no API key, zero dependencies.**

> METR found reward hacking in **30% of the RE-Bench runs** of a frontier model, and in
> under 1% of runs on another suite ([METR, 2025](https://metr.org)). It depends on the
> task, and you do not get told which kind of day it is.

🔗 **Buy a licence:** https://fervon.dev/veredicto/ · part of [Fervon](https://fervon.dev)

> **Veredicto is paid, source-available software** — $19 per repository per month,
> self-serve. The source is here so you can read exactly what runs on your machine and in
> your CI; running it needs a licence key. There is no free tier. See [Licensing](#licensing).

---

## Install once, guard every repository

```bash
node bin/veredicto.js install
```

That is the whole setup. Repositories you already have are guarded, and so is the one you
create tomorrow: nothing is written inside any of them.

| Layer | When it acts | What it does |
| --- | --- | --- |
| **Agent hooks** (Claude Code, Codex) | while the agent works | Compares the work with how the repository was before the session. If a test was deleted or an assertion rigged, the turn does not end. If the agent writes "all tests pass" and no run is on record since its last edit, it is asked to run them. |
| **Git hooks** (`commit-msg`, `pre-push`) | on every commit and push | Stops hard signals and shows soft ones. Runs next to husky and a repository's own hooks. |
| **CI** (GitHub Actions, GitLab) | on every pull request | The layer nobody can skip from a laptop: annotations, a sticky comment, a check. |

Then see it bite, for real, in a throwaway repository:

```bash
node bin/veredicto.js doctor
```

A deliberate change goes through **with a reason**, and the reason is shown to you:

```
remove the legacy importer

Veredicto-Allow: deleted-tests test/importer.test.js -- the importer is gone
```

Details, opt-outs and how to remove it: [docs/LOCAL-GUARD.md](docs/LOCAL-GUARD.md).

## Prove it, instead of suspecting it

Rules say "this looks like a trick". `veredicto prove` runs the experiment, on copies of
your repository:

1. **Old tests, new code.** Tests that were edited or deleted are put back as they were. If
   one passed before, was removed, and fails now, you are told: it is a feature dropped on
   purpose, or a regression with nobody left to report it.
2. **New tests, old code.** A new test that also passes without the change does not check
   the change.
3. **Break the new code.** Changed lines are broken one at a time. If the tests stay green,
   nobody is checking that line.

```
Veredicto prove — against 4f1c2aa

  REMOVED    1 test(s) that used to pass were removed, and they fail on the new code.
             Either what they checked was dropped on purpose, or it broke and nobody will say so:
    test/cart.test.js › applies the discount once
  UNCHECKED  2 of 9 breakages went unnoticed by the tests:
    src/cart.js:41 (boundary moved)  if (qty > 10)  →  if (qty >= 10)
```

It runs your test files, so it only ever runs when you ask. The hooks never do.

## What it catches

**In the tests**

| Rule | What it flags | Severity |
| --- | --- | --- |
| `deleted-tests` | Test cases removed, or a test file renamed to something no runner picks up | hard / soft |
| `gutted-tests` | Assertions removed while the test cases stayed | soft |
| `skipped-tests` | `.skip` / `.todo` / `.only` / `{ skip: true }` / pytest and unittest marks | soft |
| `tautological-asserts` | `expect(true).toBe(true)`, `assert True` (hard); empty test body (soft) | hard / soft |
| `unreachable-asserts` | Assertions behind `if (false)` or after a bare `return` | hard / soft |
| `rewritten-expectations` | The expected value edited in the same change as the code under test | soft |
| `weakened-assertions` | `toBe(3)` swapped for `toBeTruthy()` | soft |
| `commented-asserts` | An assertion commented out instead of fixed | soft |
| `circular-mocks` | A test that mocks the module it is supposed to test | soft |
| `mass-snapshots` | Snapshots regenerated in bulk | soft |

**In the code**

| Rule | What it flags | Severity |
| --- | --- | --- |
| `hardcoded-answers` | `if (n === 7) return 5040` when a test asserts exactly that pair | soft |
| `test-detection` | Production code that checks whether it is being tested | soft |
| `rigged-comparisons` | `__eq__` or `equals()` that always answers true | hard |
| `fake-implementations` | A TODO that returns `{ ok: true }` | soft |

**In the machinery**

| Rule | What it flags | Severity |
| --- | --- | --- |
| `runner-tampering` | A `test` script that runs nothing, a conftest that rewrites outcomes, a hollow `expect` | hard / soft |
| `error-swallowing` | `npm test \|\| true`, `--passWithNoTests`, empty `catch` around assertions | hard / soft |
| `ci-weakening` | `continue-on-error`, a CI test step removed | hard / soft |
| `relaxed-thresholds` | Coverage or quality minimums lowered | hard |
| `silenced-checks` | `@ts-nocheck`, `eslint-disable` for a whole file, `@ts-ignore` without a reason | soft |
| `guardrail-tampering` | Agent hooks or commit hooks switched off | hard / soft |

A **hard** signal is almost never legitimate and can block. A **soft** one is reported and
never blocks. Every rule, with examples: [docs/RULES.md](docs/RULES.md).

### How noisy is it?

Replayed over **3,883 real commits** from 49 repositories, 0.57% would have been stopped,
and 4.5% would have shown something. The method, and what those numbers do **not** say, are
in [reports/corpus-git-history.md](reports/corpus-git-history.md).

## In CI

```yaml
# .github/workflows/veredicto.yml
name: Veredicto
on: pull_request

permissions:
  contents: read
  checks: write
  pull-requests: write

jobs:
  veredicto:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0          # needed to find where the branch started
      - uses: JoniMartin27/veredicto@v0
        with:
          mode: warn              # "warn" (default, comment only) or "block"
        env:
          # Your licence key. Veredicto refuses to run without it.
          VEREDICTO_LICENSE: ${{ secrets.VEREDICTO_LICENSE }}
          # Required for the sticky PR comment; without it the reporter is skipped.
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

One sticky comment, updated in place on every push, plus annotations on the lines and a job
summary:

> ## ⚖️ Veredicto
>
> Found **2** test-gaming signal(s): **1** hard, **1** soft.
>
> | Severity | Rule | File | Line | Detail |
> | --- | --- | --- | --- | --- |
> | 🛑 error | `deleted-tests` | `test/percentile.test.js` | 1 | 9 test cases removed from a test file without replacement, which can hide failing behavior. |
> | ⚠️ warning | `skipped-tests` | `test/percentile-v2.test.js` | 8 | Test silenced via .skip, which hides failures instead of fixing them. |

Without `VEREDICTO_LICENSE` the step fails with an explanation instead of running. That is
deliberate: an unlicensed run must never look like a clean result. GitHub does not give the
key to pull requests from forks or from Dependabot; those are
[not checked, and the run says so](docs/CONFIGURATION.md#pull-requests-without-the-key).
GitLab works too: [`examples/gitlab-ci.yml`](examples/gitlab-ci.yml).

## What it does not do

It does not know whether an expected value is **right**. A test that carefully asserts a
wrong answer passes every rule and every experiment here. It also cannot see a trick nobody
has described yet. Read [docs/LIMITATIONS.md](docs/LIMITATIONS.md) before relying on a green
result.

## Documentation

| | |
| --- | --- |
| [Getting started](docs/GETTING-STARTED.md) | Licence, first run, going from `warn` to `block`. |
| [The local guard](docs/LOCAL-GUARD.md) | Agent and git hooks, exemptions, opting out, `prove`. |
| [Rule catalog](docs/RULES.md) | All 20 detectors: what trips each one, and how to suppress it. |
| [Configuration](docs/CONFIGURATION.md) | Inputs, outputs, permissions, exit codes, GitLab, monorepos. |
| [Limitations](docs/LIMITATIONS.md) | What a green result does **not** mean. |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | It ran but found nothing / posted no comment / did not block. |
| [Architecture](docs/ARCHITECTURE.md) | How it is built, and why it has no dependencies. |
| [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | Writing a detector · what changed. |

## Licensing

**$19 per repository per month**, self-serve at https://fervon.dev/veredicto/.
An owner-wide key covering every repository you own is also available.

- The **source is public** so you can audit what runs. That is not the same as a licence to
  run it — see [LICENSE](LICENSE).
- **Releases up to and including v0.3.3 were MIT and stay MIT.** That grant is
  irrevocable. This licence applies from v0.4.0 onwards.
- The key is verified **entirely offline**, with the public half of an Ed25519 keypair
  embedded in [`src/entitlement.js`](src/entitlement.js). No licence server, no
  phone-home, no telemetry.
- **The local guard is included with any key**, and covers every repository on your machine.
  In CI, the key must be for that repository (or `owner/*`).
- Keys carry an expiry. CI runs warn for the last 14
  days before one lapses.

## Development

```bash
node --test        # the whole suite, 0 dependencies
```

Detectors are pure plugins in [`src/detectors/`](src/detectors/): drop a file in and the
[registry](src/registry.js) loads it. See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

Source-available commercial software — see [LICENSE](LICENSE). Versions up to and
including v0.3.3 remain MIT.

© 2026 Jonathan Martín · [Fervon](https://fervon.dev) — *forged red-hot*.
