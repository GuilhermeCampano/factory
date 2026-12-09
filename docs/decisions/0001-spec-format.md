# 0001. Specs are the factory's own artifacts, made formal

- **Status:** Accepted, 2026-12-09 (owner's decision)
- **Tickets:** FMT epic (#24)

## Context

Every card the Planner takes ends in a spec that the Builder builds and the Reviewer and Verifier check against. The spec is the contract between the agents and the owner, so its shape has to be stable and checkable.

The first commit (29ad5e8) used OpenSpec. It was dropped three hours later (b64fe0a) in favour of the factory's own skills writing `docs/specs/issue-<n>-<slug>.md`: OpenSpec needed installing into every target repo, and its change and archive flow did not match one spec per card. Saolora plans with BMAD, whose output (`_bmad-output/`) is long, written for a human-led process, and has no schema.

Today the factory's own specs have a known shape (acceptance criteria, tasks, a QA matrix) but nothing enforces it: a spec that misses a section is only found when an agent stumbles on it.

## Decision

The factory keeps its own artifacts (idea brief, epic, spec, tasks, proposal) and makes them formal:

- each artifact has versioned frontmatter (`format: factory/spec@1` and so on);
- each version has a JSON Schema in the repo;
- `factory validate` checks a file or a folder, and the Planner's output is validated before a card leaves Plan.

BMAD output in Saolora becomes a read-only archive once Saolora moves onto the factory; it is not converted.

## Consequences

- Agents and the board can rely on fields instead of guessing from headings.
- A format change is a new version with a migration, not a silent edit.
- The factory owns a small format and its tooling (schema, validator, docs) instead of tracking an outside project.
- Nothing has to be installed into a target repo: the skills load from the factory's plugin.

## Options considered

- **OpenSpec.** Tried first and dropped: an install per repo, and a workflow shaped around changes rather than cards.
- **BMAD artifacts.** Already used in Saolora, but long, unschematised and tied to an interactive process.
- **Own artifacts, informal.** The state before this decision; cheap, but nothing catches a malformed spec.
