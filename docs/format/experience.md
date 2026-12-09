# EXPERIENCE (`factory/experience@1`)

How the product behaves: journeys, every screen's states, copy, feedback, and accessibility. [DESIGN](design.md)
holds the look. The UX step updates both in place.

- **Path:** `experience` in factory.json, default `docs/product/EXPERIENCE.md`. Created on first use.
- **Written by:** the UX step of `factory idea`, after the owner picks an option.
- **Read by:** the mockup step (every state listed here gets drawn), the stories step, the Planner (its QA matrix
  starts from a screen's states), the Verifier.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/experience@1` | |
| `status` | yes | `draft`, `current` | |
| `epics` | yes | list of codes | |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Journeys` | yes | one `### <Journey>` per journey: numbered steps, from the trigger to the end state, naming the screens |
| `## Screens` | yes | one `### <Screen>` per screen, with a `States` table (below) and its copy |
| `## Feedback` | yes | how the product answers an action: success, error, waiting, undo |
| `## Accessibility` | yes | keyboard paths, focus order, screen-reader names, and the WCAG level the product meets |
| `## Rules` | yes | numbered `UX-<n>` behaviour rules, each with the epic that set it (shared numbering with DESIGN) |

Each screen's `States` table has one row per state and these columns: state, what the user sees, what they can do.
Every screen lists at least `normal`, `empty`, `loading`, `failed`, `at a limit` and `signed out`, plus each journey
state its stories name. A state that cannot happen says so in its row, such as `signed out: n/a, the route needs
sign-in`.

## Example

```markdown
---
format: factory/experience@1
status: current
epics: [BOOK, PAY]
updated: 2026-12-04
---
# Shopkeep experience

## Journeys

### Get paid
1. On Monday at 06:00 UTC the payout job pays each verified owner.
2. The owner gets an email with the amount and a link to Payouts.
3. Payouts shows the payout at the top of the list as Sent.

## Screens

### Payouts

| State | The user sees | The user can |
| --- | --- | --- |
| normal | the schedule card, then payouts newest first | open a payout |
| empty | "Your first payout is on Monday 8 Dec." | nothing else |
| loading | the card and three placeholder rows | wait |
| failed | "Payouts could not load." and Retry | retry |
| at a limit | after 100 payouts, "Show older" | load 100 more |
| signed out | n/a: the route needs sign-in | |
| unverified account | "Payouts start once Stripe verifies your account." | open Stripe |

Copy: the title is "Payouts"; a refund taken from a payout reads "Refund for order #1042".

## Feedback

A sent payout shows a green Sent chip; a failed one shows Failed with the reason and a Retry link for the owner.

## Accessibility

WCAG 2.1 AA. The list is a table with headers; each amount is read with its currency ("forty euros").

## Rules

- UX-8 A refund taken from a payout is listed under that payout, never hidden in the total. (PAY)
```
