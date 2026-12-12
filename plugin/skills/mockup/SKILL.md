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

Rendered frames never go into git: every clone downloads every image the repo ever held, even after it is deleted
(ADR 0008). The text stays in the repo, the pictures live outside it.

- **The page the owner opens** is an artifact page: publish it from this session and link it from the epic's Mockups
  row (`[<Code> mockups](https://claude.ai/...)`). Only when you cannot publish one, write the page as HTML under
  `docs/epics/<slug>/mockups/index.html` with every frame drawn in HTML and CSS, never as an `<img>` of a screenshot.
- **The frames agents look at.** Headless agents cannot open a claude.ai artifact, so render each frame (Playwright,
  at its width) into `.factory/design/<slug>/`, which git ignores, named `<screen>-<state>-<width>.png` in lower-case
  kebab-case, with the page's HTML as `index.html` beside them. With `media.store: "s3"` in factory.json, run
  `factory design push <slug>` so every worktree and machine gets them; without it they stay on this machine, and the
  factory copies them into each card's worktree.
- **The words agents build from** go into DESIGN and EXPERIENCE as the UX step writes them: each screen's layout,
  components, states and exact copy. A frame shows them, it never replaces them: a builder that cannot see the
  picture still builds the screen from the text.

Label every frame `<Screen> · <state> · <width>` (the screen and state exactly as EXPERIENCE names them, the width 390
or 1280), in its caption or a `data-frame` attribute. Title the layouts `Option A`, `Option B` (and `Option C`), mark
one `Recommended`, and title the board `Art direction`.

## Check it

Link the page from the epic's Mockups row first (`[<Code> mockups](<url or path>)`), then run:

```
factory mockups <slug> --base <base branch>
```

For an artifact page, save its HTML to a file outside the repo first and add `--page <file>`. It reads the epic's
screens and their `States` tables from EXPERIENCE and names every frame that is missing (a state whose row says
`n/a` needs none), a missing option, recommendation or art-direction board, a missing link from the epic, and any file
changed outside `docs/` since the base branch, and any image under `docs/epics/<slug>/`. Draw what it names, revert app code, and run it again until it exits 0.
It prints the outcome line for the epic.

## Hand-over

Add a `Mockup:` line to each screen in EXPERIENCE linking its frames on the page and naming the rendered ones
(`.factory/design/<slug>/<screen>-<state>-1280.png`), and write the outcome `factory mockups` printed
(`<n> screens, <n> states each, phone and desktop`) on the epic's Mockups row. When the owner picks another option
than the UX step's, record it as `D<n>` and mark UX stale.
