---
name: build
description: Build one factory spec (docs/specs/issue-<n>-<slug>.md) task by task, with a test for every unit or component row of its QA matrix, and open a draft pull request. Use when the factory's Builder takes a card, or when the user asks to build a factory spec.
---

# Build a spec

The spec in `docs/specs/<change>.md` is your contract. Build what it says, and only that. Others judge whether it is done: the Reviewer reads the code against the spec, then the Verifier proves each case.

## 1. Read the spec, then the code it names

Read the whole spec: why, boundaries, acceptance criteria, code map, tasks, QA matrix and verification. Then read every file in its code map, and the project's CLAUDE.md or AGENTS.md. Never change the spec's why, boundaries, acceptance criteria or QA matrix. Those belong to the plan.

## 2. Build one task at a time

- Do the tasks in order. When one is done, tick its box in the spec (`- [x]`) and commit the code with it: `feat(<change>): <task>`.
- Every QA matrix row whose check is `unit` or `component` is a test you write. Name the test after the row's id, for example `H1 shows all three sections`, so the Verifier can find it.
- When a test disagrees with the spec, fix the code. Never bend the expectation to match the code. If the row itself is unclear, stop and ask (see step 4).
- Match the code around you: its patterns, naming and helpers. Don't add an abstraction the spec didn't call for.

## 3. Test only what you changed

- While building, run only the tests for the files you changed, plus the typecheck. Most runners have a way to do this, for example `vitest related --run <files>`, `jest --findRelatedTests <files>` or `pytest <paths>`.
- Run the spec's verification commands and the project's verify commands once, at the end.
- Don't rerun a suite that already passed on the same code.
- Never run e2e or coverage, and never start the dev server or open the app in a browser. The Verifier and CI do that.

## 4. Stop instead of guessing

Stop when:

- the spec doesn't settle something users would see, or something the data would feel (ambiguity)
- two sources disagree (contradiction)
- the only way forward accepts a security, privacy, data-loss, cost or irreversible risk (risk)
- the work needs more than the spec allows (scope)

To stop:

1. Commit what you have as `wip(<change>): <what>` and push it.
2. Ask one question per open point, with lettered options and the one you recommend.

Small choices are yours: a name, a helper, a file layout. Make them and list them in the PR description.

## 5. Open the draft PR

Push the branch and open a draft PR with `gh pr create --draft`:

- **Title:** a conventional title, for example `feat(<change>): …` or `fix(…)`.
- **Body:** what changed, the small choices you made, each verify command with its result, and `Closes #<n>`.

## Fixing

When review or verify sends items back, fix only those. Then rerun the checks they touch, run the verify commands once, commit, and push to the same branch.
