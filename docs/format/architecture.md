# Architecture (`factory/architecture@1`)

The decisions that keep separately built parts consistent, each a numbered record with its diagram, as `bmad-architecture`
keeps them in Saolora's architecture spine. One living document; each epic that changes data, a contract, auth,
limits, money or infrastructure adds or amends records.

- **Path:** `architecture` in factory.json, default `docs/product/architecture.md`. Created on first use.
- **Written by:** the architecture step of `factory idea`. No record takes a recommended option without the owner.
- **Read by:** the stories step, the readiness check, the Planner (the spec's Boundaries come from it), the Reviewer.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/architecture@1` | |
| `status` | yes | `draft`, `current` | |
| `epics` | yes | list of codes | |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## System` | yes | the parts and how they talk: one `mermaid` flowchart, about ten boxes at most |
| `## Data` | yes | each table or store: its key, its main fields, who writes it |
| `## Contracts` | yes | one list item per route, event or message: its request and answer, and its error cases (below) |
| `## Decisions` | yes | one `### AD-<n>: <title>` record per decision (below), oldest first |

Each decision record has these lines, in order:

- `Status:` `proposed`, `accepted`, `superseded by AD-<n>`
- `Epic:` the code that raised it
- `Context:` what forced a choice, in one to three sentences
- `Decision:` what was chosen
- `Options:` the others considered, one line each with why not
- `Consequences:` what it costs, what it rules out, what must now hold
- `Decided by:` `owner`, with the date

A contract starts with its kind and target in code, then says the rest: `` - `POST /api/refunds` `{ orderId }` → `201` ``,
or `` - `EVENT charge.refunded` from Stripe: marks the refund done. `` The kind is `GET`, `POST`, `PUT`, `PATCH`,
`DELETE`, `EVENT` or `MESSAGE`; the epic page shows it as a chip.

A record may add its own `mermaid` block, a `sequenceDiagram` of one request or a `flowchart` of the parts it changes.

A flowchart node can carry a mark, which the board draws in its own style: `:::new` (a part this epic adds, filled with
ink), `:::changed` (a part it changes, dashed), `:::outside` (a service the team doesn't run) and `:::data` (a store).
Leave colours and `classDef` out: the board paints diagrams in its design system, in light and dark.
A superseded record stays, so old links still explain themselves.

## Example

````markdown
---
format: factory/architecture@1
status: current
epics: [BOOK, PAY]
updated: 2026-12-05
---
# Shopkeep architecture

## System

```mermaid
flowchart LR
  Web[Web app]:::changed --> API[API]
  API --> DB[(Postgres)]:::data
  API --> Stripe:::outside
  Job[Payout job]:::new --> DB
  Job --> Stripe
```

## Data

| Table | Key | Fields | Written by |
| --- | --- | --- | --- |
| payouts | id | owner, week, amount, currency, status, stripe_transfer | payout job |
| payout_splits | shop, owner | share (%) | settings API |

## Contracts

- `POST /api/refunds` `{ orderId, amount }` → `201 { refundId, status }`; `409` when the order is already refunded.
- `PUT /api/shops/:id/split` `{ owners: [{ accountId, share }] }` → `200`; `422` when the shares don't add up to 100.
- `EVENT charge.refunded` from Stripe: marks the refund done in the ledger.

## Decisions

### AD-10: A payout is written to the ledger before it is sent
Status: accepted
Epic: PAY
Context: A job that crashes after paying and before recording would pay again on retry (NFR-6).
Decision: Insert the payouts row with status `sending` and an idempotency key, then call Stripe with that key, then
mark it `sent`.
Options: record after paying (pays twice on a crash); Stripe's own payouts list as the record (no shares, no refunds).
Consequences: a stuck `sending` row needs an alarm and a retry with the same key.
Decided by: owner, 2026-12-05

```mermaid
sequenceDiagram
  Job->>DB: insert payout (sending, key)
  Job->>Stripe: transfer (idempotency key)
  Job->>DB: mark sent
```
````
