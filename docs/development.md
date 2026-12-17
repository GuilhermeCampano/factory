# Developing the factory

Releases, the code layout and the checks. Decisions are recorded in [decisions/](decisions/).

## Releasing

Add what changed under `## [Unreleased]` in [`CHANGELOG.md`](../CHANGELOG.md) as you go. To release: rename that heading to `## [0.x.y] - <date>` (with a fresh `## [Unreleased]` above it), set the same version in `package.json`, merge, then tag `main` with `v0.x.y` and push the tag. The Release workflow checks the tag against `package.json`, runs the checks and publishes a GitHub release with that entry as its notes.

## The code

The board is `public/index.html`: its views are Preact components and `h()` calls, one Preact root per part of the page, with no build step ([decisions/0006](decisions/0006-preact-board.md)). Preact comes from the factory's install through the page's import map.

`src/server.ts` is the entry. The rest is one module per job, none over 300 lines: `config` (the repo and factory.json), `github`, `state` (state.json, logs, live updates), `crew` (the agents and their turns), `runner` (one agent session), `answer` (its schema), `stops`, `pipeline` (the stages), `loop`, `views` (what the page reads) and `http`. `types` holds the shared records.

`npm run demo` serves the board with sample data (two epics, a card in every station, a stop waiting on you) against a fake `gh`, at http://localhost:4410. It needs no GitHub repo, and no agent runs unless you press Run.

`npm run sim` serves the board with cards moving through the whole pipeline and no real work, at http://localhost:4420 (`-- --port <n>`, `-- --speed 2` for twice as fast). The real server runs on the fake `gh` and a fake crew (`test/fakes/sim.mjs`) that takes a few seconds per step, shows each step as a tool call and ticks the spec's tasks. Auto is on. Most cards go straight through; one asks a question and one waits for a plan approval (answer them under Your turn), one gets a blocker at Review, one fails Verify once, and a docs card and a tests card take the light and noVerify lanes. A PR marked ready is merged 15 s later as if by you, and a new issue arrives whenever the Inbox runs low. Use it to watch the board move: layout shift as cards change column, counts, progress and the crew's lines. It needs no GitHub repo and no Claude, and costs nothing.

## Check

`npm run typecheck` runs `tsc --noEmit`. `npm test` compiles the server, then runs two suites. `test/pipeline.test.mjs` runs the whole pipeline on fakes: a scripted Agent SDK (`test/fakes/sdk.mjs`, swapped in by a module hook, so no test calls a real model) and a fake `gh` that keeps issues, comments, labels and PRs in a file. It covers every stage, every kind of stop and its answer (on the board or as a GitHub reply), fix rounds up to stuck, and a merged PR moving the card to Done. `npm run e2e` opens the board in Chromium with Playwright, on the same fakes (`e2e/`): it answers a stop by keyboard alone, opens and closes a card, and runs an axe scan (WCAG 2.1 A and AA) of every page at 1280 and 390 wide, which must find nothing. CI runs it as its own `e2e` job.

`e2e/visual.spec.mjs` screenshots every page on the demo data (`test/demo.mjs`) at 1280 and 390 wide and compares each with its baseline in `e2e/visual.spec.mjs-snapshots/`; times and timers are masked. The baselines are Linux only and made in Playwright's image (`mcr.microsoft.com/playwright`, the tag equal to `@playwright/test`, which is pinned exactly; `test/ci.test.mjs` checks both). Another Chromium draws text a pixel or two differently, so don't refresh them on your machine: after a change to how the board looks, add the `refresh-baselines` label to the PR (or run Actions → Refresh e2e baselines on its branch), which commits the changed images and starts CI again, then review the images in the PR. When a screenshot fails, CI's `playwright-report` artifact has the expected, actual and diff images. Locally, run the other tests with `npx playwright test e2e/board.spec.mjs`, or the visual ones in the same image: `docker run --rm --ipc=host -v "$PWD":/work -v /work/node_modules -w /work mcr.microsoft.com/playwright:v1.63.0-noble sh -c 'npm ci && npx playwright test e2e/visual.spec.mjs'`. `test/smoke.mjs` runs the server against a fake `gh` in a fresh folder. It checks:

- first-run setup (it adds nothing to the repo but `factory.json` and a `.gitignore` line)
- the board and the Inbox order
- the tasks and QA matrix read from a spec
- the evidence page, and that its screenshot route serves nothing outside the card's evidence folder
- each agent's limits
- the local-only guards (Host, Origin and JSON content type, since a message here runs an agent)

`npm run lint` runs ESLint (the server with typescript-eslint's strict type-checked rules, the tests and the scripts inside the board's pages) with zero warnings allowed, then checks Prettier's formatting; `npm run format` fixes what it can. Markdown is left alone, since agent prompts live there.

GitHub Actions runs the typecheck, lint and format, the tests and a gitleaks scan of the whole history on every pull request and on `main` (`.github/workflows/ci.yml`, one job named `check`, at most 5 minutes). Make `check` a required status check in the repo's branch protection so a failing run blocks the merge.

