# 0009. Two gates the factory runs itself: Gate A before Review, Gate B before you merge

- **Status:** Proposed, 2026-12-23
- **Tickets:** the owner's review of a day of Saolora runs: the Builder was 62% of the spend, much of it reading test logs, and size and bundle failures surfaced only at Merge, after a review and a verify had already run

## Context

Until now the checks (`verify` in factory.json) reached the agents only as text in their prompts. The Builder ran them with its own Bash tool, often several times a round, and every line a test printed entered its context and was read again on each later turn, at Opus rates. The Verifier often ran the unit tests again. Nothing ran a check by script before Review, so the Reviewer and the Verifier could spend a round on code that a type check would have refused. The only script-run checks were CI on the handed-over PR (GitHub Actions, or `localCi`), in Merge, and a red CI sent the Builder a link to the whole log.

## Decision

1. **Gate A, a stage of its own between Build and Review.** With factory.json `gate` (`checks`, a list like `verify`, path-scoped the same way), every Builder round (the build, and each fix for review, verify, CI or the owner) goes to `gate` instead of straight to `review`. The factory runs the checks in the card's worktree, one gate at a time on the machine, with no agent: the output goes to `.factory/log/gate-<card>-<sha>.log`.
2. **The LLM never reads a whole log.** A pass is one line in the activity (`Gate A passed on abc1234: 6 checks in 412 s, no tokens spent.`). A failure sends the Builder, in its own session, one item per failing check with only its failing lines (the lines that name an error or a place in the code, with a little context, and the tool's summary; at most `maxLines`, default 150, shared between the failing checks) and the log's path, to read only if those lines are not enough.
3. **Flaky is not failing.** A failing check runs again up to `retries` times (default 2). One that then passes is marked flaky on the card and the activity, and does not go back to the Builder.
4. **Its own count.** Gate rounds don't use `maxFixRounds`; after `maxRounds` (default 2) failures in a row the card stops for the owner with the failing lines. "fixed" or "retry" runs the gate again on the branch as it is; other words go to the Builder.
5. **A head runs once.** A head that passed is never run again (a restart, a review fix that pushed nothing). Uncommitted or untracked files left in the worktree fail the gate (`strays`, default on), so stray build output never reaches a PR.
6. **Gate B is the CI that already runs in Merge, named.** It stays the full CI (the slow e2e suite and every baseline) on the exact head to be merged, once per head. With `localCi`, a red head's Builder fix now gets the failing lines of `.factory/log/ci-<sha>.log` the same way, not a pointer to the whole log.
7. **No `gate`, no change.** A repo without it moves from Build to Review exactly as before.

## Consequences

- The Reviewer and the Verifier only see code that passes every deterministic check, so they spend their turns on judgment.
- The Builder's and the Verifier's prompts can stop asking for full suites (a follow-up change), since the gate owns them.
- Gate A costs machine time, not tokens: a project should put its fast, deterministic checks in it (types, lint, format, build, size, unit tests with coverage, the changed e2e specs) and leave the full e2e suite to Gate B.
- A card spends a little longer between Build and Review. The checks run one card at a time, so two cards don't fight over one machine's CPU.

## Options considered

- **Keep the checks in the agents' prompts.** The cost this decision removes.
- **Run local CI in full before Review.** It is the slowest job and screenshot changes are expected while building; once on the final head is enough.
- **A hook the Builder calls.** The agent would still wait on the output and read it; the point is that no agent does.
