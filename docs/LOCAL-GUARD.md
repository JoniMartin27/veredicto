# The local guard

CI finds a gamed test after the agent has already said "done". The local guard finds it
while the agent can still fix it, in every repository of the machine, including the ones
that do not exist yet.

## Install

Requirements: Node 20+, and **git 2.54+** for the commit guard (older versions ignore hooks
declared in configuration; `doctor` tells you).

```bash
node bin/veredicto.js install     # needs VEREDICTO_LICENSE in the environment: any valid key
node bin/veredicto.js doctor      # plays the cheat in a throwaway repository
node bin/veredicto.js repos ~/code   # asks git what would really run in each one
```

The guard is included with any licence key, whichever repository the key was issued for.

### What it touches

Nothing inside your repositories. Four places in your user profile:

| Where | What |
| --- | --- |
| `~/.veredicto/app` | A copy of the program. Hooks run the copy, so a half-finished checkout cannot break your commits. Run `install` again to update it. |
| `~/.gitconfig` | `hook.veredicto-commit.*` and `hook.veredicto-push.*`. These run **next to** a repository's own hooks and husky, unlike a global `core.hooksPath`, which replaces them. |
| `~/.claude/settings.json` | Hooks for Claude Code, if you have it. |
| `~/.codex/hooks.json` | Hooks for Codex, if you have it. **Codex runs a new hook only after you approve it with `/hooks`.** |

The first time a settings file is changed, the original is kept beside it as
`*.before-veredicto`. `node bin/veredicto.js uninstall` removes the entries and leaves
everybody else's alone.

## What happens while an agent works

- **On the first action in a repository**, its state is noted: `HEAD`, plus whatever was
  uncommitted. Work that was already there is not the agent's, and is not blamed on it.
- **Stepping around the guard is denied**: `git commit --no-verify`, switching the hooks
  off, editing the installed copy. You can still do all of that from your own terminal.
- **When the agent finishes its turn**, its work is compared with that state, committed or
  not. A hard signal sends it back with the reason, twice at most for each rule and file.
  After that you are told instead.
- **"All tests pass" is checked against the record.** If code was edited and no test run
  followed, or the last one failed, the agent is asked to run them or to say what was not
  run. Once per edit.

### What a session answers for

Only for what it is on record as having done: files it changed with an editing tool, paths
named in a command that changes files (`rm`, `git rm`, `mv`, `sed -i`, `>`), and commits it
made. Several sessions, and you, can share a checkout: what the others do is not blamed on
it, and neither is what arrives with a `git pull`. Naming a folder (`rm -rf test`) covers what
is in it, except the files another session is on record for.

If something changed while it worked and nobody is on record doing it, such as a script that
deleted a test, **you** are told and the agent is not stopped. The commit guard still looks at
it, whoever did it.

**No hook ever runs your tests.** A suite can send mail or touch a real database, and that
is not a hook's decision.

## What happens on commit and push

`commit-msg` checks what is staged; `pre-push` checks the whole range again. Hard signals
stop it, soft ones are printed. Merges, rebases and cherry-picks are not judged again.

If Veredicto itself fails, is missing, or takes longer than 30 seconds (60 for a push), the
commit goes through and a line on stderr says that nothing was checked. A broken guard must not stop your work, and must not pass for a clean result.

## Deliberate changes

Give the reason. It is always printed, never silent.

In the commit message, for anything (and the only option for a deleted file):

```
Veredicto-Allow: <rule> [<file>] -- <reason>
```

Or next to the line:

```js
// veredicto-disable-next-line skipped-tests -- flaky on CI, tracked in #123
```

A trailer without a reason is ignored.

## Turning it down, or off

For the developer, from their own terminal:

```bash
git config veredicto.mode warn    # this repository: report, never stop
git config veredicto.mode off     # this repository: nothing
```

`VEREDICTO_OFF=1` disables it for one command.

## `check` and `prove`

```bash
node bin/veredicto.js check              # uncommitted work
node bin/veredicto.js check main..HEAD   # a branch, from where it started
node bin/veredicto.js check --all        # every tracked file, not only what changed
node bin/veredicto.js prove              # this branch and the uncommitted work
node bin/veredicto.js prove HEAD~3 --budget 300 --mutants 40
```

`prove` checks out copies in the temporary folder, links your installed dependencies, and
runs the affected test files there. Your working tree, index, branches and worktrees are
not touched. It understands vitest, jest, `node --test` and pytest.

Because it executes tests, everything your tests normally do, they do. If they need a
database, they will look for it.

| Verdict | Meaning | Exit code |
| --- | --- | --- |
| `REMOVED` | A test that passed was removed, and it fails on the new code. Dropped on purpose, or broken? A `Veredicto-Allow: deleted-tests` trailer with the reason answers it | 1 |
| `CHANGED` | A test was rewritten or skipped; its previous version fails now. Intended? | 0 |
| `BLIND` | A new test passes with or without the change | 0 |
| `UNCHECKED` | A line was broken and no test noticed | 0 |
| `UNTESTED` | No test loads the file | 0 |

`BLIND` is normal for tests that document behavior you did not change. It is worth a look
when the test is supposed to cover the fix.

## What the local guard does not cover

- Agents running elsewhere: cloud sessions and other machines do not read your user
  configuration. The CI layer is for those.
- You. `--no-verify` works from your terminal, as it should.
- A commit made by a tool that does not run hooks, such as the GitHub web editor.
