# Deferred-work item (`factory/deferred@1`)

Problems found and set aside, so they are not lost: findings a review sorted as deferred or pre-existing. The
Planner reads the open ones, so a story that touches a file with an open item takes it in or says why not. Together
the items are the repo's deferred-work log (Saolora's `deferred-work.md`, one file per item).

- **Path:** `docs/deferred/DW-<n>.md`, one file per item. One file each means two stories that defer work at the same
  time never edit the same file, so their PRs never conflict over the log.
- **Written by:** the factory, when a review round that found a deferred or pre-existing item ends (a new file on
  that story's branch), and at the hand-off of a story whose spec takes an item in (`status: resolved`).
- **Read by:** the Planner, the owner, the retro step, the board.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/deferred@1` | |
| `id` | yes | `DW-<n>` | the item's id, the same as its file name; never reused |
| `kind` | yes | `deferred`, `pre-existing` | found in the change and set aside, or not caused by the change that found it |
| `status` | yes | `open`, `resolved` | |
| `found` | yes | `#<n>` | the PR whose review found it |
| `round` | yes | 1 or more | the review round that found it |
| `where` | no | `path:line` | the place it is about, when there is one |
| `created` | yes | `YYYY-MM-DD` | |
| `resolved` | when resolved | `#<n>` | the PR that took it in |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Problem` | yes | what is wrong, in one or two sentences |
| `## Settles it` | yes | what would close it: a fix, a test, or an owner's decision |

The file starts with `# DW-<n>: <title>`. An item is never deleted: a resolved one stays, with `resolved` naming the
PR, so a link to it stays true.

**Ids.** The factory numbers items in one sequence per repo: the next number after the highest on the base branch
and on every branch it has written to.

**In a spec.** A story whose code map touches the `where` file of an open item lists it under `## Deferred items`,
one line each: `- DW-<n> <what it is>: taken in, <how>` or `- DW-<n> <what it is>: left, <why>`. The factory refuses a
spec that leaves out such an item, and at hand-off marks each item `taken in` as resolved by the story's PR.

## Example

```markdown
---
format: factory/deferred@1
id: DW-7
kind: pre-existing
status: open
found: '#31'
round: 1
where: src/checkout/charge.ts:88
created: 2026-12-07
updated: 2026-12-07
---
# DW-7: Checkout assumes EUR

## Problem
The charge is always created in EUR, whatever the shop's currency.

## Settles it
Read the currency from the shop, with a test for a GBP shop.
```
