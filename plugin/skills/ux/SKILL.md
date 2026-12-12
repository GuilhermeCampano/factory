---
name: ux
description: The UX step of factory idea - decide the screens before the stories, offering two or three options that cover every state, then write the owner's choice into DESIGN.md (the look) and EXPERIENCE.md (the behaviour), both updated in place. Use only from /factory:idea.
---

# UX: decide the screens

Screens are decided before stories, as `bmad-ux` does in Saolora. Skip this step, with the reason, when users won't
see the change. Read the formats first: `factory format design` and `factory format experience`. Paths are `design`
and `experience` in factory.json (defaults under `docs/product/`); create them on first use. A repo that already has a
DESIGN.md gets the frontmatter and the missing sections, never a rewrite of what is there.

## Steps

1. **What is there.** Read DESIGN and EXPERIENCE as they stand, the design references in factory.json
   (`designReferences`: a design-system route, a component board, a mockup page) and the screens the epic touches in
   the code. New screens are built from the existing components, not one-off markup.
2. **Screens and states.** List every screen the epic touches and every journey through them. For each screen, its
   states: normal, empty, loading, failed, at a limit, signed out, each journey state the requirements name, at phone
   and desktop widths. A state that cannot happen says why.
3. **Options.** Make two or three options that differ in a way that matters (one list against cards, a page against a
   sheet), each covering every state. Say the trade-off of each in a line and recommend one. If you can draw them,
   use the mockup skill's rough mode; otherwise describe them in words. Run the review lenses on the options.
   Never commit a rendered image: the options go on an artifact page, frames in `.factory/design/<slug>/` (ADR 0008).
4. **The owner's choice.** Layout and behaviour are decisions: ask. Record the choice as `D<n>`.
5. **Write it down.** The look into DESIGN (tokens, components, the screen's layout, its rules as `UX-<n>` with the
   epic's code), the behaviour into EXPERIENCE (journeys with who acts, each screen's `States` table, copy, feedback,
   accessibility, rules). Give every screen a `Stories:` line once the stories step has run, and the stories step
   fills it in.

The step's artifact link points at EXPERIENCE (`[EXPERIENCE](<path>#<screen-or-area>)`), and its outcome names the
option chosen.
