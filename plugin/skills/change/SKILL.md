---
name: change
description: The correct-course step of factory idea - when the owner, a stop or a retro asks for a change while an epic is in flight, list everything it touches (factory impact), propose the edits, ask the owner once, then update the docs, the unbuilt stories and their issues, and stop the cards in flight. Use from /factory:idea <slug> --change "<what>", or when asked to change an epic that is already being built.
---

# Change: correct course mid-epic

As `bmad-correct-course` does in Saolora: a change mid-epic updates the plan, not just the next PR. The owner asks
once, for the whole change; nothing is edited before they say yes.

The change comes from the owner's words, a stop on the board, or a retro's action item. Name where it came from.

## Steps

1. **What it can touch.** Run `factory impact <slug>`. It lists every section of the epic, its forge brief and the
   product docs (PRD, DESIGN, EXPERIENCE, architecture), and every story with its spec and where it stands:
   - **not built**: no card, or a spec still `planned`. Its spec, its row in the stories table and its issue can
     change.
   - **in flight**: a card holds it (plan to merge). Its card will stop, naming the change.
   - **built**: merged. Leave it alone; if the change needs the built code to change, that is a new follow-up story.

   Read the open story issues too (`gh issue view <n>`), since their bodies carry the acceptance criteria and the
   `Depends on:` lines. Reading many files goes to a subagent with a narrow brief.
2. **The proposal.** List only what the change touches, each with the edit you propose, in this order:
   - doc sections (file and heading): the edit, in a sentence or a short diff;
   - not-built stories: the spec or issue edit, stories to add (with their code, title and place in the order) and
     stories to close (as not planned), with every `Depends on:` line that has to change because of them;
   - in-flight stories: their cards stop, and what their Planner will have to change;
   - built stories: left alone, and any follow-up story the change needs.

   Say what the change costs: stories added or dropped, work in flight that will be redone. Run the review lenses
   (adversarial and prose, each in its own subagent with only the proposal and the change) and fix the real findings.
3. **Ask once.** Show the proposal and ask: apply it (recommended), apply it with edits, or drop the change. Record the
   answer in the epic's `## Decisions` as the number `factory impact` gave (`D<n>`): the change, where it came from,
   what was decided, and who answered. A dropped change is recorded too, and nothing else changes.
4. **Apply the docs.** On a branch `epic/<slug>-change-<n>` from the base branch (if the working tree has uncommitted
   changes, stop and say so): edit the doc sections, the specs of not-built stories and the stories table. Mark a
   planning step `stale` only when its artifact is now wrong in a way this change did not fix. Run `factory validate`
   on every file you touched and fix what it names. Commit as `docs(epic-<slug>): change D<n>`, push, and open a PR
   with that title that lists the edits. The factory reads from the base branch, so the owner merges it.
5. **Apply the issues.**
   - Not-built stories: edit their issue bodies; create the added stories (`<Code>-<NN>: <title>`, the next free
     numbers, as sub-issues of the epic issue, with `Depends on:` lines); close the dropped ones as not planned with
     a comment naming `D<n>`; fix every `Depends on:` line that named a dropped or reordered story.
   - In-flight stories: add one line to the issue body, `Spec changed: D<n> <the change in one line> (PR #<docs PR>)`,
     and the label `factory:change` (`gh issue edit <n> --add-label factory:change`). The board stops the card,
     naming the change; the owner answers there to plan it again against the new docs or to carry on.
   - Built stories that need it: a follow-up story issue, as for an added story, whose body names the built story.
   - Comment once on the epic issue: `Factory · change D<n>`, the change, and the issues it added, closed, changed or
     stopped.
6. **Summary.** The decision, the docs PR, and each issue touched with what happened to it. Remind the owner that
   the stopped cards wait for them on the board, and that they plan again only once the docs PR is merged.

## Rules

- Never edit a built story's code, spec or issue; never change a PR.
- Never label a story `factory:change` before the owner said yes.
- A change that turns the epic into a different idea is not a change: say so, and suggest `/factory:idea <slug> --step
  forge` instead.
