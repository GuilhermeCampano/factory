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

A screen also has a `Stories:` line naming the stories that build it (`PAY-01, PAY-02`) and, once it is drawn, a
`Mockup:` line linking its frames. A journey has a `Stories:` or an `Epic:` line. The epic page shows each epic its own
screens and journeys by these lines, and a screen without a `Mockup:` line links the epic's mockups. A journey step may
start with who acts, in bold (`1. **Buyer** pays by card at checkout.`), which the epic page shows above the step.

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
Stories: PAY-01, PAY-03, PAY-04, PAY-05
1. **Buyer** pays for an order by card at Checkout.
2. **Shop** marks the order sent.
3. **Seller** sees the next payout's date on Payouts.
4. **Payout job** sends the payout on Monday at 06:00 UTC, split in each owner's share.
5. **Seller** gets an email with the amount and a link to Payouts, which shows the payout at the top as Sent.

## Screens

### Checkout
Stories: PAY-01
Mockup: [Checkout frames](https://claude.ai/artifact/…#checkout)

| State | The user sees | The user can |
| --- | --- | --- |
| normal | the order, its total and the card form | pay |
| paying | Pay turns into a spinner and the form locks | wait |
| card declined | "Your card was declined." under the form | try another card |
| paid | "Paid. We emailed your receipt." | open the order |
| empty | n/a: Checkout opens from a cart with items | |
| loading | the order summary and a placeholder form | wait |
| failed | "Checkout could not load." and Retry | retry |
| at a limit | n/a: one order per checkout | |
| signed out | the same form, with an email field | pay as a guest |

### Refund an order
Stories: PAY-02

| State | The user sees | The user can |
| --- | --- | --- |
| normal | the order's lines with an amount to refund each | refund it all, or part of it |
| part of it | the amount left to refund under the total | refund more later |
| already refunded | "Refunded on 4 Dec." and no Refund button | nothing else |
| empty | n/a: only a paid order has Refund | |
| loading | the order and a placeholder total | wait |
| failed | "The refund didn't go through." and Retry | retry |
| at a limit | n/a: a refund can't pass what was paid | |
| signed out | n/a: the route needs sign-in | |

### Payouts
Stories: PAY-03, PAY-04
Mockup: [Payouts frames](https://claude.ai/artifact/…#payouts)

| State | The user sees | The user can |
| --- | --- | --- |
| normal | the schedule card, then payouts newest first | open a payout |
| empty | "Your first payout is on Monday 8 Dec." | nothing else |
| loading | the card and three placeholder rows | wait |
| failed | "Payouts could not load." and Retry | retry |
| at a limit | after 100 payouts, "Show older" | load 100 more |
| signed out | n/a: the route needs sign-in | |
| split | each owner's share under the payout, 60/40 | change the shares |
| shares don't add up | "The shares must add up to 100%." | fix the shares |

Copy: the title is "Payouts"; a refund taken from a payout reads "Refund for order #1042".

### Payout email
Stories: PAY-05

| State | The user sees | The user can |
| --- | --- | --- |
| sent | the amount, each owner's share and View payout | open Payouts |
| payout failed | "Your payout didn't go through." and the reason | open Stripe |
| normal | the same as sent | |
| empty | n/a: an email is sent only for a payout | |
| loading | n/a: an email doesn't load | |
| failed | n/a: a failed send is retried by the worker | |
| at a limit | n/a: one email per payout | |
| signed out | View payout asks to sign in first | sign in |

## Feedback

A sent payout shows a green Sent chip; a failed one shows Failed with the reason and a Retry link for the owner.

## Accessibility

WCAG 2.1 AA. The list is a table with headers; each amount is read with its currency ("forty euros").

## Rules

- UX-8 A refund taken from a payout is listed under that payout, never hidden in the total. (PAY)
```
