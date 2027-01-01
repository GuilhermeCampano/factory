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
| `status` | yes | `forging`, `prd`, `ux`, `mockups`, `architecture`, `stories`, `ready`, `building`, `done`, `dropped` | the step it is on; never a PR's or a merge's state, which goes stale. The hand-off leaves it `ready`; while stories are built the epic issue and the Project show the progress (the factory closes the issue once every story is merged and every feature's journey passed); the retro step sets `done`. `building` is accepted but nothing writes it |
| `impact` | yes | `high`, `medium`, `low` | the highest impact of its stories |
| `issue` | once created | `#<n>` | the parent issue, labelled `epic` |
| `sliceLines` | no | a whole number | about how many changed lines outside tests one of its stories' PRs may hold before the Planner slices it; wins over factory.json's `sliceLines` (default 400). For an epic that ships in a few large PRs, such as a reskin behind a switch |
| `maxTasks` | no | a whole number | the most tasks one of its stories' specs may have; wins over factory.json's `maxTasks` (default 12) |
| `created` | yes | `YYYY-MM-DD` | |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Idea` | yes | the owner's own words, unedited |
| `## Steps` | yes | a table: step, status (`done`, `current`, `next`, `skipped`, `stale`), artifact link, one line on the outcome |
| `## Decisions` | yes | numbered `D<n>`, newest last: the question, the answer, who answered (owner, or recommended and accepted) |
| `## Stories` | from the stories step | a table: code, issue, title, layer (`ui`, `api`, `data`, `infra` or `docs`), requirements served (`FR-<n>`), depends on |
| `## Features` | optional, from the stories step | a table: feature, issue, stories (codes, in the order the journey takes them), journey (one sentence: what a person does across them, start to end) |
| `## Open questions` | yes | what is still undecided; `None.` when empty |

Before the hand-off, `factory ready <slug>` checks the epic is ready: every step before the stories is done or skipped
with its reason, every `FR` the epic added to the PRD is served by a story and every story serves one, every `ui`
story is named by a screen's `Stories:` line in EXPERIENCE (once the UX step has run), the architecture doc has a
decision record for the epic (once the architecture step has run), and no question is open. It lists each gap and
exits 1, or exits 0. When the epic has features, it also checks each one names at least two of the epic's stories,
no story is in two features, and each has its journey.

A feature groups stories that only make sense together: one journey a person takes across them, such as "a seller
sets a schedule, gets a payout and reads its email". At the hand-off each feature becomes an issue labelled `feature`
with a `Journey:` line and a `Stories: #n, #m` line; it is never built as a card, and the board shows how many of its
stories are merged. Once they all are, the feature's journey is what the journey evidence proves end to end. Stories
that stand alone need no feature.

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

| Code | Issue | Title | Layer | Serves | Depends on |
| --- | --- | --- | --- | --- | --- |
| PAY-01 | #19 | Card charge | ui | FR-14 | |
| PAY-02 | #20 | Refunds | ui | FR-15, FR-16 | PAY-01 |
| PAY-03 | #21 | Payout schedule | ui | FR-17 | PAY-01 |
| PAY-04 | #22 | Split payouts | ui | FR-18 | PAY-03 |
| PAY-05 | #23 | Payout emails | ui | FR-19 | PAY-04 |

## Features

| Feature | Issue | Stories | Journey |
| --- | --- | --- | --- |
| Payouts | #24 | PAY-03, PAY-04, PAY-05 | Two shop owners set a weekly schedule, each gets their share on Monday and reads the payout email |

## Open questions

None.
```
