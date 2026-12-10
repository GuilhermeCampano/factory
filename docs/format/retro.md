# Retro (`factory/retro@1`)

What an epic taught, from the evidence it left behind, as `bmad-retrospective` does. Every finding links to a PR, a
spec or an evidence case; action items become Inbox issues once the owner approves them.

- **Path:** `docs/epics/<slug>/retro.md`.
- **Written by:** the retro step of `factory idea` (`factory idea <slug> --step retro`), offered on the epic's page once
  every story is merged.
- **Read by:** the owner, and `factory idea` before it plans the next epic (it reads the open action items first).

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/retro@1` | |
| `code` | yes | the epic's code | |
| `status` | yes | `draft`, `approved` | `approved` once the owner has gone through the action items |
| `acceptance` | when approved | `accepted`, `accepted-with-follow-ups`, `not-accepted` | the owner's decision on the epic |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Sources` | yes | what was read: the epic, each spec with its review log, each evidence file, the deferred-work log |
| `## Numbers` | yes | stories, PRs, fix rounds, review findings by bucket, cases passed, cost and time, each with its source |
| `## Findings` | yes | numbered `R<n>`: what happened, why it matters, and its sources as links |
| `## Action items` | yes | numbered `A<n>`: the change, the file it changes (a skill, the format, the code), the finding it answers, and once approved its issue `#<n>` |
| `## Acceptance` | when approved | the owner's decision and its reason |

## Example

```markdown
---
format: factory/retro@1
code: PAY
status: approved
acceptance: accepted-with-follow-ups
updated: 2026-12-12
---
# Payments: retro

## Sources
- Epic: docs/epics/payments.md
- Specs: docs/specs/issue-19-card-charge.md … issue-23-payout-emails.md, with their review logs
- Evidence: .factory/evidence/19 … 23
- Deferred-work log: docs/deferred/DW-3.md, docs/deferred/DW-7.md

## Numbers
- 5 stories, 5 PRs (#28 to #33), 4 fix rounds in all (spec review logs).
- Review findings: 6 blockers, 11 nits, 2 deferred, 1 pre-existing.
- 34 / 34 cases passed (evidence). $41.20 and 9 h of agent time (board timeline).

## Findings
- R1 Three of the six blockers were idempotency keys that were too coarse (#31 round 1, #32 round 1, #33 round 1).
- R2 Split payouts had no case for a share that does not divide evenly; the owner found it on review (#32).

## Action items
- A1 The plan skill adds an `I` row for every idempotency key: "same key in a second period". Changes
  `plugin/skills/plan/SKILL.md`. Answers R1. #41
- A2 The QA matrix's `E` category names rounding for money. Changes `plugin/skills/plan/SKILL.md`. Answers R2. #42

## Acceptance
Accepted with follow-ups (owner): A1 and A2 before the next money epic.
```
