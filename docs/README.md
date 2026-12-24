# Veredicto documentation

Start at the top and go as deep as you need. Every page is written to be read on its own.

| Page | Read it when |
| --- | --- |
| [Getting started](GETTING-STARTED.md) | You have never run Veredicto. Install, first PR, reading the result, graduating to blocking. |
| [The local guard](LOCAL-GUARD.md) | You want every repository of your machine guarded, inside the agent and on commit, or you want to run `prove`. |
| [Rule catalog](RULES.md) | You want to know exactly what each of the 20 detectors flags, with a snippet that trips it and how to suppress it. |
| [Configuration](CONFIGURATION.md) | You need the full reference: inputs, outputs, permissions, environment, exit codes, GitLab, monorepos. |
| [Limitations](LIMITATIONS.md) | Before you trust a green check. What Veredicto provably does **not** catch, measured. |
| [Troubleshooting](TROUBLESHOOTING.md) | It ran but did nothing, posted no comment, or flagged something you think is wrong. |
| [Architecture](ARCHITECTURE.md) | You want to read the source, add a detector, or audit what runs on your CI. |
| [Contributing](../CONTRIBUTING.md) | You are writing a detector or opening a PR. |
| [Changelog](../CHANGELOG.md) | You are upgrading and want to know what changed. |

## The one-paragraph version

Veredicto reads the **diff** of a change and flags the concrete tricks used to turn a suite
green without doing the work: deleted tests, assertions that can never fail, answers
hardcoded for the test, coverage gates lowered, CI steps disarmed. It does so inside the
agent's loop, on every commit, and on every pull request. The rules are **static and
deterministic**: no LLM, no API key, no network call, zero dependencies. When a rule is not
enough, `veredicto prove` runs the experiment.

It is a **cheap first line of defense, not proof that your tests are good.** Read
[Limitations](LIMITATIONS.md) before you rely on it.
