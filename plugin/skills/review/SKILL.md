---
name: review
description: Review one pull request against its factory spec. Four independent reviewers run in parallel (blind, edge cases, verification gaps, acceptance), or you take the four angles yourself on a small, low-risk diff; you then check every finding yourself, sort the real ones into blockers, questions and nits, and write the owner's walkthrough. Use when the factory's Reviewer takes a card, or when the user asks to review a factory PR.
---

# Review a pull request

The question is whether the code does what its spec says, and does it safely and cleanly. You change no code. Whether every case is proved is the Verifier's job, which runs after you.

Four reviewers each look at the change from one angle and know nothing of each other. They are meant to over-report. Your job is to keep only what is real.

## 1. Gather

You need the PR number, the base branch and the spec (`docs/specs/<change>.md`). Write the inputs to files, never into a reviewer's prompt:

```sh
D=$(mktemp -d)
git fetch -q origin <base>
git diff origin/<base>...HEAD > "$D/diff.patch"
{ gh pr view <pr> --json title,body -q '.title + "\n\n" + .body'; git log --format='%s%n%n%b' origin/<base>..HEAD; } > "$D/claims.md"
du -k "$D/diff.patch"
```

- Read the owner's decisions too: the spec's `## Decisions from the owner`, and the issue's comments (`gh issue view <n> --comments`). The factory posts every answer the owner gives there. A decision the owner already made settles the matter: never ask it again, and never count following it as a finding.
- If the diff is empty, stop: there is nothing to review.
- `claims.md` holds what the author says the change does. Only the edge-case reviewer reads it, and only at the end, so it can't steer the tracing.

## 2. Solo or four reviewers

Four reviewers cost four fresh sessions, each reading the code from scratch. Pay for that only when the change can hurt something. Count the changed lines outside docs and tests:

```sh
git diff --numstat origin/<base>...HEAD \
  | grep -vE '\.md$|(^|/)(docs|tests?|e2e|__tests__)/|\.(test|spec)\.[a-z]+$' \
  | awk '{ n += $1 + $2 } END { print n + 0 }'
```

**Review solo** when either holds, and the card's impact (in the message) is not `high`:

- the count is 0: the change is only docs, specs and tests
- the count is 150 or fewer, and the change touches none of these: sign-in or permissions, stored data (schemas, migrations, writes to a database, `localStorage` or files), an API or contract, money, limits or quotas, secrets, dependencies, build or CI config

Solo, read the four files in `reviewers/` as checklists and take each angle yourself, one after the other, on the same diff: blind first, then edge cases (reading `claims.md` only at the end), verification gaps, then acceptance against the spec. Then carry on from step 3, checking your own findings as hard as a reviewer's. Say in your summary that the review was solo, and why.

Otherwise run the four reviewers in step 2a.

## 2a. Run the four reviewers in parallel

The reviewer instructions are in `reviewers/` in this skill's base directory. Launch all four as subagents (general-purpose) in a single message so they run at the same time. Give each one only this:

> Read `<skill dir>/reviewers/<file>` completely and follow it. Diff: `<D>/diff.patch`. <the extra input below> Do not run any skill and do not start subagents of your own: you are the reviewer. Return your findings as text in your final message.

| Reviewer | File | Extra input | Looks for |
|---|---|---|---|
| Blind | `blind.md` | none | anything wrong or missing, judged from the diff alone |
| Edge cases | `edge-cases.md` | `Claims: <D>/claims.md` | every branch and boundary the changed lines reach that nothing handles |
| Verification gaps | `verification-gap.md` | none | changed behaviour that could break with no test failing |
| Acceptance | `acceptance.md` | `Spec: <spec path>` | criteria missed, boundaries broken, work the spec never asked for |

If a reviewer fails or returns nothing, note it and go on with the others. If all four fail, stop with `blocked`.

## 3. Check every finding yourself

Wait until all four have reported (solo: once you have taken all four angles). Then, for each finding:

1. **Check it.** At the file and line it names, does the bad outcome really happen? Read beyond the changed lines: callers, guards upstream, the tests. A true fact about nearby code doesn't settle this finding.
   - Gap findings from the verification-gap reviewer are already checked: that reviewer had to read the tests and searches it cites. Take them as filed. Its "Other findings" you check like any other.
2. **Give it exactly one verdict:**
   - `high`: users or the data would be hurt, or the app breaks
   - `medium`: real harm that can be lived with for now
   - `low`: cosmetic or negligible
   - `false`: you checked and it doesn't happen; write what disproves it
   - `maybe-false`: you couldn't tell; write what would settle it

   For a problem only developers feel (a duplicated source of truth, a broken invariant), name the caller or rule it will trip. If you can't, it's `false` or `maybe-false`. If the harm is real but you can't tell how bad, take the higher grade.
3. **Drop it** if:
   - it's `false`
   - it's `low`, people would rarely meet it, and the fix adds guards, branches or parameters rather than a direct correction
   - its fix is to edit the spec

## 4. Group and sort

Merge findings only when the same defect caused them; a shared location or a shared fix isn't enough. A group takes the highest verdict among its members.

Sort each group into one bucket:

| Bucket | When | What happens |
|---|---|---|
| **blocker** | `high` or `medium`, and the right fix is clear | the Builder fixes it |
| **question** | `high` or `medium`, but the fix depends on what the owner wants (behaviour, copy, data) | the owner decides |
| **nit** | `low` | posted on the PR; nobody has to act |
| **pre-existing** | the problem was there before this change | listed in the walkthrough |
| **deferred** | only `maybe-false` that would be `medium` or `high` if true; or the fix is in CLAUDE.md, AGENTS.md or another spec | listed in the walkthrough |

A blocker names its file and line, what goes wrong, and the fix.

A gap in the tests alone, where the code does what the spec says but a test wouldn't catch it breaking, is a **nit**, never a blocker. The Verifier judges whether each QA row's test really proves it. A gap blocks only when the code is wrong too.

## 5. Post

- Post each nit as its own PR comment starting with `Factory · review nit ·`: `gh pr comment <pr> --body …`.
- If there are no blockers, post one PR comment starting with `Factory · walkthrough for the owner`. It covers:
  - what changed, in reading order, putting first what the owner must look at: logic, data, decisions, changed screenshots
  - the deferred and pre-existing items, each with what would settle it
  - any reviewer that failed, so a clean review isn't taken as complete
- If all four reviewers came back with nothing real, say so in one line, naming any reviewer that failed.
