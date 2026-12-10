# Saolora parity matrix (MIG-01)

Every rule and feature of Saolora's in-repo factory, and where it lives in this one. The in-repo factory is
`docs/factory/README.md`, the `/epic` and `/factory` skills and the six `factory-*` agents in
GuilhermeCampano/saolora (read on 2026-12-10, `main`). Each row is **ported** (with the ticket that built it),
**changed** (ported, working differently, and why), or **dropped** (with the reason). MIG-09 removes the in-repo
factory only once every row is settled; update a row when an epic changes it.

Status of the whole: every row is built; none is proven on a real run yet. TRY-02 to TRY-04 on factory-playground
prove them, then MIG-06 and MIG-08 on Saolora.

## Loop 1: planning an epic (`/epic`)

| # | In-repo | Here | Status |
|---|---|---|---|
| 1 | Forge with `bmad-forge-idea`, after a subagent lists what the repo already says | `factory idea` → `plugin/skills/forge`; context sources from `factory.json` `context` | ported, PLAN-11, PLAN-08 |
| 2 | PRD in update mode: numbered requirements, out of scope, success measure, risks | `plugin/skills/prd`: `FR-<n>`/`NFR-<n>` in the living PRD (`prd` path, created on first use); `factory ready` checks every FR is served | ported, PLAN-01 (acceptance at TRY) |
| 3 | UX: `mockup-design` for every state at both widths, options on an artifact page, then `bmad-ux` into DESIGN.md and EXPERIENCE.md | `plugin/skills/ux` and `plugin/skills/mockup`; `factory mockups <slug>` checks frames, options and the recommendation; `designReferences` | ported, PLAN-02, PLAN-12 (acceptance at TRY) |
| 4 | Architecture in update mode; every decision is the owner's | `plugin/skills/architecture`: `AD-<n>` records with a Mermaid diagram, never a recommended option without the owner | ported, PLAN-03 (acceptance at TRY) |
| 5 | Stories: one layer each, under about 400 reviewed lines, `Depends on`, the order asked | `plugin/skills/stories`, epic stories table with a Layer column, `factory ready` | ported, PLAN-11 |
| 6 | Stories that make one learner journey are grouped under a feature | feature issues labelled `feature` with `Journey:` and `Stories:` lines | ported, PLAN-04 |
| 7 | Resumable per epic (`progress.md`), `/epic <slug> <step>` reruns one step | the idea conductor keeps each step's state; `--step <step>` reruns one and marks its dependants stale | ported, PLAN-11 |
| 8 | Only decisions reach the owner; routine checkpoints answered; "take all recommended" first | idea skill rules | ported, PLAN-11 |
| 9 | Look before you ask (PRD, epics, DESIGN, architecture, forge results, code) | context sources and precedence rules passed to every agent | ported, PLAN-08 |
| 10 | Hand-off: a plan PR, then the epic issue, story sub-issues, Project 7 | `plugin/skills/handoff`; Project items come from the mirror | ported, PLAN-11, OPS-06 |
| 11 | The owner can step in ("let me talk to Sally") | the idea runs in the owner's own Claude Code session; any step can be rerun with `--step` | changed: no persona switch, the owner just talks to the session |
| 12 | The factory takes Epic 6 (#422) only; another epic needs the skill edited | the board takes any owner-opened or owner-labelled issue | dropped: scope by `owners`, SAFE-02 |

## Loop 2: delivering a story (`/factory`)

| # | In-repo | Here | Status |
|---|---|---|---|
| 13 | `sprint-status.yaml` leads, the board mirrors it (`scripts/board.py sync`) | GitHub issues and labels are the record; Project 9 (Saolora: Project 7) is a one-way mirror | changed: no sprint-status file (decided 2026-12-09), OPS-06 |
| 14 | Gate 1 for high impact (data writes, sync, auth, quotas or limits, money, infra, wire contract) | `highImpact` in `factory.json` | ported (core); Saolora's list at MIG-03 |
| 15 | Stops only for decisions; questions typed ambiguity, contradiction, risk, scope | planner and builder answer typed questions; `src/policy.ts` decides which stop | ported, DLV-06 |
| 16 | Low impact: ambiguity questions take the recommended option, `Factory · decisions taken` | same comment, same rule | ported, DLV-06 |
| 17 | Precedence rules settle contradictions (redesign over spec, DESIGN over board, architecture over story, later decision over earlier) | `context` precedence in `factory.json`, read by the planner | ported, PLAN-08 |
| 18 | The factory never merges or deploys | ADR 0004; deploys only from the Deploy page on the owner's click | ported, ADR 0004, OPS-02 |
| 19 | Runs on the owner's machine (`/loop /factory next`) | the board server and its loop run on the owner's machine | ported, FND |
| 20 | One build at a time; two after three clean runs | `maxInFlight` (Saolora: 1) and `crew.<agent>.limit` | ported, DLV-07 |
| 21 | Commits and comments as the owner; every comment starts `Factory ·` | same prefix; only `owners` can answer a stop | ported, SAFE-01 |
| 22 | At most 3 new stories per session | `dailyBudgetUsd`, `cardBudgetUsd`, `maxBudgetUsd` per session | changed: money caps instead of a story count, SAFE-07 |
| 23 | Every stage logs minutes and tokens on the issue | timeline entries with cost, model and effort; Activity page | ported, SAFE-07, BOARD-05 (token figures checked at TRY) |
| 24 | Agents never ask the owner (`AskUserQuestion` disallowed); subagents allowed | agents answer statuses; `access` and tool limits per agent; lenses run as subagents | ported, SAFE-08, DLV-08, DLV-09 |
| 25 | Models: planner Opus high, builder Opus medium, reviewer Sonnet high, verifier Sonnet medium, evidence Sonnet high, watch Haiku | model and effort per agent in `agents/*.md`, overridable in Settings → Crew | ported, BOARD-04 |
| 26 | A worktree per story, `feature/<key>`, `bugfix/` for bugs, `task/` for tasks | worktree per card; `branch` template (`{type}/{code}-{slug}` for Saolora) | ported, DLV-02 |
| 27 | Planner's value check ("still needed?") | plan skill, step 1 | ported, PLAN skill |
| 28 | QA matrix by category (H, W, F, E, I, A, P), each row naming its check (U, C, E, S, A, Ev) | spec@1 matrix; the verifier fails a category neither filled nor `n/a` | ported, FMT-01, FMT-02 |
| 29 | `scripts/board.py plan` copies the spec into the issue | the spec lives in `docs/specs/`; the board and the epic page show it | dropped: one copy, in the repo (FMT) |
| 30 | Builder: `bmad-build-auto`, only related tests while building, no e2e | build skill; path-scoped `verify` checks | ported, DLV-01, DLV-08 |
| 31 | Builder skips the skill's review layers (the reviewer reviews once) | the builder runs a short self-review with the lenses, then the reviewer | changed: catches cheap mistakes before a review round, DLV-08 |
| 32 | Builder never guesses: stop with a typed question, `wip(<key>)` commit | build skill `question` status | ported, DLV-08 |
| 33 | Builder sets the story's `sprint-status.yaml` line to done | no sprint-status file | dropped (see 13) |
| 34 | Over-big spec: planner proposes slices; owner adds them to `epics.md` | `split` status, slices become sub-issues with the epic's next codes; `maxTasks` sends a big spec back | changed: the factory makes the slices, PLAN-06, DLV-08 |
| 35 | Owner changes design mid-build: stop the builder, keep `backup/<key>-wip`, replan | `factory:change` label and `Spec changed:` line stop the card; replan, rebuild on the same PR | ported, PLAN-10 |
| 36 | `needs-ux` / `needs-architecture` labels send a story back to loop 1 | a `design` question stops the card and reruns `--step ux` or `architecture` | changed: one stop kind, PLAN-07 |
| 37 | Review before verify; blockers back to the builder, reviewed again | same order (`docs/pipeline.md`) | ported, SAFE-05 |
| 38 | Reviewer: `bmad-code-review` (Blind Hunter, Edge Case Hunter, Acceptance Auditor), nits as PR comments, the owner's walkthrough | review skill with the same reviewers plus structure and repo lenses; walkthrough | ported, DLV-09 |
| 39 | Verifier proves every row with the check it names; changes no code | verify skill; verifier is read-only | ported, EVD, SAFE-08 |
| 40 | PR evidence page in the Feature Evidence artifact, case table in the PR | evidence page in the PR and on the board; the owner's session publishes the artifact | changed: headless sessions can't publish artifacts (ADR 0005), EVD-01..03 |
| 41 | Two fix rounds at most (reviewer, verifier and CI together) | `maxFixRounds` 2 | ported (core); CI rounds count since DLV-05 |
| 42 | Refresh e2e baselines before hand-off on a UI change | `handoff.workflows` with `paths` | ported, DLV-04 |
| 43 | Mark ready; Auto-fix CI failures and conflicts | the loop fixes red required checks and conflicts on merge-stage cards | ported, DLV-05 |
| 44 | Hand-off comment `Factory · ready for you` and a phone push | same comment; ntfy push | ported, OPS-01 |
| 45 | Journey evidence once every story of a feature merged; `Ev` rows; failure → fix card or accept | journey card at stage `journey`, verifier on the base branch | ported, EVD-04 |
| 46 | `/factory evidence <n> live` on `--live` | `live` in `factory.json`, owner-started, capped | ported, EVD-05 |
| 47 | Triage sets type, Priority and Size, no stop | labels `P0-3`, `size:*`, `type:*`; Auto triages new cards first; the mirror writes Priority and Size | ported, PLAN-05, OPS-06 |
| 48 | GitHub issue types (Feature, Task, Bug) | `type:*` labels | changed: labels read over REST and work in every repo |
| 49 | Next: watch due, tidy worktrees, owner replied, unfinished story, evidence due, new story | the loop: watcher windows, worktree removal after merge, replies, resume, journey cards, top card by priority skipping open `Depends on` | ported, SAFE-04, OPS-04, EVD-04 |
| 50 | Stop = `Factory · needs you` comment, `factory:needs-human`, push; reply `1b 2a`, `all recommended`, `approve` | same | ported, SAFE-01, OPS-01 |
| 51 | Watch the day after a deploy (PostHog errors, CloudWatch alarms) | release watcher over 1 h, 24 h and 72 h windows, PostHog, AWS and Anthropic sources, findings as `watch` issues | ported, OPS-04, OPS-11, OPS-12 |
| 52 | Verifier's own stack on 5190 and 8010, fake mode, never 5173 | `devServer.services` on free ports | ported, DLV-03 (Saolora's services at MIG-03) |

## Board

| # | In-repo | Here | Status |
|---|---|---|---|
| 53 | Columns Backlog, Ready, In progress, In review, Done from `sprint-status.yaml` | the mirror maps stations to the Project's Status | ported, OPS-06 |
| 54 | `Story` text field with the story id | the code is in the issue title (`CODE-NN: …`) | dropped: one place for the code |
| 55 | `scripts/board.py move`, `plan`, `selftest` | the factory moves cards itself | dropped |
| 56 | GitHub's own Project workflows (item closed or PR merged → Done) | they fight the mirror; the factory names them once in Activity | changed: turn them off on Project 7 at MIG-08 |
| 57 | Kanban view hides epics with `-label:epic` | epics are never cards; the board's Epics page | ported, BOARD-03 |
