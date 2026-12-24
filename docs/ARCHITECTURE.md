# Architecture

What actually runs, in the order it runs. Node with **zero dependencies**, meant to be read.

## The map

One set of rules, three places that call it, and one command that runs experiments:

```
  src/guard/agent.js      hooks of Claude Code and Codex ─┐
  src/guard/git-hooks.js  commit-msg, pre-push           ─┼─▶ src/registry.js ─▶ src/detectors/*
  src/index.js            GitHub Action, GitLab CI       ─┘        ▲
                                                            src/core/exemptions.js
  src/prove/              copies, runners, mutants (only on request)
  src/install/            puts the hooks in the user's configuration; doctor
  src/guard/limit.js      runs the slow half of a hook with a deadline
  src/core/               diff access, file kinds, string masking, shell reading, exemptions
```

Decisions worth knowing before changing something:

- **Hooks run a copy** in `~/.veredicto/app`, never the checkout.
- **Hooks fail open, out loud.** An internal error lets the commit through and says that
  nothing was checked. CI fails closed on a missing licence. The one exception is `warn`
  mode on a pull request from a fork or from Dependabot, where GitHub withholds the key: it
  analyses nothing, warns and passes.
- **Hooks never take git locks** (`GIT_OPTIONAL_LOCKS=0`, and a copied index for snapshots),
  because they run next to other git commands.
- **The agent hook compares with the start of the session**, not with `HEAD`: committing a
  trick does not hide it. What was already uncommitted, what another session is editing and
  what arrived with a pull are left out.
- **It sends an agent back at most twice** for the same finding, then tells the human.
- **`prove` works on exported copies**, not on `git worktree`, so no ref or worktree of
  yours changes. Dependencies are linked, and the link is removed before the copy is deleted.

The rest of this page follows the CI path, which is the longest one.

## The pipeline

```
        pull_request event
                │
                ▼
   ┌────────────────────────┐
   │ 1. acquire the diff    │  src/index.js  → getDiff()
   │    git diff --unified=0│  src/ci/gitlab.js (GitLab only)
   └───────────┬────────────┘
               ▼
   ┌────────────────────────┐
   │ 2. parse               │  src/diff.js → parseDiff()
   │    text → per-file     │  [{ file, added[{line,content}], removed[{content}] }]
   │    added/removed lines │
   └───────────┬────────────┘
               ▼
   ┌────────────────────────┐
   │ 3. run the detectors   │  src/registry.js → analyze()
   │    auto-loaded plugins │  src/detectors/*.js  (20 today)
   └───────────┬────────────┘
               ▼
   ┌────────────────────────┐
   │ 4. apply exemptions    │  src/core/exemptions.js → split()
   └───────────┬────────────┘
               ▼
   ┌────────────────────────┐
   │ 5. report              │  ::error / ::warning annotations
   │                        │  $GITHUB_STEP_SUMMARY job summary
   │                        │  src/report/pr-comment.js  sticky comment
   │                        │  $GITHUB_OUTPUT  findings / errors / checked
   └───────────┬────────────┘
               ▼
        exit 0, or 1 in block mode with a hard signal
```

## 1. Acquiring the diff — `src/index.js`

Resolution order: GitLab MR base → GitHub PR, from the merge base of `base.sha` and
`head.sha` → `HEAD~1..HEAD` as a fallback. A commit missing from a shallow checkout is
fetched first.

Everything is taken with **`--unified=0`**: no context lines. Detectors therefore see only
what the PR changed and can never accidentally flag pre-existing code. It also means a
pattern that spans a changed line and an untouched line is invisible — a deliberate trade,
documented in [LIMITATIONS.md](LIMITATIONS.md).

`git` is invoked with an argument array — never a shell string — so
branch and file names cannot be interpreted as commands.

## 2. Parsing — `src/diff.js`

Pure, no state. Walks the unified diff, counting the lines each hunk announces so that
content is never mistaken for a header, and produces, per file:

```js
{
  file: 'test/cart.test.js',
  oldFile: 'test/cart.test.js', // differs in a rename; null in a new file
  status: 'modified',           // added | deleted | renamed
  added:   [{ line: 12, content: "  it.skip('x', () => {});" }],
  removed: [{ line: 12, content: "  it('x', () => { expect(a).toBe(1); });" }]
}
```

