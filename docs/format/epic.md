# Epic (`factory/epic@1`)

The epic's home: what the idea is, where each step stands, the owner's decisions, and links to every artifact the
steps wrote. The board shows it as the epic's page.

- **Path:** `docs/epics/<slug>.md`, one per epic. `<slug>` is lower-case kebab-case.
- **Written by:** `factory idea`, created at its first step and updated after every answer and step.
- **Read by:** the owner, the board's epic page, the Planner (its decisions settle questions before they are asked),
  the retro step.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/epic@1` | |
| `code` | yes | 2 to 5 capitals, unique among epics | prefixes the epic's issue titles (`PAY:`) and its stories' (`PAY-01:`) |
| `title` | yes | text | the epic's name |
| `status` | yes | `forging`, `prd`, `ux`, `mockups`, `architecture`, `stories`, `ready`, `building`, `done`, `dropped` | the step it is on; never a PR's or a merge's state, which goes stale |
| `impact` | yes | `high`, `medium`, `low` | the highest impact of its stories |
| `issue` | once created | `#<n>` | the parent issue, labelled `epic` |
| `created` | yes | `YYYY-MM-DD` | |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Idea` | yes | the owner's own words, unedited |
| `## Steps` | yes | a table: step, status (`done`, `current`, `next`, `skipped`, `stale`), artifact link, one line on the outcome |
| `## Decisions` | yes | numbered `D<n>`, newest last: the question, the answer, who answered (owner, or recommended and accepted) |
| `## Stories` | from the stories step | a table: code, issue, title, requirements served (`FR-<n>`), depends on |
| `## Open questions` | yes | what is still undecided; `None.` when empty |

A step that does not apply is `skipped` with its reason in the outcome column, such as "no screens change". A step
rerun with `--step` marks the steps after it `stale` until they run again.

## Example

```markdown
---
format: factory/epic@1
code: PAY
title: Payments
status: stories
impact: high
issue: '#18'
created: 2026-12-02
updated: 2026-12-07
---
# Payments

## Idea

Sellers get paid on time, and a shop with two owners stops splitting payouts by hand.

## Steps

| Step | Status | Artifact | Outcome |
| --- | --- | --- | --- |
| Forge | done | [forge.md](payments/forge.md) | Go, smaller: weekly payouts first, instant payouts later |
| PRD | done | [PRD](../product/PRD.md#payments) | FR-14 to FR-19, NFR-6 |
| UX | done | [EXPERIENCE](../product/EXPERIENCE.md#payments) | Option B, one payouts list with a schedule card |
| Mockups | done | [Payments mockups](https://claude.ai/artifact/…) | 4 screens, 7 states each, phone and desktop |
| Architecture | done | [AD-9, AD-10](../product/architecture.md#ad-9-payouts-run-as-a-weekly-job) | weekly job, ledger table |
| Stories | current | | 5 stories, in order |
| Hand-off | next | | |

## Decisions

- D1 Who gets paid when a shop has two owners? → Each owner by their share, set by the shop (owner).
- D2 How often? → Weekly, Monday 06:00 UTC (recommended, accepted).
- D3 Refunds after a payout? → Taken from the next payout, never charged to the card (owner).

## Stories

| Code | Issue | Title | Serves | Depends on |
| --- | --- | --- | --- | --- |
| PAY-01 | #19 | Card charge | FR-14 | |
| PAY-02 | #20 | Refunds | FR-15, FR-16 | PAY-01 |
| PAY-03 | #21 | Payout schedule | FR-17 | PAY-01 |
| PAY-04 | #22 | Split payouts | FR-18 | PAY-03 |
| PAY-05 | #23 | Payout emails | FR-19 | PAY-04 |

## Open questions

None.
```
