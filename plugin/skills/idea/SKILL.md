---
name: idea
description: Turn an idea into an epic the factory can build, one step at a time - forge, PRD, UX, mockups, architecture, stories and hand-off, each its own skill and artifact - asking the owner only real decisions. Resumable per epic, and one step can be rerun. Use when the user types /factory:idea, or asks to plan a feature, shape an idea, or turn an idea into issues for the factory.
---

# Turn an idea into an epic

An idea is what the owner brings. Once it holds up, it becomes an **epic**: a parent issue whose sub-issues are its
stories, shipped together. You conduct the steps; each step is a skill of its own that writes its own artifact. You
stop at the issues: never write app code, never start the factory.

This runs in the owner's own session, so you ask them directly.

## The steps

| Step | Skill | Writes | Skip when |
| --- | --- | --- | --- |
| Forge | `factory:forge` | `docs/epics/<slug>/forge.md` | never |
| PRD | `factory:prd` | the product PRD, updated in place | never |
| UX | `factory:ux` | DESIGN.md and EXPERIENCE.md, updated in place | users won't see the change |
| Mockups | `factory:mockup` | the mockups page, `Mockup:` lines in EXPERIENCE | the UX step was skipped |
| Architecture | `factory:architecture` | the architecture doc, updated in place | nothing changes data, a contract, auth, limits, money or infra |
| Stories | `factory:stories` | the epic's `## Stories` table | never |
| Hand-off | `factory:handoff` | the epic and story issues | never |
| Retro | `factory:retro` | `docs/epics/<slug>/retro.md`, and an issue per approved action item | until every story is merged |

Paths come from `factory.json` (`prd`, `design`, `experience`, `architecture`; defaults under `docs/product/`). Every
artifact has a format: run `factory format <kind>` to read it before you write one (`epic`, `forge`, `prd`, `design`,
`experience`, `architecture`, `retro`).

The retro runs later than the rest: once every story is merged, with `/factory:idea <slug> --step retro` (the epic's
page offers it). It never makes another step stale.

## The epic file

`docs/epics/<slug>.md` (`factory format epic`) is the epic's home: its status, the steps table, the decisions and links
to every artifact. Create it at the start, on a branch `epic/<slug>` from the base branch (if the working tree has
uncommitted changes, stop and say so). Pick its `code` yourself (2 to 5 capitals from the title, not used by another
epic in `docs/epics/` or an open `epic` issue) and say what you chose in one line.

After every answer and every step: update the epic (the step's row: status, artifact link, one line of outcome; the
frontmatter `status` and `updated`), run `factory validate` on the files the step touched and fix what it names, then
commit with `docs(epic-<slug>): <step>`. The work can then stop and resume at any point.

## Your rules

- **Only decisions reach the owner.** A decision changes the product: who it is for and the scope; behaviour, copy and
  layout; data, contracts, cost and privacy; the order of the stories. Settle routine checkpoints yourself and say what
  you chose in one line. Record every decision in the epic's `## Decisions` as `D<n>`, with who answered.
- **Learn from the last epics first.** Before you ask anything about a new epic, run `factory actions` and read the
  action items earlier retros left whose issues are still open (`gh issue view <n>`): plan with them in mind, and say
  in one line which ones apply.
- **Look before you ask.** Before any question, check whether it is settled already: the README, CLAUDE.md or
  AGENTS.md, the product docs, earlier epics in `docs/epics/`, specs in `docs/specs/`, open issues and the code. Say
  what you found, and ask only what is left.
- **How to ask.** One question at a time, the recommended option first and marked "(Recommended)", one line per option
  on its consequence. Before three or more questions, offer "take all recommended" first.
- **Hand reading to subagents.** Reading across the code and docs, and web research, go to a subagent with a narrow
  brief. Keep its conclusion, not its file dumps.
- **Review before the owner reads.** When a draft is ready for the owner (the forge brief, the PRD section, the UX
  options, the architecture records, the stories), run two review lenses on it first, each in its own subagent that
  gets only the draft and the idea, not your reasoning:
  - **adversarial:** what is wrong, missing, contradictory or untestable; what will hurt in a month;
  - **prose:** what is unclear, padded or jargon; every sentence a reader could misread.
  Fix the real findings. List what you left, with why, in one line each when you show the draft.

## Running and resuming

- `/factory:idea <what>` starts a new epic from the owner's words.
- `/factory:idea <slug>` resumes: read the epic, then carry on from the first step that is `current`, `next` or
  `stale`.
- `/factory:idea <slug> --step <step>` runs or reruns that one step, then stops. Every step after it that depends on
  it becomes `stale` (forge → all; PRD → UX, mockups, architecture, stories; UX → mockups, stories; architecture →
  stories), and the next resume runs them again in order. Hand-off is never marked stale once issues exist: say what
  changed and ask before editing issues.

- `/factory:idea <slug> --change "<what>"` changes the plan of an epic already in flight: follow `factory:change`. It
  lists what the change touches (`factory impact <slug>`), asks the owner once, then updates the docs and the stories
  not built yet, adds or closes story issues, and stops the cards in flight. Built stories are left alone; a follow-up
  story carries what the change needs from them. A stop on the board or a retro's action item that changes the plan
  goes through here too.

**Questions sent back from the line.** When the Planner finds a UX or architecture decision missing while it plans
one of the epic's stories, the card stops and the question lands on the epic issue as a `Factory · design question
from #<n>` comment, naming the step that settles it. On `--step ux` or `--step architecture` (and on a resume), read
those comments first (`gh issue view <epic> --comments`) and settle each one in that step, with the owner where it is
a decision, recorded as `D<n>`. Once the step is done and committed, answer each story's issue with a comment that
starts `replan:` and says what the step decided and where (`replan: EXPERIENCE now says …, D7`); that reply releases
the card, and the Planner plans it again against the updated docs. Then mark the later steps stale as usual. Hand-off
stays done: the story's issue already exists.

For each step, say in one line what it is for, then follow its skill. A step that does not apply is `skipped`, with
the reason in its outcome. A `drop` verdict at the forge ends the epic: status `dropped`, the reason kept.

## Before the hand-off

Run `factory ready <slug>`. It checks that every requirement the epic added is served by a story, every `ui` story has
a screen, the architecture decisions are recorded, no step is open or stale and no question is undecided. Fix each gap
it names (most send you back to one step with `--step`), or bring the owner the ones that are decisions. Hand off only
when it exits 0.

End with a summary: the epic, its stories in order with their issue numbers, the decisions taken, and "start the
board with `factory` and turn on Auto, or press Run on the first story".
