# Changelog

What changed in each release of the factory. A target repo pins one with `npx github:GuilhermeCampano/factory#v0.1.0`.
Releases follow [Semantic Versioning](https://semver.org); before 1.0, a minor version may change `factory.json` or the board.

## [Unreleased]

### Added

- SECURITY.md (private advisories, what counts) and CONTRIBUTING.md; CI scans the whole history for secrets with gitleaks.
- Retros: `/factory:idea <slug> --step retro` (the `retro` skill, offered on the epic's page once every story is merged) writes `docs/epics/<slug>/retro.md` with sourced findings, action items and the owner's acceptance, and makes an issue of each approved action item. `factory retro <slug>` gathers what it reads (each story's spec and review log, evidence, the deferred work it found or resolved, cost and time); `factory actions` lists every retro's action items, which `factory idea` reads before it plans the next epic.
- Back to planning: a Planner question that the epic's UX or architecture should have settled (`type: design`, with `step: ux` or `architecture`) stops the card off the line ("back to planning: UX") and goes to the epic: a `Factory · design question` comment on the epic issue and a "Back to planning" list on the epic page, each with the `/factory:idea <slug> --step <step>` command. The idea skill settles those questions in that step and answers the story with `replan: …`, which releases the card. A story outside any epic keeps the question on its own card.
- Slices become issues: a Planner that finds a story too big answers `split` with its `slices` (title, value, criteria, the slices each needs first). The card stops on "approve the split"; on `a` the factory creates one sub-issue per slice, coded with the epic's next numbers (`PAY-03`, `PAY-04`…) and with `Depends on` lines (the first slices keep what the whole story needed), labels the parent `factory:split`, comments the list and parks the card (stage `split`, shown in Done). `b` plans it as one story. The epic page lists a split story's slices in its place.
- Triage: one Planner session rates every Inbox card that lacks a priority, size or type (`P0`..`P3`, `size:XS`..`size:XL`, `type:feature|bug|chore|docs`). The factory adds the labels it lacks on GitHub (never one the owner set), comments the row on each issue and logs the table in Activity. Auto triages new cards before it takes one; the Inbox shows a Triage button when cards are left, and size and type chips on its cards. The owner's drag still orders the Inbox.
- Features: stories that only make sense together are grouped. The stories step writes an epic's `## Features` (name, stories in journey order, the journey in one sentence), `factory ready` checks each has two or more of the epic's stories, none twice, and a journey, and the hand-off creates one issue per feature labelled `feature` with `Journey:` and `Stories: #n, #m` lines. A feature is never a card; the epic page lists each feature with how many of its stories are merged, and a story's card names its feature.
- The Planner reads the repo's truth before it plans: `context` in factory.json lists the sources (path, what each one is for, or `archive: true` for history only) in their order of precedence, and the plan prompt names the ones that exist on the branch. Without `context`, it lists CLAUDE.md, AGENTS.md and the PRD, EXPERIENCE, DESIGN and architecture docs. When two sources disagree the higher one wins and the spec names the clash under `## Assumptions`; an archive never settles a question.
- `factory idea` conducts one skill per step (`forge`, `prd`, `ux`, `mockup`, `architecture`, `stories`, `handoff` in `plugin/skills/`), each writing its own artifact; a draft gets an adversarial and a prose review lens before the owner reads it; `--step <step>` reruns one step and marks the later ones stale; the hand-off waits for `factory ready`. `factory format <kind>` prints an artifact's format, and the formats ship in the package. factory.json accepts `prd`, `design`, `experience`, `architecture` and `designReferences` (the schema refused them before).
- `factory ready <slug>`: the readiness check before an epic's hand-off. Every requirement the epic added is served by a story, every UI story has a screen, the epic's architecture decisions are recorded, no step is open or stale and no question is undecided; it lists each gap. The epic's stories table gains a `Layer` column (`ui`, `api`, `data`, `infra`, `docs`).
- `docs/format/`: the reference for every artifact the factory reads or writes (epic, forge brief, PRD, DESIGN, EXPERIENCE, architecture, spec, evidence, retro, deferred work), each with its frontmatter, its sections and a full example. Each format is versioned (`format: factory/<kind>@1`).
- JSON Schemas for every artifact in `schemas/`, and `src/format.ts`, which checks a file against its schema and names the line and rule of each problem. The Planner now writes the spec's frontmatter (`status`, `baseline`, `review_round`, `impact`), and the board reads the impact from it.
- `factory validate [path ...]` checks the repo's artifacts against their formats and prints `file:line: rule: message` for each problem (exit 1), with GitHub Actions annotations, `--json` and `--skip-old`.
- The factory keeps each v1 spec's history on its branch: `status` as the card moves, a `## Review log` round when each review or fix round ends (findings by bucket, with the Builder's fixed or rejected verdicts) and the `## Run result` at hand-off, pushed with the hand-off. The Reviewer reports `findings` and `reviewers`, and the Builder can reject a fix item with a reason (`rejected`).
- One spec reader (`src/spec.ts`) for the board and the validator: sections, Why, impact (v1 frontmatter or an older `Impact:` line), tasks, QA matrix and history, pinned by golden fixtures in `test/golden/spec/`. Headings inside fenced code are no longer read as the spec's own.
- Plan is gated: a spec that fails `factory validate` goes back to the Planner once with the errors, and a second failure stops the card (`spec invalid`) before Build.
- `factory migrate [--write] [--status <s>] [path ...]` carries specs and evidence from before v1 up to the current formats: a diff first, then `--write` rewrites and validates them.
- The deferred-work log: each deferred or pre-existing review finding becomes `docs/deferred/DW-<n>.md` on the story's branch (`logged as DW-<n>` in the Review log). A spec whose code map touches an open item must list it under `## Deferred items` (the Plan gate checks), and one taken in is marked resolved by the story's PR at hand-off.
- **Changed:** `evidence.json` is `factory/evidence@1`: it gains `format`, `code` (the story's code) and `score`, every case needs its `check` and `proof`, and the code excerpts moved from `code` to `excerpts` (the evidence page still reads older files).
- `owners` in factory.json (default: the repo's owner). Only an owner's reply releases a stop, and a stranger's issue reaches the Inbox only once an owner adds the inbox label.
- State is written atomically with a version and migrations, and a second server on the same repo exits instead of sharing it.
- A factory killed mid-stage resumes the agent's saved session on restart, and its GitHub comments are posted once.
- The loop reads GitHub with one GraphQL query per tick, whatever the number of cards, and backs off on a rate limit (the board shows until when).
- `cardBudgetUsd` caps one card. A card or day cap now stops a running session (the card stops on `budget`; a raised cap and "continue" resume it), and each stage logs minutes, tokens and cost. Cost is counted once per session: the SDK's running total was added again on every result.
- The Reviewer and the Verifier are read-only in fact: no editing tools, a shell guard, git hooks in the worktree and no push URL while they run; anything they change is undone. **Breaking:** agents get an allowlisted environment, so a variable your tests need must be listed in `agentEnv` in factory.json.
- Settings is an editable page (`#/settings/<section>`): the repository's base branch and Inbox label, each agent's model and effort, the checks, and the budgets and limits. Every change is checked against `schemas/factory.schema.json` with the rest of the file before it is written to factory.json, and the next step uses it. The crew's choices are saved under `crew` in factory.json, only where they differ from `agents/<name>.md`. The server also names any field of factory.json the schema refuses when it starts.
- Mermaid comes with the factory (a dependency, served at `/vendor/mermaid.min.js`), so the board draws an epic's diagrams with no network. It was loaded from a CDN, and offline or behind a firewall the diagrams showed as code.
- Activity (`#/activity`): one log of what the crew and you did, grouped by day, with filters for your decisions, deploys, errors, one card and one person, kept in the address. Stations, stops, answers, merges, Auto, runs, pauses, settings and errors are written to `.factory/activity.jsonl` (`GET /api/activity`), which survives a restart and is trimmed to the newest 5000 lines past 2 MB.
- Every page of the board has a screenshot baseline at 1280 and 390 wide (`e2e/visual.spec.mjs`, on the demo data), next to the axe scan. CI's `e2e` job runs in Playwright's own image so text draws the same each run; the `refresh-baselines` label on a PR remakes them there.
- The fonts come with the factory (`@fontsource`, served at `/vendor/fonts.css`), like Mermaid: the board and the evidence page no longer load Google Fonts.
- The epic page's UX tab shows a card per screen (its states as chips, those that can't happen struck through, its stories and a link to its mockup), then the journey with who acts at each step. The Architecture tab shows the diagram with a legend of its marks and an Enlarge view to pan and zoom, the Data table and each contract with its method or event. On a phone the tabs stay on one row and Progress follows the tab. EXPERIENCE gains optional `Stories:` and `Mockup:` lines per screen, and contracts start with their kind and target (`docs/format/`).
- Proof on the card: a started card shows its agent's last log line and its newest screenshot with a count (`line` and `proof` on each board card); its Session tab lists every screenshot, newest first, and a screenshot or an evidence case's picture opens full size in the board, ← and → to step.
- Settings estimates the cost of a change to an agent's model or effort before you save it ("About $0.90 more per story, from 4 past stories"), from the sessions of past stories; each session in a card's timeline now records its model and effort. On a phone the save bar sits above the tab bar.
- The phone board shows one station at a time, picked from a slim track of stations with their counts or by swiping, with the station's agent under its cards. It opens on the first station where an agent is at work.
- One transition table (`src/transitions.ts`): a move not in it throws. `docs/pipeline.md` shows it as a diagram (`npm run docs:pipeline`).

## [0.1.0] - 2026-12-09

The first release, the foundation of the roadmap's Phase A.

### Added

- A crew of four agents (planner, builder, reviewer, verifier) turns GitHub issues into reviewed, verified pull requests on a local board. It never merges.
- Epics from `/factory:idea`, with per-epic ticket codes such as `BOOK-01`.
- `npm run demo`: the board with sample data against a fake `gh`.
- `factory --version`.
- CI on every pull request: typecheck, lint and format, the pipeline tests on scripted agents, and the board in a real browser with an axe scan.
- A release workflow: a `v0.x.y` tag publishes a GitHub release with its changelog entry.

### Changed

- The server is strict TypeScript, compiled to `dist/` on install, and split into modules with one job each.
