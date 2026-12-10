---
name: architecture
description: The architecture step of factory idea - make every structural decision the epic needs explicit as a numbered record with a diagram in the repo's living architecture doc, with the owner choosing each one. Use only from /factory:idea.
---

# Architecture: the structural decisions

Structural decisions are made once, written down and kept, as `bmad-architecture` keeps Saolora's architecture
spine. Skip this step, with the reason, when the epic changes no data, contract, sign-in, limit, money or
infrastructure and adds no new pattern to the code. Read the format first: `factory format architecture`. The path is
`architecture` in factory.json (default `docs/product/architecture.md`); create it on first use with `## System`
drawn from the code.

## Steps

1. **What exists.** A subagent maps the parts the epic touches: modules, tables, routes, jobs, third parties. Read the
   architecture doc's records, so a new one never contradicts an old one silently.
2. **The decisions.** List each structural question the epic raises: where data lives and its key, a contract's
   shape and errors, who may call it, limits, what happens on failure and retry, cost, privacy. For each, two or
   three options with their consequences and one recommended.
3. **The owner chooses every one.** These are always decisions: never take a recommended option without the owner.
   Batch them with "take all recommended" offered first when there are three or more.
4. **Write the records.** One `### AD-<n>: <title>` per decision, numbered on from the highest, with `Epic: <CODE>`,
   the context, the options, the decision and its consequences, and a ` ```mermaid ` diagram when it has moving parts.
   Update `## System`, `## Data` and `## Contracts` for what the epic adds; a superseded record says which one
   replaces it. Run the review lenses on the records before showing them.

The step's artifact link points at the first record (`[AD-9, AD-10](<path>#<anchor>)`), and its outcome says what
was decided in a few words.
