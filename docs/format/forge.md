# Forge (`factory/forge@1`)

The idea, questioned until it holds up or is dropped. Four voices probe its weak points, and the owner decides: go, go
smaller, or drop. Mirrors the depth of `bmad-forge-idea`.

- **Path:** `docs/epics/<slug>/forge.md`.
- **Written by:** the forge step of `factory idea`.
- **Read by:** the owner, the PRD step (the verdict and the smaller version set its scope), the retro step.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/forge@1` | |
| `code` | yes | the epic's code | |
| `status` | yes | `questioning`, `decided` | |
| `verdict` | when decided | `go`, `smaller`, `drop` | the owner's choice |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## What exists` | yes | what the repo already has for this idea (code, docs, issues, earlier epics), with paths |
| `## The idea` | yes | the idea restated in two or three lines, and who has the problem |
| `## Voices` | yes | one `### ` subsection per voice: the user, the sceptic, the engineer, the supporter. Each holds its questions, the answers found or given, and what it changed |
| `## Weak points` | yes | numbered: each weak point and what settles it (a scope cut, a risk accepted, a question for the PRD) |
| `## Smaller version` | yes | the cheapest version that proves the idea is worth it; `None: the idea is already small.` if so |
| `## Verdict` | when decided | the owner's choice and its reason, in their words where they gave them |

A `drop` verdict ends the epic: its status becomes `dropped` and the reason stays here.

## Example

```markdown
---
format: factory/forge@1
code: PAY
status: decided
verdict: smaller
updated: 2026-12-03
---
# Payments: forge

## What exists

- Card charges through Stripe Checkout (`src/checkout/charge.ts`), no payouts.
- Issue #12 asks for refunds; no earlier epic touches money.

## The idea

Sellers are paid out automatically, and a shop with two owners has the payout split between them. Today the
shop owner exports a CSV each month and pays by hand.

## Voices

### The user
Would I notice it? Yes, on the first Monday. Would I miss it? Yes: the monthly export takes an hour.

### The sceptic
The cheapest proof is a weekly payout to one owner. Splitting can wait a release.

### The engineer
A payout job that crashes halfway must not pay twice: it needs a ledger with one row per payout and an idempotency
key. Stripe Connect accounts take a day to verify.

### The supporter
People will ask why a refund made after a payout is not on their card. The payouts page must say where it went.

## Weak points

1. Paying twice after a crash → settled: a ledger row per payout, written before the transfer (to architecture).
2. Unverified Connect accounts → settled: payouts wait, and the page says so (to UX).
3. Refunds after a payout → question for the PRD.

## Smaller version

Weekly payouts to the shop owner, then split payouts as the next story.

## Verdict

Smaller (owner): "weekly first, split right after, both in this epic".
```
