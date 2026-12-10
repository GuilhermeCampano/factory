---
name: prd
description: The PRD step of factory idea - add the epic's numbered requirements, measurable success, non-goals and risks to the product's living PRD, updated in place. Use only from /factory:idea.
---

# PRD: the requirements

The product keeps one living PRD, as `bmad-prd` does: each epic adds to it rather than writing a brief of its own.
Stories will name the requirement ids they serve, and `factory ready` checks every one is served. Read the format
first: `factory format prd`. The path is `prd` in factory.json (default `docs/product/PRD.md`); create it on first use,
with `## Product` and `## Users` drawn from the README and what exists.

## Steps

1. Read the forge brief, its verdict and its smaller version: they set the scope. Read the PRD as it stands, so new
   requirements neither repeat nor contradict old ones. Set the PRD's `status: draft`.
2. **Requirements.** Add one `### <Area>` under `## Requirements` (or extend the area the epic belongs to). Number on
   from the highest id in the file: `- FR-<n> <who> <can or must> <behaviour>. (<CODE>)`. Each is testable: someone
   could say yes or no to it. Add `NFR-<n>` lines for the qualities the epic must keep (speed, privacy, limits,
   accessibility). A changed requirement keeps its id and gains `(changed by <CODE>)`; never renumber.
3. **Success.** Under `## Success`, what is measured, the target, and how it is read. Something you can count, never
   "users like it".
4. **Non-goals and risks.** What the epic deliberately leaves out, each with `(<CODE>, D<n>)` when a decision set it;
   each risk with what it would cost and what holds it down.
5. **Changelog.** One line: the date, the code, the ids added or changed. Add the code to `epics`.
6. Run the review lenses on the new section. Show the owner the requirements, success and non-goals; the scope and any
   requirement that changes behaviour are theirs to confirm. Then set `status: current`.

The step's artifact link in the epic points at the area: `[PRD](<path>#<area-anchor>)`, and its outcome names the ids
(`FR-14 to FR-19, NFR-6`).
