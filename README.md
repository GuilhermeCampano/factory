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
npx github:GuilhermeCampano/factory      # or: clone this repo, npm install, npm link, then `factory`
```

On first run it:

- writes `factory.json`, guessing the setup and verify commands from `package.json`. Check them, then commit the file.
- adds `.factory/` (state, logs, worktrees) to `.gitignore`.

Then it serves the board at http://localhost:4400. You get one board per repo; give a second repo another `port` in its `factory.json`.

## From an idea to an epic

```sh
factory idea "let customers use discount codes"
```

This opens your own Claude Code session with the factory's skills loaded, on `/factory:idea`. It questions the idea, writes a brief to `docs/epics/<slug>.md`, and settles the screens and data decisions with you, one question at a time. Then it splits the work into stories with acceptance criteria and creates an **epic**: a parent issue labelled `epic`, with one sub-issue per story. A story that needs another one first says `Depends on: #n`, and Auto doesn't take it until that issue closes. To resume, run `/factory:idea <slug>`. On the board, **Epics** in the header lists them; each epic has its own page with the brief in tabs (its diagrams drawn, its mockups linked) and where each story is. Parents labelled `idea`, from before epics had their name, still count.

## The board

- **Stations, not GitHub columns.** The columns are Inbox → Plan → Build → Review → Verify → Merge → Done. Card state lives in `.factory/`, not in a GitHub Project.
- **Inbox:** every open issue (or only those with `inboxLabel`). It's sorted by a `P0`–`P3` label (`P1` or `priority:P1`); drag cards, or press Alt+↑/↓, to set your own order.
- **The header:** Board, Epics, Deploy and Activity; **Your turn**; the **Auto** switch; and **Menu** (M), a launcher with every page, Settings, Usage, Notifications, the theme and the keys. On a phone the pages move to a tab bar at the bottom.
- **When the board can't load** (gh not signed in, no network), it says what GitHub answered, with the command that fixes it and **Try again** (R). No new card starts until it loads. If the board loses the server, it keeps the last board, says so, and reconnects by itself.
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
- **Keys:** arrow keys move one cursor over the crew, your turn and the cards, Enter opens, Esc closes. 1–4 open Board, Epics, Deploy and Activity, Y opens Your turn, M the menu, T the theme, ? every key. The bar at the bottom says what the cursor is on.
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

The factory never merges. It deploys only what you set up on the Deploy page, below.

## Deploy

**Deploy** ships merged work to each **target** (an API, a web app, infra). A target deploys with a shell command (`{env}` and `{sha}` are filled in; it runs in a clean checkout of that commit) or by starting a GitHub workflow with `environment` and `sha` inputs. It has an ordered list of environments: the first gets the latest merge on `base`, each later one gets what the one before runs.

- **Auto:** only the first environment can deploy by itself after every merge, and never one named production. It's off until you turn it on, and it never makes an environment's first deploy.
- **Ask first:** every other environment waits for you. The confirm box lists the merges that would ship and calls out database migrations.
- **Health check:** after the deploy, the factory calls the health URL until it answers 2xx or the wait runs out. A failed deploy rolls back to what ran before (or stops, if the target says so), lands on **Your turn**, and the **Deployer** (Sonnet, low, read-only) can read the log and say what failed and what to do next.
- **Edit** a target on its page, or start from a template (API, web app, infra). Each field is checked before it saves to `factory.json`.

Every deploy keeps its steps and log in `.factory/deploys/`.

## Settings and Activity

**Settings** (from Menu) edits `factory.json` from the board: the repo's branch and commands, each agent's model and effort, the checks, the deploy targets, the budget and limits. A save shows what changed and lands in **Activity**, the log of everything the crew and you did, filterable by who.

## What each agent can use

Agent prompts live in `agents/*.md`. Their frontmatter sets the model, the effort, and everything the agent can use. The factory's own skills live in `plugin/skills/`.

| Agent | Tools | Skill | MCP |
|---|---|---|---|
| Planner | read, search, shell, write, web | `factory:plan` | none |
| Builder | read, search, shell, write, web | `factory:build` | none |
| Reviewer | read, search, shell, subagents (no editing, and neither can its subagents) | `factory:review` | none |
| Verifier | read, search, shell, stop its own background tasks (no editing) | `factory:verify` | Playwright, a headless browser; screenshots go to `.factory/evidence/<n>/` |
| Deployer | read, search, shell (no editing; it only explains a failed deploy) | none | none |

Agents load the repo's own `CLAUDE.md` and `.claude/settings.json`, and nothing personal: none of your skills, plugins, hooks, MCP servers or memory. The browser is your installed Chrome.

The skills adapt ideas from [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) (MIT): the spec's boundaries and code map, the edge-case matrix, and the review's four reviewers and triage. They are rewritten for this workflow.

## `factory.json`

See `factory.example.json`: `repo`, `base`, `setup`, `verify`, `devServer`, `inboxLabel`, `highImpact`, `dailyBudgetUsd`, `permissionMode` (agents run unattended, `auto` by default), `maxFixRounds`, `port`, `crew` (per-agent `model` and `effort`), and `deploy.targets`. All of it is editable in Settings.

## Not ported from Saolora's factory (yet)

Later: a journey run across the stories of one feature once they all merge, and evidence pages that open from GitHub (today they live on the board). Not planned yet: triage, and a watch beyond the health check after a deploy.

## Check

`npm test` runs the server against a fake `gh` in a fresh folder. It checks:

- first-run setup (it adds nothing to the repo but `factory.json` and a `.gitignore` line)
- the board and the Inbox order
- the tasks and QA matrix read from a spec
- the evidence page, and that its screenshot route serves nothing outside the card's evidence folder
- each agent's limits
- that Settings and deploy targets refuse bad fields by name and save good ones, and that production asks first
- the local-only guards (Host, Origin and JSON content type, since a message here runs an agent)
