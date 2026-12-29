# Software factory

**You decide what to build. A crew of Claude Code agents builds it, and proves it works before you merge.**

**Install:** in Claude Code, `/plugin install factory --marketplace GuilhermeCampano/factory`, then `/factory:setup` ([install and update](#install-and-update)).

You write the idea, the UX and the architecture, and click merge and deploy. The crew plans, builds, reviews and verifies each GitHub issue as a pull request, so you read proof instead of re-testing the change yourself. It runs on Claude Code and drives [Saolora](https://github.com/GuilhermeCampano/saolora).

## Where your time goes

Most of your time goes in before any code: the epic, the UX and the high-level architecture. That is where the decisions that shape the product are made, so the factory has you take them there, one question at a time, with a mockup of every state. After that it runs on its own: each story is planned, built, checked, reviewed and verified without you, and the card stops only when a decision is yours. While one card waits, the others keep moving.

**A decision is yours when it changes what the product does, accepts a risk, or can't be undone.** In practice a card stops for you on:

| Stop | Why it's yours |
|---|---|
| **A high-impact plan** | It touches an area you list in `highImpact` (by default data writes, sync, auth, permissions, quotas or limits, money, infra, public API contracts), so you approve the plan before any code. |
| **A risk** | The only way forward accepts a security, privacy, data-loss, cost or irreversible risk. |
| **A change of scope** | The story needs more than its issue asks: another layer, a new route, a migration. |
| **A contradiction** | The issue and your docs disagree, and nothing says which one wins. |
| **A missing design decision** | The epic's UX or architecture should have settled it. The card goes back to that step of the epic instead of guessing. |
| **An open behaviour on a change users see** | On a low-impact change the Planner takes its own recommended answer and posts it as a decision taken. Above that, you choose. |
| **A split** | The story is too big, and the Planner proposes cutting it into several issues. |
| **Stuck** | Fixes still fail after `maxFixRounds` (review, verify) or `gate.maxRounds` (Gate A), the spec came back more than twice, a feature's journey fails across its stories, or the dev stack, CI or a hand-off workflow won't run. |
| **A budget cap** | Only if you set one: a card or the day reached it. |
| **Merge and deploy** | Always. The factory never merges or deploys by itself. |

Everything else the crew settles and logs: names, helpers, file layout, a failing test, a reviewer's blocker, a red CI. Each stop comes with lettered options, what each one leads to, and a recommended answer, so most answers are one letter (`factory answer 12 "1a 2b"`, the board, or a reply on the issue).

![The board in a terminal: a row per card with its pipeline, what needs you first, and only the selected row's keys at the bottom](docs/screenshots/tui.png)
<sub>`factory board --watch`, with sample data: one row per card, its whole pipeline as a line of steps (circle an agent, square a script, diamond you), with what needs you first. The footer shows only the keys the selected row can use; `?` shows them all, `:` finds any command by name ([terminal guide](docs/terminal.md)).</sub>

![The keys and the marks in a frame over the board, opened with ?](docs/screenshots/tui-help.png)

The same board runs in the browser, with drag to reorder, the epic pages, Settings and the evidence:

![The board in the browser: a row per card, grouped into Working, Waiting, Inbox and Done](docs/screenshots/board.png)

## What you do, what the crew does

- **You:** decide the idea, the UX and the architecture, answer the odd question, read the evidence, click merge, click deploy.
- **The crew:** plans each story, builds it with tests, reviews the diff, and proves each criterion in a browser.
- **Scripts, with no agent and no tokens:** run your checks before review (Gate A) and follow CI before merge (Gate B).

![The pipeline on one line: Idea, Plan, Build, Gate A, Review, Verify, Gate B, Merge, Deploy, Watch. A failure at a gate, Review or Verify goes back to Build; what the watcher finds becomes a new issue for Plan](docs/pipeline-flow.svg)

## Everything it does, in short

| Stage | What happens |
|---|---|
| **Idea** | You bring a sentence; `factory idea "…"` turns it into a plan, one decision at a time. Forge decides go, smaller or drop. Then come the product requirements, the user journeys with a mockup of every state, the high-level architecture, and the user stories. It ends with an `epic` issue and one issue per story. |
| **Inbox** | Your open stories and bugs, ordered by priority (`P0` first, then `P1`–`P3`) or by your drag. A story that depends on another (`Depends on: #12`) waits until that one is done. With Auto on, the crew keeps taking the next ready one, up to `maxInFlight` at once. |
| **Plan** | The Planner writes a spec: criteria, tasks, and a QA matrix that lists the happy path and also the unhappy ones (bad input, errors, edge cases, interruptions, accessibility). It rates the impact, takes the small decisions itself, and asks you only the rest, each with a recommended answer. A high-impact plan waits for your approval. |
| **Build** | The Builder works in its own git worktree, one task at a time with a test for each, reviews its own diff, and opens a draft PR. |
| **Gate A** | Is it worth a reviewer's tokens? A script, no agent, runs the fast checks you list in factory.json `gate` on each new head: for example type checks, linting with a complexity limit, formatting, unit tests, the e2e tests for what changed, and the build with its size limit. A failure sends the Builder only the failing lines; a flaky check is retried, not sent back. |
| **Review** | Only the judgment no script can make, in parallel lenses that send back real blockers only: **blind** reads the diff alone, with no spec; **acceptance** checks it against the spec and each QA row's test; **edge cases** traces the code for paths nothing handles, including ones the QA matrix missed; **standards and structure** checks your written rules on a larger diff. One walkthrough with a diagram is posted for you. |
| **Verify** | The Verifier starts your dev stack on free ports and proves every criterion and QA row, one by one: a screenshot at phone and desktop widths, the request and answer for an API, or the test that covers it, with the code that decides the outcome. |
| **Gate B** | Is it worth your time? A script follows your full CI (GitHub Actions or a local run) on the final head, once: for example all of Gate A again, the whole e2e suite with screenshot comparison, dependency rules, unused code, and security scans. Red CI and conflicts go back to the Builder, so a PR that doesn't work never reaches you. |
| **Merge** | You merge, once CI is green on that head. |
| **Deploy** | One click per target: what ships, a confirm, a health check, the version it runs, and a rollback. |
| **Watch** | After a release, the watcher reads your sources at 1 h, 24 h and 72 h and files what it finds as new issues. |
| **Learn** | Retros, change requests mid-epic (`factory impact`), and a log of deferred work. |

Lanes keep small changes cheap: a docs-only change skips Review and Verify, a test or CI change skips Verify. Every stop is a `Factory · needs you` comment on the issue and a card on the board's **Your turn**, so you can answer from the board, the terminal (`factory answer 12 "1a 2b"`) or GitHub. Nothing merges or deploys without your click ([ADR 0004](docs/decisions/0004-never-merges.md)).

## Does it fit my stack?

Mostly yes. The factory never assumes a language or framework: everything about your project is a shell command or a glob in `factory.json`. What it does assume is the workflow around the code.

| Adapts to your project | Fixed |
|---|---|
| `setup`, `verify` and `gate` checks: any commands (`npm test`, `uv run pytest`, `go test ./...`, `cargo clippy`), each scoped to paths if you like | Code on **GitHub**: issues are the inbox, PRs are the output, `gh` must be signed in |
| `devServer`: one command or a stack of services (web, API, fakes) on ports the factory picks | Agents are **Claude Code** (Agent SDK); each agent's model and effort is yours to set |
| `deploy.targets`: any command or GitHub workflow per environment, with health and version URLs | The factory itself needs **Node 22**, whatever your app is written in |
| `review`: turn lenses off or add your own from a Markdown file; `lanes`, `highImpact`, `conflicts` rules | Verify is best at **web UIs and HTTP APIs** (Playwright, requests). A CLI, library or mobile app gets tests and command output as proof, not screens |
| Watch sources: any command, or the built-in PostHog, AWS and Anthropic readers | |
| Evidence: on the board, in the PR, a Claude artifact or S3 behind your CDN | |

Two places still lean on Node projects: the first run guesses `setup` and `verify` from `package.json` (on any other stack, write them yourself), and the examples use npm. Saolora runs it on React and Vite plus FastAPI with uv, [factory-playground](https://github.com/GuilhermeCampano/factory-playground) on plain dependency-free JavaScript.

## Why the evidence report exists

Every card ends with a report you can read in a minute, for two reasons:

1. **To confirm the feature really works.** Each acceptance criterion and edge case has its proof next to it: a screenshot, a test, or the request and response.
2. **To show what happens inside the app.** The flow, the wire and the code that decides each outcome, so you learn the system as it grows.

The score is honest: "6 pass, 1 partial, 1 for you". A partial case names the proof it lacks, and a case only you can check is listed for you, never hidden.

![The top of an evidence report: the score by result and the diagram of how the change works](docs/screenshots/evidence-top.png)
<sub>The top of a report (sample data): the score, then how the change works.</sub>

## Install and update

Needs Node 22, `gh auth login` and Claude Code. In Claude Code, in your repo:

```text
/plugin install factory --marketplace GuilhermeCampano/factory
/factory:setup
```

The first line adds the plugin (Claude Code 2.1.275 or later). `/factory:setup` checks the rest, installs the factory and pins its latest release in the repo. Or do the same in a terminal:

```sh
npm install --prefix ~/.factory github:GuilhermeCampano/factory
cd your-repo && ~/.factory/node_modules/.bin/factory init   # pins the release, writes factory.json
scripts/factory.sh                                         # the board at http://localhost:4400
```

(Not `npx` or `npm -g`: npm 10 can't run a GitHub package that way.)

To update, in the repo:

```sh
scripts/factory.sh update           # the latest release, or: update v1.4.0
scripts/factory.sh update --check   # only says whether a newer one is out
```

`update` moves the pin (`.factory-version`), the plugin's ref in `.claude/settings.json`, this machine's copy of the plugin and `scripts/factory.sh`, then validates. Commit what it names, run `/reload-plugins`, and restart the board.

`init` writes a `factory.json` for you to check and commit: the smallest one is a dozen lines ([factory.example.json](factory.example.json)), every field is in [docs/factory-json.md](docs/factory-json.md). Per-machine settings (cards at once, budgets, models) go in the gitignored `factory.local.json`. To try it on a small sample app first, follow the [getting started guide](docs/getting-started.md). `npm run sim` shows the board with cards moving through the whole pipeline, with no GitHub and no cost.

**For AI agents:** [llms.txt](llms.txt) has the install, the update and every command on one page, and `/factory:setup` does the install.

## Status

Version 1.4.0. Every stage is built and tested with a fake Agent SDK and a fake `gh`, and real agents have run it on factory-playground (an epic's first five stories) and on Saolora's stories since 11 December 2026. [What's built and what's proven, stage by stage →](docs/scope.md)

## Docs

- [Getting started](docs/getting-started.md): the playground walkthrough, your own repo, the skills, the terminal commands
- [Using the factory](docs/guide.md): ideas and epics, the board, the pipeline, gates, lanes, evidence, deploys, what each agent may use
- [factory.json](docs/factory-json.md): every field of `factory.json` and `factory.local.json`, with a minimal and a full example
- [The board in a terminal](docs/terminal.md): `factory board`, live with `--watch` (keys, `?` help, `:` commands), and a line for Claude Code's status line
- [Artifact formats](docs/format/README.md): every file the factory writes or reads, field by field
- [Pipeline](docs/pipeline.md): every move a card can make, generated from the code
- [Gallery](docs/gallery.md): every screen, built and planned
- [Scope](docs/scope.md): what's built and what's proven on a real run, stage by stage
- [Saolora parity](docs/migration/saolora-parity.md): every rule of Saolora's old in-repo factory and where it lives here
- [Developing it](docs/development.md): releases, the code, the checks
- [Decisions](docs/decisions/README.md): the ADRs, why it's built the way it is
- [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md): how to send a change, and how to report a hole privately

## License

[MIT](LICENSE). The skills adapt ideas from [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) (MIT).
