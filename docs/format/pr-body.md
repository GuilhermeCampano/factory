# PR description

How the factory's pull requests are described. The Builder supplies what only it knows, as `prBody` in its answer
(`src/prbody.ts`, schema `PR_BODY` in `src/answer.ts`); the factory computes the rest (the checks table, the QA score
and the evidence link) and writes the body at the build and at the hand-off. It is not a file in the repo, so it has
no frontmatter or schema check.

- **Say it once.** A section appears only when it has something to say: never an empty heading. The evidence report is
  the one place for per-case proof, so the PR never repeats it.
- **Old answers still work.** A Builder answer without `prBody` (or without a usable `does`) keeps the Builder's own
  body, with `Closes #<n>` added, the Evidence section and the Repo rules section, as before.

## Fields

`prBody` in the Builder's answer: all optional but `does`; an unusable field is dropped and logged.

| Field | Type | Becomes |
| --- | --- | --- |
| `does` | string | the first line: one plain sentence a person who has not seen the issue understands |
| `major`, `minor` | strings | **Changes**: behaviour, contracts, data and files that matter; renames, copy, tests, docs, small config. One line each, with the file or area |
| `risk` | `{ touches, harm, rollout, rollback }` | **Risk and rollout**: what it touches (auth, data, API contract, UI, infra), whether it can lock someone out or lose data, the rollout order, how to roll back. **Needs you** is added from the evidence's `for-you` cases |
| `verified` | `{ command, result }` list | the verify commands in **Checks**, with counts |
| `decision` | string | **Decision and trade-off**: why this approach, what was rejected |
| `outOfScope` | strings | **Out of scope**, linked to the next card or deferred item |
| `lookClosely` | `{ where, why }`, at most 3 | **Look closely here**, `file:line` and one line. Without it the review's open findings that name a place are used |
| `beforeAfter` | string | **Before and after**: two screenshots for a UI change, an example request and response for an API change. When the PR changes screenshot baselines (factory.json `evidence.baselines`), the factory puts `<n> screens change: see Before / after in the evidence report.` first in this section |
| `tryByHand` | strings | **Try it by hand**, 3 or 4 steps; shown only when a case is `for-you` |
| `config` | strings | **Config, data and migrations**: a new env var, flag, table or schema change, its default and the deploy order |
| `leftForLater` | strings | **Left for later**, linked deferred items |
| `size` | string | with the diff over about 400 lines: **Size**, whether it was split into slices |

## Layout, in order

1. `Closes #<issue>` and **What this does**.
2. **Changes**: **Major**, then **Minor**.
3. **Risk and rollout**.
4. **Checks**: a table (check, result, where it ran: `CI`, or `local` when GitHub Actions is down and `scripts/ci-local.sh --post` posted the statuses), the commit, the verify commands, the hand-off workflows. Filled from the head's commit statuses once they have finished (never before, never invented), and refreshed when the head changes.
5. **QA matrix**: the headline `<n> pass · <n> partial · <n> for you · <n> fail of <total>`, counted from the evidence record; every case that is not a pass on its own row with the reason; passing cases as a count per group (one row each when there are 8 cases or fewer); the report's link.
6. Optional sections as above, then **Repo rules**: only the rules the Builder spoke to, one line each; rules it marked `n/a` share one line, and a rule it did not mention is left out (the activity log still notes it).
7. The `Generated with Claude Code` footer.

## Example

A Builder answer's `prBody`:

```json
{
  "does": "Lets the learner sort the list by date.",
  "major": ["api/list.py: new `sort` query parameter"],
  "minor": ["copy in en.ts"],
  "risk": { "touches": ["API contract"], "harm": "No lock-out; no data written.", "rollout": "API first, then web.", "rollback": "Revert the PR." },
  "verified": [{ "command": "npm test", "result": "312 passed" }],
  "decision": "A query parameter, not a new route: the route's answer is unchanged."
}
```
