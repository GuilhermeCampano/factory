# Spec (`factory/spec@1`)

One story's contract. The Builder builds what it says, the Reviewer checks the code against it, the Verifier proves
each case, and the owner reads it to approve. It also keeps the story's history: each review and fix round adds to its
Review log, and the run's result closes it.

- **Path:** `docs/specs/<change>.md`, where `<change>` is the card's change name: the story code and the title's slug
  (`ais-01-sentence-in-lookup`), or `issue-<n>-<slug>` for an issue with no code. A card keeps the name it started with.
- **Written by:** the Planner (`factory:plan`), on the story's branch. After that the factory keeps its history
  (`src/history.ts`): it sets `status` as the card moves, adds a `## Review log` round when each review or fix round
  ends, and writes `## Run result` at hand-off. Each change is a commit on the branch (`docs(spec): ...`, without the
  repo's commit hooks); the hand-off pushes them. Agents never write these parts.
- **Read by:** everyone after the Planner, the board's card (tasks, QA matrix, Why, impact), the retro step.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/spec@1` | |
| `code` | when the issue has one | `PAY-03` | the story's code |
| `issue` | yes | `#<n>` | |
| `title` | yes | text | the issue's title, without its code |
| `epic` | when it has one | the epic's code | |
| `serves` | when the epic has a PRD | list of `FR-<n>` and `NFR-<n>` | the requirements it serves |
| `impact` | yes | `high`, `medium`, `low` | |
| `impact_reason` | yes | text | one line: why that impact |
| `status` | yes | `planned`, `building`, `in-review`, `verifying`, `done`, `stopped` | where the story is (below); any other value is invalid |
| `baseline` | yes | a commit SHA | the base-branch commit it was planned on |
| `review_round` | yes | 0 or more | rounds in the Review log so far |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

In this order. Optional sections are left out when empty, except where noted.

| Heading | Required | Holds |
| --- | --- | --- |
| `## Why` | yes | what is missing or broken, and for whom, in one to three sentences |
| `## What changes` | yes | the approach in one to three sentences |
| `## Boundaries` | yes | `- Always:` rules that must hold, `- Never:` what is out of scope or not to be done |
| `## Acceptance criteria` | yes | `- AC<n> Given <state>, when <action>, then <result>` |
| `## Code map` | yes | `` - `path` – <its role> `` for every file the change touches |
| `## Design references` | when the story changes how a screen looks | one line per screen and width: `- <screen> (<phone, desktop or both>) → <ref>`, the ref a rendered frame's path, an artifact link or `#board-<name>`; or `- none: the owner confirms the layout`, with an `owner` QA row for it. The Builder and the Verifier get these lines |
| `## Tasks` | yes | `` - [ ] <n> `path` – <action> – <why> ``; the Builder ticks each as it lands |
| `## QA matrix` | yes | `- [ ] <id> <case> → <expected> (check: <check>)`, every category present (below) |
| `## Verification` | yes | `` - `<command>` → <what passing looks like> `` |
| `## Deferred items` | when the code map touches an open one | one line per open item whose `where` file is in the code map: `- DW-<n> <what>: taken in, <how>` or `: left, <why>` ([deferred.md](deferred.md)) |
| `## Assumptions` | no | the recommended answers the Planner assumed, each with the question it answers; with factory.json `awsGuidance` on, also `- AWS guidance consulted: <pages or skills> -> <what it changed or confirmed>` (or `n/a`) |
| `## Decisions from the owner` | no | the owner's answers, added on a replan |
| `## Spec change log` | no | one line per time the Builder sent the spec back: `- <YYYY-MM-DD> <the finding>: <what the Planner changed>` |
| `## Review log` | after the first review | one `### Round <n> · <YYYY-MM-DD>` entry per review or fix round (below) |
| `## Run result` | at hand-off | `Score:`, `PR:`, `Evidence:` and `Fix rounds:` lines |

**QA matrix.** Ids are numbered by category: `H` happy path, `W` who is calling, `F` failed and bad data, `E` edge
cases, `I` interrupted and doubled, `A` accessibility and locale, `P` performance. Every category has at least one
row; one that does not apply has one row `- [ ] W1 n/a: <reason>`. The check is one of `unit`, `component`, `api`,
`e2e`, `screenshot`, `a11y`, `ci`, `owner`: it names who proves the row (`ci` the project's CI on the PR's head,
`owner` the owner at hand-off; `manual` is the older word for `owner`). `api` is a case about a route's answer or a write: the Verifier proves it with a
real request on the dev stack (or the framework's test client), recorded on the wire.

**Status.** The Planner writes `planned`. The factory sets `building` when the card moves to build, `in-review` to
review, `verifying` to verify, and `done` at hand-off: the factory's work is done, and whether the PR merged is
GitHub's to say. `stopped` is for a story the owner dropped; the factory never writes it.

**Review log entry.** A round is written when it ends: a clean review at once, a review with blockers or questions
once the Builder's fix ends. A Verifier's failing checks and an owner's own fix instruction get rounds of their own.
Each round has these lines:

- `Reviewers:` `solo`, the lenses run (`blind, edge cases, verification gap, acceptance`), `verifier` or `owner`
- `Findings:` then one line each: `- <id> [<bucket>] <finding> (<file>:<line>) → <verdict> · lens: <lens>`; `- none`
  when the round found nothing. The `(<file>:<line>)` and ` · lens: <lens>` parts are optional: the lens that raised
  the finding, from the reviewer's answer.
  - The bucket is `blocker`, `question` (the owner decides), `nit`, `deferred` or `pre-existing`.
  - The id is the bucket's letter and its number in the round (`B1`, `Q1`, `N1`, `D1`, `P1`), `V<n>` for a
    Verifier's failing check, `O1` for an owner's fix instruction.
  - The verdict is `fixed`, `rejected: <why>` (the Builder chose not to fix it), `posted` (on the PR: nits) or `logged as DW-<n>` (deferred and pre-existing findings, each a new item in `docs/deferred/`).
- `Fixed:` what the fix round changed, in one line, or `nothing`

## Example

```markdown
---
format: factory/spec@1
code: PAY-03
issue: '#21'
title: Payout schedule
epic: PAY
serves: [FR-17]
impact: high
impact_reason: Money moves between accounts on a schedule.
status: done
baseline: '4f2c9e1'
review_round: 2
updated: 2026-12-08
---
# Payout schedule (#21)

## Why
Shop owners are paid by hand each month. They should be paid weekly without doing anything.

## What changes
A weekly job pays each verified owner what the ledger owes them, writing each payout before sending it (AD-10).

## Boundaries
- Always: a payout is written with status `sending` before Stripe is called.
- Never: split payouts (PAY-04); emails (PAY-05).

## Acceptance criteria
- AC1 Given a verified owner with 40.00 EUR owed, when the Monday job runs, then one payout of 40.00 EUR is sent and
  marked sent.
- AC2 Given the job crashed after sending, when it runs again, then no second payout is made.

## Code map
- `src/jobs/payouts.ts` – the weekly job
- `src/db/payouts.ts` – ledger reads and writes
- `src/pages/Payouts.tsx` – the schedule card

## Tasks
- [x] 1 `src/db/payouts.ts` – insert, mark sent, owed amount – the ledger the job needs
- [x] 2 `src/jobs/payouts.ts` – the job with an idempotency key – AC1, AC2
- [x] 3 `src/pages/Payouts.tsx` – the next payout card – owners see when they are paid

## QA matrix
- [x] H1 owner owed 40.00 EUR → one payout sent (check: unit)
- [x] W1 unverified owner → no payout, page says why (check: screenshot)
- [x] F1 Stripe answers 500 → payout stays `sending`, retried next run (check: unit)
- [x] E1 owed 0.00 → no payout (check: unit)
- [x] I1 crash after send, run again → no second payout (check: unit)
- [x] A1 schedule card read by a screen reader → date and amount read with currency (check: a11y)
- [x] P1 10,000 owners → job ends under 5 minutes (check: unit)

## Verification
- `npm test` → all pass
- `npm run e2e -- payouts` → the payouts screens pass

## Deferred items
- DW-3 `src/db/payouts.ts` rounds amounts in JavaScript: taken in, amounts are now integer cents.

## Review log

### Round 1 · 2026-12-07
Reviewers: blind, edge cases, verification gap, acceptance
Findings:
- B1 [blocker] the key is the owner id alone, so a second payout the same week reuses it (src/jobs/payouts.ts:41) → fixed
- N1 [nit] `owed` could be named `amountOwed` (src/db/payouts.ts:12) → posted
- D1 [pre-existing] currency is assumed EUR in checkout (src/checkout/charge.ts:88) → logged as DW-7
Fixed: the key is now owner and ISO week.

### Round 2 · 2026-12-08
Reviewers: solo
Findings:
- none
Fixed: nothing

## Run result
Score: 7 / 7 passed
PR: #31
Evidence: .factory/evidence/21/evidence.json
Fix rounds: 1
```
