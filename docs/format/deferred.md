# Deferred-work log (`factory/deferred@1`)

Problems found and set aside, so they are not lost: findings a review or verify run sorted as deferred or
pre-existing. The Planner reads it, so a story that touches a file with an open item takes it in or says why not.
Mirrors Saolora's `deferred-work.md`.

- **Path:** `docs/deferred.md`, one per repo.
- **Written by:** the factory at the end of a review or verify run (new items), and when a PR that resolves an item
  merges (marks it resolved).
- **Read by:** the Planner, the owner, the retro step.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/deferred@1` | |
| `next_id` | yes | integer | the number the next item gets, so ids are never reused |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Open` | yes | open items, oldest first; `None.` when empty |
| `## Resolved` | yes | resolved items, newest first; `None.` when empty |

Each item is a `### DW-<n>: <title>` subsection with these lines, in order:

- `Kind:` `deferred` (found in this change, set aside) or `pre-existing` (not caused by the change that found it)
- `Found:` the PR (`#<n>`), the round or run, and the date
- `Where:` `` `path:line` ``
- `Problem:` what is wrong, in one or two sentences
- `Settles it:` what would close it: a fix, a test, or an owner's decision
- `Resolved:` only in `## Resolved`: the PR that fixed it and the date

An item moves from Open to Resolved, never out of the file.

## Example

```markdown
---
format: factory/deferred@1
next_id: 8
updated: 2026-12-08
---
# Deferred work

## Open

### DW-7: Checkout assumes EUR
Kind: pre-existing
Found: #31, review round 1, 2026-12-07
Where: `src/checkout/charge.ts:88`
Problem: The charge is always created in EUR, whatever the shop's currency.
Settles it: read the currency from the shop, with a test for a GBP shop.

## Resolved

### DW-3: Amounts rounded in JavaScript
Kind: deferred
Found: #28, verify round 0, 2026-12-03
Where: `src/db/payouts.ts:30`
Problem: Amounts are floats, so 0.1 + 0.2 shows as 0.30000000000000004 in a payout total.
Settles it: store integer cents.
Resolved: #31, 2026-12-08
```
