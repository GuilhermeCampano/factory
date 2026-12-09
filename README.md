# Software factory

You write GitHub issues. A crew of Claude Code agents turns each one into a merged PR: **plan → build → review → verify**. Each card gets a spec first, and everyone after the Planner works from it. You are the fifth member of the crew: you only decide, approve and merge.

Every agent is a real Claude Code session, run through the Agent SDK on your Claude Code login. You can watch it, message it, interrupt it, or open it in your terminal and take over.

```
board (browser, installable) ── factory server ── Agent SDK ── Planner · Builder · Reviewer · Verifier
                                     │                          (each card in its own git worktree)
                                     └── gh: issues, comments, labels, PRs
```

![The board: the crew at the top, what waits on you on the right, and a column per station](docs/screenshots/board.png)

| A card waiting on you | An agent at work | Dark theme |
|---|---|---|
| ![The Builder stopped to ask a question, with the recommended answer picked](docs/screenshots/answer-a-question.png) | ![The Builder's live session, with Send and Interrupt and tell](docs/screenshots/agent-session.png) | ![The board in the dark theme](docs/screenshots/board-dark.png) |

These screenshots come from the design prototype, with sample data. The board itself now has this look.

## Run it in a repo

Run it inside a clone of the repo, with `gh auth login` done and Claude Code signed in:

```sh
npx github:GuilhermeCampano/factory#v0.1.0   # a release; or: clone this repo, npm install, npm link, then `factory`
```

Pin a release tag so the factory a repo runs only changes when you move the tag; `factory --version` says which one runs. What each release changed is in `CHANGELOG.md`.

On first run it:

- writes `factory.json`, guessing the setup and verify commands from `package.json`. Check them, then commit the file.
- adds `.factory/` (state, logs, worktrees) to `.gitignore`.

State survives a crash. `.factory/state.json` is written to a temporary file and renamed into place, so a kill never leaves half a file. It carries a schema version that a newer factory migrates, and a file it can't read stops the factory instead of being overwritten. Only one factory runs per repo: a second one exits and names the first one's pid. A lock left behind by a crash is taken over.

A restart carries on where the factory stopped. A card whose agent was cut off resumes that agent's saved session, with Auto on or off. A stop that may not have reached GitHub gets its comment and label. Comments a restart could repeat (a stop, an answer, the hand-off) carry a hidden marker, so each one is posted once.

The server is TypeScript (`src/server.ts`, strict). npm compiles it to `dist/` on install (`prepare`), so `npx` and `npm link` both run the compiled copy; after changing the source, `npm run build`.

Then it serves the board at http://localhost:4400. You get one board per repo; give a second repo another `port` in its `factory.json`.

## From an idea to an epic

```sh
factory idea "let customers use discount codes"
```

This opens your own Claude Code session with the factory's skills loaded, on `/factory:idea`. It questions the idea, writes a brief to `docs/epics/<slug>.md`, and settles the screens and data decisions with you, one question at a time. Then it splits the work into stories with acceptance criteria and creates an **epic**: a parent issue labelled `epic`, with one sub-issue per story. A story that needs another one first says `Depends on: #n`, and Auto doesn't take it until that issue closes. To resume, run `/factory:idea <slug>`. On the board, **Epics** in the header lists them; each epic has its own page with the brief in tabs (its diagrams drawn, its mockups linked) and where each story is. Parents labelled `idea`, from before epics had their name, still count.

## The board

- **Stations, not GitHub columns.** The columns are Inbox → Plan → Build → Review → Verify → Merge → Done. Card state lives in `.factory/`, not in a GitHub Project.
- **Inbox:** every open issue (or only those with `inboxLabel`). It's sorted by a `P0`–`P3` label (`P1` or `priority:P1`); drag cards, or press Alt+↑/↓, to set your own order.
- **The crew:** each agent works on one card at a time, so up to four cards are in flight. A card that needs a busy agent waits its turn ("Waiting for the Builder").
- **Auto** takes the top Inbox card whenever the Planner is free, until `dailyBudgetUsd` is spent.
- **Your turn** (top right) holds everything waiting on you:
  - questions, with the recommended option already picked
  - plan approvals, for high-impact changes
  - PRs ready to merge, with their review, verification and CI state
  While a card waits on you, its agent moves on to other cards. Stops are posted on the issue too, so a reply in a GitHub comment works.
- **A card** opens in a side menu with the station track, the spec (summary, tasks, QA matrix), the evidence, the PR, and the agent's live session:
  - **Send** queues your message for after the agent's current step.
  - **Interrupt and tell** stops that step and delivers the message now.
  - **Pause**, **Continue**, and **Open in terminal**, which copies `claude --resume <session>`.
- **An agent** opens its own side menu: what it's doing now, what it follows (its prompt and the only tools, skill and servers it gets), and the cards in line for it.
- **Keys:** arrow keys move one cursor over the crew, your turn and the cards, Enter opens, Esc closes. The bar at the bottom says what the cursor is on. Light and dark themes switch from the header.
- **Notifications:** turn them on once. You get a desktop notification whenever something lands on your desk. Install the board as an app from the browser's address bar for its own window and Dock icon.

## The pipeline

| Station | Agent | Does |
|---|---|---|
| Plan | Planner (Opus, high) | `factory:plan` writes the spec to `docs/specs/issue-<n>-<slug>.md`: acceptance criteria, tasks, a QA matrix; rates the impact |
| Build | Builder (Opus, medium) | `factory:build`: one task at a time, a test per unit or component row, draft PR; it also fixes what review and verify send back |
| Review | Reviewer (Sonnet, high) | `factory:review`: four reviewers in parallel (blind, edge cases, verification gaps, acceptance against the spec); it checks every finding itself and sends back only the real blockers; posts nits and a walkthrough for you |
| Verify | Verifier (Sonnet, medium) | `factory:verify`: proves every criterion and QA case with the proof its check names, in a browser at phone and desktop widths when the UI changed; the score goes into the PR, and every case with its proof, screenshots, requests and answers, and the data before and after onto the card's evidence page (`/evidence?n=<n>`), with the code that decides the outcomes |
| Merge | You | the server has marked the PR ready; you merge on GitHub, and the card moves to Done. The spec stays in `docs/specs/` as the record |

**Stops** (a `Factory · needs you` comment plus the `factory:needs-human` label):
- plan questions
- approval of a high-impact plan
- a builder question
- review questions
- anything still failing after `maxFixRounds`

**Who can give the factory work.** Only an issue an owner opened, or one an owner gave `inboxLabel`, reaches the Inbox and so an agent. For someone else's issue, the factory checks who added the label on the issue's events, so the issue's author cannot label their own issue in. Without `inboxLabel`, other people's issues never reach the Inbox.

Answer a stop on the board, or by commenting on the issue. Only a comment from someone in `owners` (default: the repo's owner) answers it; anyone else's comment is logged on the card as ignored and the stop stays. On a repo owned by an organization, list the people who may answer in `owners`, or answer on the board.

The factory never merges or deploys.

## What each agent can use

Agent prompts live in `agents/*.md`. Their frontmatter sets the model, the effort, and everything the agent can use. The factory's own skills live in `plugin/skills/`.

| Agent | Tools | Skill | MCP |
|---|---|---|---|
| Planner | read, search, shell, write, web | `factory:plan` | none |
| Builder | read, search, shell, write, web | `factory:build` | none |
| Reviewer | read, search, shell, subagents (no editing, and neither can its subagents) | `factory:review` | none |
| Verifier | read, search, shell, stop its own background tasks (no editing) | `factory:verify` | Playwright, a headless browser; screenshots go to `.factory/evidence/<n>/` |

Agents load the repo's own `CLAUDE.md` and `.claude/settings.json`, and nothing personal: none of your skills, plugins, hooks, MCP servers or memory. The browser is your installed Chrome.

The skills adapt ideas from [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) (MIT): the spec's boundaries and code map, the edge-case matrix, and the review's four reviewers and triage. They are rewritten for this workflow.

## `factory.json`

See `factory.example.json`: `repo`, `base`, `setup`, `verify`, `devServer`, `inboxLabel`, `highImpact`, `dailyBudgetUsd`, `permissionMode` (agents run unattended, `auto` by default), `maxFixRounds`, `port`, `owners` (GitHub logins whose comments may answer a stop).

## Not ported from Saolora's factory (yet)

Later: a journey run across the stories of one feature once they all merge, and evidence pages that open from GitHub (today they live on the board). Not planned yet: triage and the post-deploy watch.

## Releasing

Add what changed under `## [Unreleased]` in `CHANGELOG.md` as you go. To release: rename that heading to `## [0.x.y] - <date>` (with a fresh `## [Unreleased]` above it), set the same version in `package.json`, merge, then tag `main` with `v0.x.y` and push the tag. The Release workflow checks the tag against `package.json`, runs the checks and publishes a GitHub release with that entry as its notes.

## The code

`src/server.ts` is the entry. The rest is one module per job, none over 300 lines: `config` (the repo and factory.json), `github`, `state` (state.json, logs, live updates), `crew` (the agents and their turns), `runner` (one agent session), `answer` (its schema), `stops`, `pipeline` (the stages), `loop`, `views` (what the page reads) and `http`. `types` holds the shared records.

`npm run demo` serves the board with sample data (two epics, a card in every station, a stop waiting on you) against a fake `gh`, at http://localhost:4410. It needs no GitHub repo, and no agent runs unless you press Run.

## Check

`npm run typecheck` runs `tsc --noEmit`. `npm test` compiles the server, then runs two suites. `test/pipeline.test.mjs` runs the whole pipeline on fakes: a scripted Agent SDK (`test/fakes/sdk.mjs`, swapped in by a module hook, so no test calls a real model) and a fake `gh` that keeps issues, comments, labels and PRs in a file. It covers every stage, every kind of stop and its answer (on the board or as a GitHub reply), fix rounds up to stuck, and a merged PR moving the card to Done. `npm run e2e` opens the board in Chromium with Playwright, on the same fakes (`e2e/`): it answers a stop by keyboard alone, opens and closes a card, and runs an axe scan (WCAG 2.1 A and AA) of every page at 1280 and 390 wide, which must find nothing. CI runs it as its own `e2e` job. `test/smoke.mjs` runs the server against a fake `gh` in a fresh folder. It checks:

- first-run setup (it adds nothing to the repo but `factory.json` and a `.gitignore` line)
- the board and the Inbox order
- the tasks and QA matrix read from a spec
- the evidence page, and that its screenshot route serves nothing outside the card's evidence folder
- each agent's limits
- the local-only guards (Host, Origin and JSON content type, since a message here runs an agent)

`npm run lint` runs ESLint (the server with typescript-eslint's strict type-checked rules, the tests and the scripts inside the board's pages) with zero warnings allowed, then checks Prettier's formatting; `npm run format` fixes what it can. Markdown is left alone, since agent prompts live there.

GitHub Actions runs the typecheck, lint and format, and the tests on every pull request and on `main` (`.github/workflows/ci.yml`, one job named `check`, at most 5 minutes). Make `check` a required status check in the repo's branch protection so a failing run blocks the merge.

## License

[MIT](LICENSE). The skills adapt ideas from BMAD Method, also MIT (see above).
