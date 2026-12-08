# Software factory

You write GitHub issues. A crew of Claude Code agents turns each one into a merged PR through [OpenSpec](https://openspec.dev): **plan → build → review → verify**. You are the fifth member of the crew: you only decide, approve and merge.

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

These screenshots come from the design prototype, with sample data. The board in `public/` still has its first, plainer style until the new look is ported.

## Run it in a repo

Run it inside a clone of the repo, with `gh auth login` done and Claude Code signed in:

```sh
npx github:GuilhermeCampano/factory      # or: clone this repo, npm install, npm link, then `factory`
```

On first run it:

- writes `factory.json`, guessing the setup and verify commands from `package.json`. Check them, then commit the file.
- runs `openspec init --tools claude` if the repo doesn't use OpenSpec yet.
- adds `.factory/` (state, logs, worktrees) to `.gitignore`.

Then it serves the board at http://localhost:4400. You get one board per repo; give a second repo another `port` in its `factory.json`.

## The board

- **Stations, not GitHub columns.** The columns are Inbox → Plan → Build → Review → Verify → Merge → Done. Card state lives in `.factory/`, not in a GitHub Project.
- **Inbox:** every open issue (or only those with `inboxLabel`). It's sorted by a `P0`–`P3` label (`P1` or `priority:P1`); drag cards, or press Alt+↑/↓, to set your own order.
- **The crew:** each agent works on one card at a time, so up to four cards are in flight. A card that needs a busy agent waits its turn ("Waiting for the Builder").
- **Auto** takes the top Inbox card whenever the Planner is free, until `dailyBudgetUsd` is spent.
- **Your desk** (the "You" tile) holds everything waiting on you:
  - questions, with the recommended option already picked
  - plan approvals, for high-impact changes
  - PRs ready to merge, with their review, verification and CI state
  While a card waits on you, its agent moves on to other cards. Stops are posted on the issue too, so a reply in a GitHub comment works.
- **A card** shows the station track, the OpenSpec change (summary, tasks, QA matrix), the evidence, the PR, and the agent's live session:
  - **Send** queues your message for after the agent's current step.
  - **Interrupt and tell** stops that step and delivers the message now.
  - **Pause**, **Continue**, and **Open in terminal**, which copies `claude --resume <session>`.
- **Notifications:** turn them on once. You get a desktop notification whenever something lands on your desk. Install the board as an app from the browser's address bar for its own window and Dock icon.

## The pipeline

| Station | Agent | Does |
|---|---|---|
| Plan | Planner (Opus, high) | `openspec-propose` into `openspec/changes/issue-<n>-<slug>/`, plus a QA matrix at the end of `tasks.md`; rates the impact |
| Build | Builder (Opus, medium) | `openspec-apply-change`, tests, draft PR; it also fixes what review and verify send back |
| Review | Reviewer (Sonnet, high) | checks the diff against the change's specs; posts nits and a walkthrough for you |
| Verify | Verifier (Sonnet, medium) | proves every scenario and QA case; the evidence goes into the PR |
| Merge | You | the server has already archived the OpenSpec change and marked the PR ready; you merge on GitHub, and the card moves to Done |

**Stops** (a `Factory · needs you` comment plus the `factory:needs-human` label):
- plan questions
- approval of a high-impact plan
- a builder question
- review questions
- anything still failing after `maxFixRounds`

The factory never merges or deploys. Agent prompts live in `agents/*.md`; their frontmatter sets the model, effort and disallowed tools.

## `factory.json`

See `factory.example.json`: `repo`, `base`, `setup`, `verify`, `devServer`, `inboxLabel`, `highImpact`, `dailyBudgetUsd`, `permissionMode` (agents run unattended, `auto` by default), `maxFixRounds`, `port`.

## Not ported from Saolora's factory (yet)

Triage, the feature journey-evidence run, the post-deploy watch, and evidence pages as published artifacts.

## Check

`npm test` runs the server against a fake `gh` in a fresh folder. It checks:

- first-run setup
- the board and the Inbox order
- the tasks and QA matrix read from OpenSpec
- the local-only guards (Host, Origin and JSON content type, since a message here runs an agent)
