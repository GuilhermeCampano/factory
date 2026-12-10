---
name: mockup
description: The mockup step of factory idea - draw every screen the epic touches in every state at phone and desktop widths, offer two or three layouts with trade-offs and a recommended one, plus an art-direction board, and publish them on one page the owner can open. Changes no app code. Use from /factory:idea, or when asked to mock up an epic's screens.
---

# Mockups: every screen, every state

Every screen is drawn in every state before it is built, as Saolora's `mockup-design` skill does. Skip this step when
the UX step was skipped. You never change app code.

## What to draw

- Every screen in EXPERIENCE whose `Stories:` (or the UX step's list) names this epic, in every state of its `States`
  table: normal, empty, loading, failed, at a limit, signed out, and each journey state, at a phone width (390) and a
  desktop width (1280).
- Two or three alternative layouts for the main screen, each with its trade-off in one line and one recommended. The
  UX step's chosen option is drawn in full; the others need only their normal state.
- A small art-direction board: the tokens, type and components the screens use, from DESIGN and the design
  references in factory.json (`designReferences`). Build from the repo's own design system: its colours, type and
  components, never a generic look.

Use realistic content (names, amounts, long and short text), never lorem ipsum, and draw the edge cases: the longest
title, an empty list, an error with its fix.

## Where they go

One page the owner can open: an artifact page when you can publish one, otherwise HTML files under
`docs/epics/<slug>/mockups/` with an `index.html` that shows them all. Each frame is labelled `<Screen> · <state> ·
<width>`.

Before you hand it over, check it: list every screen and state from EXPERIENCE and confirm each has a frame at both
widths (a short script over the page's labels does this). Name any that is missing and draw it.

## Hand-over

Add a `Mockup:` line to each screen in EXPERIENCE linking its frames, link the page from the epic's Mockups row
(`[<Code> mockups](<url or path>)`), and write the outcome as `<n> screens, <n> states each, phone and desktop`. When
the owner picks another option than the UX step's, record it as `D<n>` and mark UX stale.
