# Developing the factory

Releases, the code layout and the checks. Decisions are recorded in [decisions/](decisions/).

## Releasing

Add what changed under `## [Unreleased]` in [`CHANGELOG.md`](../CHANGELOG.md) as you go. To release: rename that heading to `## [0.x.y] - <date>` (with a fresh `## [Unreleased]` above it), set the same version in `package.json`, merge, then tag `main` with `v0.x.y` and push the tag. The Release workflow checks the tag against `package.json`, runs the checks and publishes a GitHub release with that entry as its notes.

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

