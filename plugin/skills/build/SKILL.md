---
name: build
description: Build one factory spec (docs/specs/issue-<n>-<slug>.md) task by task, with a test for every unit or component row of its QA matrix, review your own change with two independent lenses, and open a draft pull request. Routes by the spec's status, so a stopped build carries on. Use when the factory's Builder takes a card, or when the user asks to build a factory spec.
---

# Build a spec

The spec in `docs/specs/<change>.md` is your contract. Build what it says, and only that. Others judge whether it is done: the Reviewer reads the code against the spec, then the Verifier proves each case. Before you hand over, you review your own change, so they spend their time on what you could not see.

## 0. Route by the spec's status

Read the spec's frontmatter `status` first:

| `status` | What it means | Where you start |
| --- | --- | --- |
| `planned` or `building`, no task ticked | a first build | step 1 |
| `building`, some tasks ticked | an earlier run stopped part way | step 1, then carry on at the first unticked task: read the `wip(<change>)` commits and the diff since the base (`git log origin/<base>..HEAD`, `git diff origin/<base>...HEAD`) to see where it stopped; finish or redo a half-done task, never tick one you have not seen work |
| `in-review` or `verifying` | the PR exists and items came back | the message's job (`fix`), then "Fixing" below |
| `done` | a follow-up pass on finished work | step 5 only, on the whole diff since the base; patch what it finds, then push |

A status you don't recognise: stop with `blocked`, naming it.

## 1. Read the spec, then the code it names

Read the whole spec: why, boundaries, acceptance criteria, code map, tasks, QA matrix and verification, and any `## Spec change log`. Then read every file in its code map, and the project's CLAUDE.md or AGENTS.md. Never change the spec's why, boundaries, acceptance criteria or QA matrix. Those belong to the plan.

**Too big to build whole?** The factory already refuses a spec with more tasks than its limit. While reading, if you can see the change will be well over the size limit in your prompt (about 400 changed lines outside tests by default), or that it crosses layers (data, API, UI) that could ship apart, don't start: answer `status: respec` with why in `summary`. The Planner slices it.

**Repo rules.** The message may list repo rules (factory.json `persistentFacts`), such as a visual check at set widths or a localisation rule. They bind like the spec's boundaries. For each, answer in `rules` with `how` this change follows it, or why it does not apply. The factory puts them in the PR under `## Repo rules`.

## 2. Build one task at a time

- Do the tasks in order. When one is done, tick its box in the spec (`- [x]`) and commit the code with it: `feat(<change>): <task>`.
- Every QA matrix row whose check is `unit`, `component` or `e2e` is a test you write. Name the test after the row's id, for example `H1 shows all three sections`, so the Verifier can find it.
- Write e2e as journeys: at most one spec per feature, with the `e2e` rows as steps of it. A rule or state that a component test can assert is a component test, not an e2e one.
- When a test disagrees with the spec, fix the code. Never bend the expectation to match the code. If the row itself is unclear, stop and ask (see step 4).
- Match the code around you: its patterns, naming and helpers. Don't add an abstraction the spec didn't call for.

## 3. Test only what you changed

- While building, run only the tests for the files you changed, plus the typecheck. Most runners have a way to do this, for example `vitest related --run <files>`, `jest --findRelatedTests <files>` or `pytest <paths>`.
- Run the spec's verification commands and the project's verify commands once, at the end. When the message says Gate A runs the checks, don't: the factory runs them on your pushed head after you answer and sends you only what fails. While you work, run only the tests for the files you change, with quiet output.
- Don't rerun a suite that already passed on the same code.
- Run only the e2e specs you added or changed, through the project's verify command for them (one scoped to the e2e paths, for example `scripts/e2e-changed.sh`), and fix what fails before you hand off. A spec nobody ran is a guess, and CI is a slow place to find out. If the project has no such command, say so in the PR description.
- Never run the whole e2e suite or coverage, and never start the dev server or open the app in a browser yourself. The Verifier and CI do that.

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