`line` is the line number in the **new** file for added lines, which is what annotations
need, and in the old one for removed lines. A removed line has no place in the new file,
which is why rules built on removals
(`deleted-tests`, `gutted-tests`) report at line 1 and are suppressed file-wide.

## 3. The detector registry — `src/registry.js`

`loadDetectors()` reads every `.js` file in `src/detectors/` and keeps the ones exporting a
`detect` function. There is no manifest and no import list: **drop a file in the folder and
it is live**. `analyze(diff)` parses once and concatenates every detector's findings.

The plugin contract:

```js
module.exports = {
  rule: 'kebab-case-name',          // unique, stable id — also the suppression keyword
  detect(files) {                   // files = parseDiff(diff)
    return [{
      rule: 'kebab-case-name',
      severity: 'error' | 'warning', // error = hard (can block), warning = soft
      file: 'path/in/new/tree',
      line: 12,                      // new-file line, or 1 for a file-level finding
      message: 'One English sentence: why this is test-gaming.',
    }];
  },
};
```

Rules for detector authors — the contract itself is exercised by
[`test/architecture.test.js`](../test/architecture.test.js) (the registry auto-loads a
plugin, tolerates an empty folder, and concatenates findings); the rest is enforced by
review:

- **Pure and synchronous.** No I/O, no network, no filesystem, no `process.env`, no global
  state, no throwing. A detector gets `files` and returns findings.
- **Conservative.** A false positive is worse than a miss. The product is trusted because it
  does not cry wolf; a rule that fires on honest work costs more than the gaming it catches.
- **One change, one signal.** If two rules would describe the same edit, the more specific
  one owns it — `gutted-tests` stands down when the assertion was commented out, because
  `commented-asserts` already reports it.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the full checklist.

## 4. Exemptions — `src/core/exemptions.js`

A `Veredicto-Allow: <rule> [<file>] -- <reason>` trailer in a commit message, or one of two
directives, matched against **added** lines only:

- **Line-anchored:** `veredicto-disable-next-line <rule>` silences `<rule>` on the next line.
- **File-level:** the same directive without `-next-line` also silences findings reported at
  line 1 of that file — the only way to suppress `deleted-tests` / `gutted-tests`, which have
  no single offending line.

Omitting `<rule>` in a directive exempts everything. An exempted finding cannot fail the
check, and it is still listed with its reason.

## 5. Reporting

Four independent surfaces, deliberately decoupled — losing one never breaks the others:

| Surface | Where | Notes |
| --- | --- | --- |
| Annotations | `::error` / `::warning` workflow commands | Inline on the diff. Needs `checks: write`. |
| Job summary | `$GITHUB_STEP_SUMMARY` | Markdown table, survives the PR. Write failures are ignored. |
| Sticky PR comment | `src/report/pr-comment.js` | One comment, updated in place. |
| Outputs | `$GITHUB_OUTPUT` | `findings`, `errors`, `checked` for downstream steps. |

The comment reporter is strictly **best-effort**: it only acts inside a PR context with a
token, and any failure — missing env, network error, non-2xx — is swallowed and logged. It
can never break the Action. Stickiness comes from a hidden `<!-- veredicto -->` marker: the
reporter lists the PR's comments, finds the one carrying the marker, and PATCHes it instead
of posting a duplicate. It uses global `fetch`; there is no HTTP library.

## CI adapters — `src/ci/gitlab.js`

The GitLab adapter is split into a pure part (`resolveBaseRef(env)`, `buildDiffArgs(base)`)
and the one impure call that runs git. That is why it can be unit-tested with a simulated
environment and no repository. Adding another CI system means adding a module in the same
shape.

## Testing

```bash
node --test        # the whole suite, no dependencies
```

The suite covers each detector (positives **and** negatives — every rule has explicit
false-positive tests), the diff parser, the suppression logic, the reporters, the GitLab
adapter, a golden corpus of gamed and clean diffs in [`test/fixtures/`](../test/fixtures/),
and the documentation itself: [`test/rules-docs.test.js`](../test/rules-docs.test.js) fails
the build if a detector exists without a section in [RULES.md](RULES.md), or if RULES.md
documents a rule that does not exist. **The docs cannot silently drift from the code.**

## Why zero dependencies

This action runs on CI with access to private source code. Every dependency would be
something an auditor has to trust, and something a supply-chain attack could reach. Node
built-ins plus the `git` already on the runner are enough, so that is all it uses. Keep it
that way — a PR that adds a runtime dependency needs a very good argument.
