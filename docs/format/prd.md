# PRD (`factory/prd@1`)

The product's requirements, kept up to date. Each epic adds its numbered requirements, measurable success, non-goals
and risks to one living document, as `bmad-prd` does, instead of a brief per epic. Stories name the requirement ids
they serve.

- **Path:** `prd` in factory.json, default `docs/product/PRD.md`. Created on first use.
- **Written by:** the PRD step of `factory idea`, which updates it in place.
- **Read by:** the owner, the UX and architecture steps, the stories step, the readiness check, the Planner.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/prd@1` | |
| `product` | yes | text | the product's name |
| `status` | yes | `draft`, `current` | `draft` while an epic's PRD step is open, `current` otherwise |
| `epics` | yes | list of codes | the epics that shaped it, oldest first |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Product` | yes | what the product is and for whom, in a paragraph |
| `## Users` | yes | the kinds of user, one line each |
| `## Success` | yes | measurable outcomes: what is measured, the target, and how it is read |
| `## Requirements` | yes | one `### <Area>` subsection per area (an epic usually adds one), each a list of `FR-<n>` and `NFR-<n>` lines |
| `## Non-goals` | yes | what the product deliberately does not do, each with the epic that decided it |
| `## Risks` | yes | each risk, what it would cost, and what holds it down |
| `## Changelog` | yes | one line per epic: the date, the code, and the ids it added or changed |

A requirement line is `- FR-<n> <the user or system> <can or must> <behaviour>. (<CODE>)`, where the code is the
epic that added it. A changed requirement keeps its id and gains `(changed by <CODE>)`; a removed one stays, struck
through with `~~`, so old links still explain themselves.

## Example

```markdown
---
format: factory/prd@1
product: Shopkeep
status: current
epics: [BOOK, PAY]
updated: 2026-12-04
---
# Shopkeep PRD

## Product

Shopkeep lets small shops sell online and get paid without a back office.

## Users

- Shop owner: lists products, gets paid, handles refunds.
- Buyer: browses, pays by card, asks for refunds.

## Success

- Payouts on time: 99% of payouts land within 2 business days of the Monday run, read from the ledger weekly.
- Refund handling: median time from request to refund under 1 day, read from refund timestamps.

## Requirements

### Catalogue
- FR-1 A buyer can browse products by category. (BOOK)

### Payments
- FR-14 A buyer can pay by card at checkout. (PAY)
- FR-15 A shop owner can refund an order in full or in part. (PAY)
- FR-16 A refund after a payout is taken from the next payout. (PAY)
- FR-17 Sellers are paid weekly, Monday 06:00 UTC. (PAY)
- FR-18 A shop with several owners can split payouts by share. (PAY)
- FR-19 An owner gets an email for each payout. (PAY)
- NFR-6 A payout is never made twice, even if the job crashes. (PAY)

## Non-goals

- Instant payouts (PAY, D2: weekly is enough for now).

## Risks

- Paying twice after a crash: money lost. Held down by NFR-6 and AD-10.

## Changelog

- 2026-11-20 BOOK: FR-1 to FR-13.
- 2026-12-04 PAY: FR-14 to FR-19, NFR-6.
```