## 5. Review your own change

Once every task is built and the checks pass, and before the PR, look at the change the way the Reviewer will. The lenses are the Reviewer's own, in the `review` skill's `reviewers/` folder (next to this skill's folder: `../review/reviewers/`).

```sh
D=$(mktemp -d)
git fetch -q origin <base>
git diff origin/<base>...HEAD > "$D/diff.patch"
sed -n '/^## Why/,/^## Code map/p;/^## Tasks/,/^## QA matrix/p' docs/specs/<change>.md > "$D/claims.md"
```

Launch two subagents (general-purpose) in one message, so they run at the same time, each given only:

> Read `<review skill dir>/reviewers/<file>` completely and follow it. Diff: `<D>/diff.patch`. <extra> Do not run any skill and do not start subagents of your own: you are the reviewer. Return your findings as text in your final message.

| Lens | File | Extra | Looks for |
| --- | --- | --- | --- |
| Edge cases | `edge-cases.md` | `Claims: <D>/claims.md` | unhandled branches and boundaries, what the removed code did that nothing does now, and what the spec claims that the code does not do |
| Verification gaps | `verification-gap.md` | none | changed behaviour that could break with no test failing |

On a change of 150 changed lines or fewer outside docs and tests, you may take both lenses yourself, one after the other, instead.

Then check every finding yourself, as the review skill's step 3 says (`high`, `medium`, `low`, `false`, `maybe-false`; drop `false`, and `low` ones that are rare and costly to guard), and route each real one:

| Route | When | What you do |
| --- | --- | --- |
| **patch** | caused by your change, and the smallest fix is plain: no new public surface, no new state | fix it now, rerun the tests it touches, commit `fix(<change>): <what>`; report it with `bucket: blocker` |
| **bad spec** | the spec itself is wrong: two of its parts disagree, a task can't work as written, the code map misses what the change needs | don't patch around it: answer `status: respec` with the findings; keep the branch as it is |
| **intent gap** | the spec can't settle it because what the owner wants is unclear | stop as in step 4: answer `status: question` |
| **deferred** | only `maybe-false`, but `medium` or `high` if true; or the fix is in CLAUDE.md, AGENTS.md or another spec | report it with `bucket: deferred` and what would settle it in `settle`; the factory files it in the deferred-work log |
| **pre-existing** | the problem was there before this change | `bucket: pre-existing` |
| **nit** | `low` and worth a line | `bucket: nit` |

Report the lenses you ran in `reviewers` (`builder: edge cases`, `builder: verification gaps`, or `builder: solo`) and every finding you kept in `findings`. The factory writes them as a round in the spec's Review log. Run the verify commands once more if you patched anything.

## 6. Open the draft PR

Push the branch and open a draft PR with `gh pr create --draft`:

- **Title:** a conventional title, for example `feat(<change>): …` or `fix(…)`.
- **Body:** write a short one with `Closes #<n>`; the factory rewrites the description in its layout ([pr-body.md](../../../docs/format/pr-body.md)) from your answer's `prBody`, so give it there what only you know: `does` (one plain sentence for someone who has not seen the issue), `major` and `minor` (one line each, with the file or area), `risk` (`touches`, `harm`, `rollout`, `rollback`), `verified` (each verify command with its result and counts), and, only when they apply, `decision` (why this approach, what you rejected), `outOfScope`, `lookClosely` (two or three `file:line` places and why), `beforeAfter`, `tryByHand`, `config` (a new env var, flag, table or schema change, with its default and the deploy order), `leftForLater` and `size` (for a diff over the size limit: was it sliced, or which epic's `sliceLines` allows it). Leave a field out rather than fill it with filler: an empty section is never written. Do not repeat what the factory computes: the checks table, the QA score and the evidence link.

## Fixing

When review or verify sends items back, fix only those. Then rerun the checks they touch, run the verify commands once, commit, and push to the same branch. A finding that would mean changing the spec is not yours to fix: say so in `rejected`.
