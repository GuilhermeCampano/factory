# DESIGN (`factory/design@1`)

How the product looks: tokens, type, layout, components and the rules that keep screens consistent. Its twin,
[EXPERIENCE](experience.md), says how the product behaves. Both are living documents that each UX step updates in
place, as Saolora's `DESIGN.md` and `EXPERIENCE.md` are.

- **Path:** `design` in factory.json, default `docs/product/DESIGN.md`. Created on first use. A repo that already has
  one names it in factory.json; the UX step adds the frontmatter and the missing sections without rewriting the rest.
- **Written by:** the UX step of `factory idea`, after the owner picks an option.
- **Read by:** the mockup step, the Builder for UI tasks, the Reviewer and the Verifier when a screen changes.

## Frontmatter

| Field | Required | Values | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `factory/design@1` | |
| `status` | yes | `draft`, `current` | |
| `epics` | yes | list of codes | |
| `references` | no | list of paths or links | design references from factory.json (`designReferences`), such as a design-system route or a mockup page |
| `updated` | yes | `YYYY-MM-DD` | |

## Sections

| Heading | Required | Holds |
| --- | --- | --- |
| `## Principles` | yes | three to six rules the look follows, each one line |
| `## Tokens` | yes | colour, type, spacing, radius, elevation and motion values, with their names in code |
| `## Layout` | yes | breakpoints, columns, gutters, and how phone and desktop differ |
| `## Components` | yes | one `### <Component>` per shared component: what it is for, its variants and states, and where it lives in code |
| `## Screens` | yes | one `### <Screen>` per screen: its layout, the components it uses, and a link to its mockups |
| `## Rules` | yes | numbered `UX-<n>` look rules, each with the epic that set it |

## Example

```markdown
---
format: factory/design@1
status: current
epics: [BOOK, PAY]
references: [/design-system, https://claude.ai/artifact/…]
updated: 2026-12-04
---
# Shopkeep design

## Principles

- Money is always shown with its currency and never rounded.
- One primary action per screen.

## Tokens

| Token | Value | In code |
| --- | --- | --- |
| Ink | #0E2245 | `--ink` |
| Paper | #F7F8FB | `--paper` |
| Alert | #C8281E | `--alert` |
| Body | 16/24 Inter | `--type-body` |
| Space | 4, 8, 16, 24, 32 | `--space-1` to `--space-5` |

## Layout

Phone below 768 px: one column, 16 px gutters, bottom navigation. Desktop: a left rail and a centred 720 px column.

## Components

### Money
Amount and currency in tabular figures. Variants: plain, positive (green, a plus sign), negative (red, a minus sign).
In `src/ui/Money.tsx`.

## Screens

### Payouts
A schedule card (next payout date and amount) above the list of payouts, newest first. Mockups:
[Payouts, option B](https://claude.ai/artifact/…).

## Rules

- UX-7 A negative amount is never shown in red alone: it also has a minus sign. (PAY)
```
