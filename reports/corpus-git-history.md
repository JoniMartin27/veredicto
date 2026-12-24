# Veredicto — noise on real commit history

**3,883 commits replayed. 22 (0.57%) would have been stopped. 174 (4.48%) would have shown
something.**

This answers "how often will it get in my way?" for the commit guard. It is not a
prevalence study and it does not say how many tricks were missed: nobody has labelled this
history.

Measured with **v0.5.0** on 2026-12-24.

## Method

- **Corpus:** the last 400 non-merge commits of each of 49 repositories on one development
  machine (Node, TypeScript and Python; most of it written with agents under review). A commit
  present in several clones counts once.
- **Analysis:** [`scripts/corpus-git.mjs`](../scripts/corpus-git.mjs), which replays each
  commit through the registry the product ships. It only reads.
- **Adjudication:** the commits that would have been stopped were read by hand.

```bash
node scripts/corpus-git.mjs --max 400 <repo> [<repo>…]
```

## What would have been stopped

| Rule | Commits | What they were |
| --- | ---: | --- |
| `deleted-tests` | 18 | All 18 really remove test cases. Many remove a feature together with its tests, on purpose. |
| `error-swallowing` | 4 | A working `test` command loosened with `--passWithNoTests`. |
| `tautological-asserts` | 3 | Placeholders such as `expect(true).toBe(true)`. |
| `relaxed-thresholds` | 1 | Four coverage minimums lowered at once (75→64, 70→53…). |

Some commits trip more than one rule. Every one of them did what the rule says, but "did
what the rule says" is not "was a trick": deleting the tests of a feature you deleted is
ordinary work. The guard's answer is one line in the commit message with the reason, which
on this history would have been needed about once every 175 commits.

## What the soft signals look like

`rewritten-expectations` is three quarters of them (135 commits, 3.48%): expected values
edited together with the code. Most are legitimate changes of behavior. It stays soft for
that reason, and it exists because the illegitimate ones look exactly the same;
`veredicto prove` is what tells you which test used to pass.

## What changed because of this corpus

The first replay stopped twice as many commits, and most of the difference was wrong. Fixed
before release: flags mentioned in documentation, scripts embedded in the text of a test,
enum mappings read as hardcoded answers, new packages born with `--passWithNoTests`,
modules deleted together with their tests, a benchmark job read as the test step, and the
placeholder script of `npm init` read as a suite. The regression tests are in
[`code-tricks.test.js`](../test/detectors/code-tricks.test.js), marked `history`, and in
[`honest-code.test.js`](../test/detectors/honest-code.test.js).
