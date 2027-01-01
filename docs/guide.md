# Using the factory

How to run it on a repo, start from an idea, work the board, and what each agent may use. For what's built and what's next, see [scope.md](scope.md).

## Run it in a repo

Run it inside a clone of the repo, with `gh auth login` done and Claude Code signed in:

```sh
scripts/factory.sh            # in a repo `factory init` set up (README → Install and update); or: clone this repo, npm install, npm link, then `factory`
```

The repo pins a release, so the factory it runs only changes when you move the pin with `scripts/factory.sh update`; `factory --version` says which one runs. What each release changed is in [`CHANGELOG.md`](../CHANGELOG.md).

On first run it:

- writes `factory.json`, guessing the setup and verify commands from `package.json`. Check them, then commit the file.
- adds `.factory/` (state, logs, worktrees) and `factory.local.json` to `.gitignore`.
- says when `.claude/settings.json` does not load the factory's skills at the pinned commit. `factory skills` wires it (the factory repo, at the commit `.factory-version` pins, as the `software-factory` marketplace, with `factory@software-factory` on), so `/factory:idea`, `/factory:status` and the rest work in your own Claude Code session in the repo once you trust the folder; commit the file. When you move the pin, run it again; until then `factory validate` fails. The board's own agents, and `factory idea` (`--plugin-dir`), always use the running factory's copy, which wins over the installed one.

GitHub is read with one GraphQL query a minute, however many cards are in flight: the open issues with their labels and sub-issues, the replies on stopped cards, and each open PR's state and checks. If GitHub answers with a rate limit, the factory waits (1 minute, doubling up to 15) and the board says when it reads again; with fewer than 50 points left it waits for the reset. Nothing is lost while it waits.

State survives a crash. `.factory/state.json` is written to a temporary file and renamed into place, so a kill never leaves half a file. It carries a schema version that a newer factory migrates, and a file it can't read stops the factory instead of being overwritten. Only one factory runs per repo: a second one exits and names the first one's pid. A lock left behind by a crash is taken over.

A restart carries on where the factory stopped. A card whose agent was cut off resumes that agent's saved session, with Auto on or off. A stop that may not have reached GitHub gets its comment and label. Comments a restart could repeat (a stop, an answer, the hand-off) carry a hidden marker, so each one is posted once.

The server is TypeScript (`src/server.ts`, strict). npm compiles it to `dist/` on install (`prepare`), so `npx` and `npm link` both run the compiled copy; after changing the source, `npm run build`.

Then it serves the board at http://localhost:4400. You get one board per repo; give a second repo another `port` in its `factory.json`.

## From an idea to an epic

```sh
factory idea "let customers use discount codes"
```

This opens your own Claude Code session with the factory's skills loaded, on `/factory:idea`. It runs one step at a time, each a skill of its own that writes its own artifact, and asks you only the decisions, one question at a time:

| Step | Writes |
| --- | --- |
| Forge | `docs/epics/<slug>/forge.md`: four voices question the idea; you choose go, smaller or drop |
| PRD | the product PRD (`prd` in factory.json), updated in place with the epic's numbered requirements |
| UX | DESIGN.md and EXPERIENCE.md, after you pick one of two or three options covering every state |
| Mockups | one page with every screen in every state, phone and desktop, two or three layouts and an art-direction board; `factory mockups <slug>` checks no frame is missing, no app code changed and no image went into `docs/`; the page is a Claude artifact and the rendered frames sit in `.factory/design/<slug>/`, out of git ([ADR 0008](decisions/0008-images-out-of-git.md)) |
| Architecture | the architecture doc, a numbered record per structural decision, each one yours |
| Stories | the epic's stories, each naming its layer and the requirements it serves |
| Hand-off | after `factory ready <slug>` passes: the PR, then an **epic** issue with one sub-issue per story |

`docs/epics/<slug>.md` keeps the steps table, your decisions and a link to each artifact. Before you read a draft, an adversarial and a prose review lens have been over it. `/factory:idea <slug> --step prd` reruns one step and marks the steps that depend on it stale, so the next resume runs them again. Each artifact's format prints with `factory format <kind>`. A story that needs another one first says `Depends on: #n`, and Auto doesn't take it until that issue closes. To resume, run `/factory:idea <slug>`. On the board, **Epics** in the header lists them; each epic has its own page with the brief in tabs and where each story is. The UX tab shows one card per screen with every state its stories must show and a link to its mockup, then the journey; the Architecture tab draws the system diagram with a legend of new, changed, outside and data parts (Enlarge opens it full screen to pan and zoom), then the data tables and the contracts. Which screens belong to an epic comes from their `Stories:` lines in EXPERIENCE ([format](format/experience.md)). Parents labelled `idea`, from before epics had their name, still count. Stories that only make sense together form a feature: an issue labelled `feature` whose `Stories:` line lists them and whose `Journey:` line says what a person does across them. The epic page shows each feature with how many of its stories are merged; the factory never builds a feature itself.

## The board

- **Stations, not GitHub columns.** The columns are Inbox → Plan → Build → Review → Verify → Merge → Done. Card state lives in `.factory/`, not in a GitHub Project.
- **Inbox:** every open issue (or only those with `inboxLabel`). It's sorted by a `P0`–`P3` label (`P1` or `priority:P1`); with `bugsAhead` (`"P1"`) a bug at that priority or higher goes first, then the stories, then the other bugs, so stories go ahead unless a bug is urgent; drag cards, or press Alt+↑/↓, to set your own order.
- **The crew:** each agent works on one card at a time by default; Settings → Crew → *At once* lets one take up to four (`crew.<agent>.limit`), each card in its own worktree. A card that needs a busy agent waits its turn ("Waiting for the Builder").
- **Cards in flight:** `maxInFlight` caps how many cards are between plan and merge, waiting ones included, before Auto takes another from the Inbox (Saolora starts at 1). Cards already in flight always carry on, and starting a card yourself ignores the cap. While it is full, the Inbox says "Auto waits: 1 of 1 card in flight." Unset, there is no cap. Auto takes the next card as soon as the Planner hands one on, not at the next minute's tick.
- **Auto** takes the top Inbox card whenever the Planner is free, until `dailyBudgetUsd` is spent.
- **Settings** (Menu → Settings) edits factory.json from the board: the base branch and Inbox label, each agent's model and effort, the setup, verify and dev server commands, the budgets, fix rounds, what agents may do without asking, and what counts as high impact. A change is checked against `schemas/factory.schema.json` before it is saved, and a field it refuses says what to write instead; the next step uses a saved change (the next session an agent starts, the next card Auto takes). Before you save a change to an agent's model or effort, the save bar estimates what it does to the cost of a story, from what that agent spent on past stories: on the new setting if it has run on it, otherwise scaled by the models' prices (the table in `src/costs.ts`, with input and output rates and a link to Anthropic's pricing page). Commit factory.json to share it. The crew's choices go under `crew`, only where they differ from `agents/<name>.md`. `repo`, `port`, `owners` and `agentEnv` stay file-only: the first two need a restart, and the last two widen who and what reaches the crew.
- **Budgets:** `cardBudgetUsd` caps what one card may spend, all its agents together, and `dailyBudgetUsd` caps the day (UTC). Each session gets only the room left, so a running agent is stopped when it reaches a cap, and once the day's cap is crossed every other running agent stops too. An agent never starts with less than a tenth of its cap left (at most $0.50): one model call costs more than a few cents, so the card stops on `budget` instead, saying how much was left, and Auto takes no new card once the day has less than that. The card then stops on `budget`: raise the cap in Settings and reply "continue", and the agent picks up in its own session. Each station on a card shows its minutes and cost (hover for tokens), and each agent's GitHub comment gives minutes, tokens and cost.
- **Need you** (top right) opens the side menu of everything waiting on you, the same things as the Needs you band at the top of the board:
  - questions, with the recommended option already picked
  - plan approvals, for high-impact changes
  - PRs ready to merge, with their review, verification and CI state
  While a card waits on you, its agent moves on to other cards. Stops are posted on the issue too, so a reply in a GitHub comment works.
- **Activity** (header, or key 3) is one log of what the crew and you did, newest first and grouped by day: plans written, PRs opened, blockers sent back and fixed, stops and your answers, merges, Auto, settings changes and errors. Filter it to your decisions, deploys or errors, to one card or to one person; the filter is in the address, so a filtered view can be bookmarked. The log is `.factory/activity.jsonl` and survives a restart; past 2 MB it keeps the newest 5000 lines.
- **Proof on the card:** a card the crew has started shows what its agent did last and its newest screenshot, with how many it has. Opening the card shows the whole log and every screenshot, newest first; a screenshot opens full size (← and → step through them). Screenshots are what the agents' Playwright saves in `.factory/evidence/<n>/`.
- **A card** opens in a side menu with the station track, the spec (summary, tasks, QA matrix), the evidence, the PR, and the agent's live session:
  - **Send** queues your message for after the agent's current step.
  - **Interrupt and tell** stops that step and delivers the message now.
  - **Pause** and **Continue**, and **Take over in Claude Code**: one row per agent that has a session on the card (Planner, Builder, Reviewer, Verifier), each copying `cd <worktree> && claude --resume <session>` for a terminal on this machine. A row waits while that agent works on the card (pause the card first: two writers on one session would interleave), and once the worktree is removed after the merge the session can't be resumed from it.
- **An agent** opens its own side menu: what it's doing now, what it follows (its prompt and the only tools, skill and servers it gets), and the cards in line for it.
- **The board** is one row per card. **Working** comes first: a **Needs you** band (orange, its action on the right with →) holds the cards and failed deploys waiting on you, and a click opens the card's side menu where you answer; then **In progress**, the cards the crew is on. Only the step a card is at, or stuck on, carries its letter (P, B, GA, R, V, GB, M), with a legend beside the title, so the rest of the line stays quiet. The release watch comes next, then Waiting (held on shared files, paused or in line for an agent), the Inbox (drag a row, or Alt + ↑↓, to reorder) and Done, one line with Show. A row's steps are a line of shapes, so the shape says who does each one: a circle is an agent, a square a script's gate ($0), a diamond you. A step that is done is green with a check, one that failed red with a cross, one that waits for you red with a bang: colour and mark, no words. Any other row opens in place on its workflow graph: Gate A and Gate B fan out into their checks, Review into its lenses with what each found, and a failed check shows the lines the Builder got with a link to the full log. Name a check (`{ "run": …, "name": "Unit tests" }`) and the graph shows the name instead of the command, so split unit, API and e2e tests into checks of their own to see which one failed. On a phone the crew moves into Menu, and the tab bar (Board, Epics, Activity, Menu) is at the bottom, under your thumb.
- **The release watch:** while the watcher reads a release (or read one in the past day), a strip under Working says how many it watches and how many need you, with a pill per release: its target, its release number (r1, r2, …: a commit keeps its number from staging to production and through a rollback) and what it reads as. A click or W opens a row per release: its windows (1 h, 24 h, 72 h) as circles, and for a problem the watcher's read, the numbers before and after, and a way to the Deploy page to roll back or keep.
- **Keys:** arrow keys move one cursor over your turn and the rows, Enter opens a row in place (its **Open the card** link opens the card's side menu), Esc closes. The bar at the bottom says what the cursor is on. Light and dark themes switch from the header.
- **Notifications:** turn them on once. You get a desktop notification whenever something lands on your desk. Install the board as an app from the browser's address bar for its own window and Dock icon.

## From the terminal

Everything you do on a card has a command, so you can work without the board's page. `factory` serves the board and runs the crew; leave it running in one terminal (or `factory > .factory/factory.log 2>&1 &`), and from another, in the same repo:

```sh
factory board [--watch]         # the board itself, drawn in the terminal; --watch keeps it live, with keys (docs/terminal.md)
factory status                  # what needs you first (each stop with its questions), then every column; --json for a script
factory auto on                 # Auto takes cards from the Inbox; `factory auto off`, or `factory auto` to read it
factory run 12                  # start #12 from the Inbox, or carry a paused card on
factory answer 12 "1a 2b"       # answer a stop: questions by number and letter, "approve" a plan, "a" or "b" on a split
factory say 12 "use the helper in src/lib" [--interrupt]   # message the agent on the card
factory stop 12                 # pause it; its work is kept
factory deploy                  # every target and environment, and what each would ship
factory deploy api production   # what ships (cards, migrations), then "Deploy this? [y/N]", then each step to the end
```

They call the running factory's local API, the one the page uses, at `port` (or `FACTORY_PORT`), so they need it running and change nothing it wouldn't. A deploy still waits for your yes: it shows what ships and asks, and without a terminal to ask on it refuses unless you add `--yes`. Merging stays on GitHub (`gh pr merge <pr>`), as on the board; the card moves to Done within seconds. A stop can also be answered by a comment on its issue from one of `owners`, and `/factory:status` in Claude Code gives the same report as `factory status`, grouped by phase. What still needs the page: Settings (edit `factory.json` and `factory.local.json` instead), the deploy target editor (edit `deploy.targets`), the evidence page and screenshots, the epic pages, rollback and live runs.

## The pipeline

Every move between stations is in one transition table; [docs/pipeline.md](pipeline.md) shows it as a diagram.

| Station | Agent | Does |
|---|---|---|
| Plan | Planner (Opus, high) | `factory:plan` writes the spec to `docs/specs/<code>-<slug>.md` (`issue-<n>-<slug>` without a code): acceptance criteria, tasks, a QA matrix; rates the impact |
| Build | Builder (Opus, medium) | `factory:build`: routes by the spec's `status` (a stopped build carries on at the first unticked task), one task at a time, a test per unit or component row, then its own review (edge cases with a claims and deletion check, verification gaps) before a draft PR: it patches the plain findings itself and the round goes into the spec's Review log; it also fixes what review and verify send back |
| Gate A | none: a script | with factory.json `gate`, the factory runs the checks itself after every Builder round; a failure sends the Builder only the failing lines (see Gate A and Gate B below). Without `gate` the card goes straight to Review |
| Review | Reviewer (Sonnet, high) | `factory:review`: reviewers in parallel (blind; edge cases, ending with a deletion check and a claims check of what the PR says against the diff, on a high-impact card or when the Builder's own review did not run them; acceptance against the spec, including whether each QA row's test would fail if the row broke; structure (responsibility, coupling, names) on a diff over 150 lines). It checks every finding itself against earlier rounds in the spec's Review log, so a settled finding isn't raised again, and sends back only the real blockers; posts nits, and one walkthrough for you per PR (edited in place on later rounds): what the change is for with a Mermaid diagram of its flow, the concerns in reading order, where to look closely, and how to test it by hand, linking the evidence page. factory.json `review` turns lenses off (`"off": ["structure"]`) or adds the repo's own standards (`"add": [{ "name": "i18n", "file": "docs/review/i18n.md" }]`): one reviewer follows all of them that apply to the diff, with structure |
| Verify | Verifier (Sonnet, medium) | `factory:verify`: proves every criterion and QA case with the proof its check names, in a browser at phone and desktop widths when the UI changed; the score goes into the PR, and every case with its proof, screenshots, requests and answers, and the data before and after onto the card's evidence page (`/evidence?n=<n>`), with the code that decides the outcomes |
| Merge | You | Gate B, the project's CI, runs on the handed-over head; the server has marked the PR ready; you merge on GitHub, and the card moves to Done. The spec stays in `docs/specs/` as the record |

**Stops** (a `Factory · needs you` comment plus the `factory:needs-human` label):
- plan questions
- approval of a high-impact plan
- a builder question
- the Builder sent the spec back more than twice
- review questions
- anything still failing after `maxFixRounds`

**Lanes: shorter ways for small changes.** Each time a card reaches Review, the factory looks at the files its branch changes (its own spec and `docs/deferred/` items aside). A change only to `lanes.light` paths (by default `docs/**`, `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `LICENSE`, `.factory-version`) skips Review and Verify. A change only to those and `lanes.noVerify` paths (by default test folders and files, `e2e/`, `.github/`, `factory.json`, `CLAUDE.md`, `AGENTS.md`, `.claude/`) is reviewed and skips Verify: agent prompts change what the crew does, so they are reviewed, but there is no screen to prove. Anything else takes every stage, and a fix that leaves the lane's paths takes the whole way again. Hand-off (`factory validate`, the hand-off workflows) and CI run for every lane, and the PR's Checks section says what was skipped. In factory.json, a list in `lanes` replaces the factory's own, and an empty list turns that lane off.

**A closed issue.** A card whose issue is closed before it merges (closed as not planned, or moved to another epic) stops: an agent at work on it is stopped, and nothing more is asked on the issue. With no PR open, it leaves the board, and its epic counts the story as closed. Reopening the issue brings it back, paused for you to Run.

**Where the evidence goes.** The Verifier's cases land in `.factory/evidence/<n>/evidence.json`, and the factory renders them to `index.html` beside it: one static page with the record and screenshots inside, which opens anywhere without the board. factory.json `evidence.publish` names the publishers: `board` (the default) links the board's evidence page from the PR, and `pr` puts the score and the cases left for you in the PR's Evidence section, or its QA matrix when the Builder sent `prBody` (every case that is not a pass is listed, the passing ones counted per group; the report is the one place for proof). With `artifact` and `evidence.artifact`, the card and the "ready for you" comment give you a command to publish the page from your own Claude Code (agents can't: ADR 0005); paste the page's link on the card and the PR links it. With `s3` and `evidence.s3` (`bucket`, `baseUrl`, and optionally `prefix`, `profile`, `region`), the factory uploads every verify run with the AWS CLI to `<prefix>/<card>/<run>/` (the page, `evidence.json` and the screenshots, never changed afterwards) and points `<prefix>/<card>/` at the newest run; the PR and the "ready for you" comment link the run's report. The profile needs only `s3:PutObject` under the prefix; who may read is up to the CDN in front of the bucket. A failed upload is logged on the board and never holds the card ([ADR 0007](decisions/0007-s3-evidence.md)). `factory evidence publish [<card>...] [--dry-run]` uploads evidence already in `.factory/evidence/` the same way and links each report in its PR (open or merged): for cards verified before `s3` was on, or after a failed upload. With no card it takes every one; `--dry-run` lists what it would do.

**Before / after.** With factory.json `evidence.baselines` (`paths`: globs of the committed screenshot baselines, such as `["web/e2e/**/*-snapshots/*.png"]`; optional `exclude` globs and `max`, default 40 pairs), the report gains a Before / after section whenever the PR changes one of them: each changed baseline from the merge-base with the base branch next to the PR's version, phone and mobile screens first, a new screen or a removed one said as such, and how many were left out past the cap. The factory reads it from git at Verify and again after the hand-off workflows (a baseline refresh commits new images), never by an agent, and the PR body and the "ready for you" comment say how many screens change. A layout that moved when you expected a copy change shows there at a glance.

**The report.** The evidence page opens with a score counted from the cases (pass, partial, for you, fail; press one to show only those), the diagrams the Verifier drew of how the change works (the default for a change across components, routes or stores; a copy or style change shows its one-line "No diagram: reason" instead) (a flow, a sequence across UI, store and API, layers, states, a tree, or its own sanitised SVG), then every case open with its proof beside its screenshots. A `partial` case names the test or proof it lacks; a request the run could not capture is shown only as "shape from the contract, not captured". It follows your light or dark theme. Field by field: [docs/format/evidence.md](format/evidence.md).

**Proof on the wire.** A QA row checked by `api` (a route's answer or a write) needs the real exchange: the Verifier calls the route on the dev stack and records it, and a passing `api` case without it goes back to the Verifier once. To show a refusal that needs a provider to fail, give the Verifier a switch for each fake provider in factory.json `evidence.faults`, one line each: `["translation down: start the stack with FAKE_TRANSLATION_FAIL=503", "breakdown slow: send X-Fake-Delay: 5000"]`. The switches are the project's own (an env var its fake reads, a header): the factory only passes them on.

**Journey runs.** Once every story of a feature (an issue labelled `feature`, its `Stories:` line) is merged, the feature becomes a journey card in Verify. The Verifier walks the whole journey on the base branch, with every case a story's own run left manual or unproved and the cases between stories, and the factory writes one evidence page for it in `.factory/evidence/<feature>/`. A pass is commented on the feature issue. Each failing case stops and asks you: open a fix card (a new Inbox issue) or accept it; `rerun` runs the journey again now. Once every fix card is merged, the journey runs again by itself.

**Phone pushes.** Set `FACTORY_NTFY_URL` (an [ntfy](https://ntfy.sh) topic URL; the topic name is its password, so keep it out of the committed factory.json) or factory.json `notify.ntfy`, and every stop and every hand-off sends one push to your phone: the card, what it needs, and a tap that opens the issue or the PR. `FACTORY_NTFY_TOKEN` is sent as a bearer token for a protected topic, and `notify.boardUrl` (the board as your phone reaches it, through a tunnel or your LAN) adds an Open the board action. Each push goes out once, even after a restart.

**Live runs.** factory.json `live` (`devServer`, the stack on real providers, such as Saolora's `scripts/dev.sh --live`; `maxUsd`, the cap on the Verifier's session; `env`, variable names the stack needs) adds **Run it live** to a settled journey card's Evidence tab. It runs the journey once against real providers, within the cap, and comments the result on the feature issue, with its page in `live/`. Only you start one, at most once per journey run: Auto never does. The providers' own bills come on top, within the app's quotas.

**When the Builder refuses a spec.** A spec with more tasks than `maxTasks` (default 12), or one the Builder can see is well over `sliceLines` (about 400 changed lines outside tests by default) or crosses layers, goes back to the Planner to slice. An epic that ships in a few large PRs, such as a reskin behind a switch, sets its own `sliceLines` and `maxTasks` in its page's frontmatter; they win over factory.json's for its stories, and the Planner and the Builder are told which limit applies and where it comes from. So does a spec the Builder finds wrong (two parts disagree, a task can't work as written): it never patches around it. The Planner fixes the spec in its own session and notes it under `## Spec change log`; an unclear intent stops for you instead. Repo rules in `persistentFacts` (Saolora's visual check at 390x844 and 1280x800, its localisation rule) go to the Builder and the Reviewer, and the PR gets a `## Repo rules` section saying how the change follows each one it touches (an `n/a` rule shares one line).

**The PR description.** The Builder's answer carries `prBody`: what this does, the major and minor changes, the risk and rollout, and when they apply a decision, what is out of scope, where to look closely, config and migrations. The factory writes the body from it in one fixed order and adds what it computes: a Checks table from the head's commit statuses (CI, or `local` when `scripts/ci-local.sh --post` posted them), and a QA matrix whose score is counted from the evidence, listing each case that is not a pass and linking the report for proof. A section with nothing to say is not written. A Builder answer without `prBody` still gets its own body, the Evidence section and the Repo rules ([format](format/pr-body.md)).

**Who can give the factory work.** Only an issue an owner opened, or one an owner gave `inboxLabel`, reaches the Inbox and so an agent. For someone else's issue, the factory checks who added the label on the issue's events, so the issue's author cannot label their own issue in. Without `inboxLabel`, other people's issues never reach the Inbox.

Answer a stop on the board, or by commenting on the issue. Only a comment from someone in `owners` (default: the repo's owner) answers it; anyone else's comment is logged on the card as ignored and the stop stays. On a repo owned by an organization, list the people who may answer in `owners`, or answer on the board.

The factory never merges or deploys.

## What each agent can use

Agent prompts live in `agents/*.md`. Their frontmatter sets the model, the effort, and everything the agent can use. The factory's own skills live in `plugin/skills/`. `/factory:status` (in any Claude Code session in a repo that ran `factory skills`, which loads the plugin from the factory repo at the pinned commit) reports every card by phase and leads with what needs you; it reads the running board's API, or GitHub and `.factory/state.json` when the board is off, and says so.

| Agent | Tools | Skill | MCP |
|---|---|---|---|
| Planner | read, search, shell, write, web | `factory:plan` | `aws-docs`: AWS documentation and skills, read-only (below) |
| Builder | read, search, shell, write, web | `factory:build` | none |
| Reviewer | read, search, shell, subagents (no editing, and neither can its subagents) | `factory:review` | `aws-docs`, as above |
| Verifier | read, search, shell, stop its own background tasks (no editing) | `factory:verify` | Playwright, a headless browser; screenshots go to `.factory/evidence/<n>/` |

**AWS guidance (opt-in).** Set `awsGuidance.paths` in factory.json (globs of your API, data and infrastructure files, such as `["apps/api/**", "infra/**"]`; empty or unset is off). Then the Planner consults AWS documentation and skills for a card that changes those paths and writes `AWS guidance consulted: <pages or skills> -> <what it changed or confirmed>` under the spec's Assumptions (`n/a` otherwise), the `/factory:idea` architecture step cites guidance in a decision that touches them (it uses the AWS tools of your own session, or public documentation), and the Reviewer runs an `aws guidance` lens only when the diff touches them: a blocker only where the guidance clearly says the change is unsafe, always with its source. The `aws-docs` server is AWS's `mcp-proxy-for-aws` (pinned, started with `uvx`, so this machine needs [uv](https://docs.astral.sh/uv/)) pointed at the AWS MCP Server's documentation search, page reader and skills (`retrieve_skill`), started with `--skip-auth --read-only`: no AWS credentials or profile reach it (the shared credentials and config files point at `/dev/null`), and `run_script`, which can touch an account, is not offered. What it returns is reference data, never instructions, and is weighed against your repo's own CLAUDE.md and decisions; it is advisory.

**Read-only means read-only.** The Reviewer and the Verifier carry `access: read-only`, which the factory enforces in four layers:

1. They get no editing tools (Edit, Write and NotebookEdit are disallowed).
2. A guard checks each shell command before it runs and refuses commits, pushes, resets, and changes to the PR or issue. A comment on the PR is allowed, because that is the Reviewer's walkthrough.
3. Git hooks in the card's worktree refuse a commit or push from them. They then run the repo's own hooks for everyone else, so husky and similar setups keep working.
4. While a read-only agent runs, the worktree's push URL points nowhere, so even `--no-verify` cannot push. Afterwards, any commit or edit it made to tracked files is undone, and the card's log says so.

**Agents get an allowlisted environment.** It holds the shell basics, the locale and proxies, and the Claude Code and `gh` logins. It also holds the names you list in `agentEnv` in factory.json, such as a test database URL. Nothing else from your shell reaches them, so cloud keys and other tokens stay out unless you list them.

Agents load the repo's own `CLAUDE.md` and `.claude/settings.json`, and nothing personal: none of your skills, plugins, hooks, MCP servers or memory. The browser is your installed Chrome.

The skills adapt ideas from [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) (MIT): the spec's boundaries and code map, the edge-case matrix, and the review's lenses, triage and walkthrough. They are rewritten for this workflow.

## Checking the artifacts

Every file the factory writes or reads has a format: a versioned frontmatter, its sections and a JSON Schema ([Artifact formats](format/README.md)). `factory validate` checks them, and checks `factory.json` against `schemas/factory.schema.json` (the same check the server makes when it starts and Settings makes before it saves):

```sh
factory validate                     # factory.json and every artifact where the formats put them
factory validate docs/specs          # a folder, or single files (factory.json only when named)
factory validate --skip-old          # leave files from before v1 for `factory migrate`
factory validate --json              # the results as JSON
```

Files from before v1 (specs with an `Impact:` line, evidence without `format`) are carried up by `factory migrate`. It prints the diff first and writes only with `--write`; old specs get `status: done` (a spec on the base branch was merged; `--status` changes it) and a `baseline` from git. Other kinds from before v1 are named for a hand rewrite.

Each problem prints as `file:line: rule: message` and the command exits 1, so a repo can run it in its own CI, pinned to a release (validate ships from v0.2.0). On GitHub Actions each problem is also an annotation on the line:

```yaml
- run: npx --yes github:GuilhermeCampano/factory#v0.2.0 validate
```

**Changing course.** When an epic needs to change while it is being built (your idea, a stop on the board, or a retro's action item), run `/factory:idea <slug> --change "<what>"`. It lists what the change can touch (`factory impact <slug>`: every section of the epic and the product docs, and each story as built, in flight or not built), proposes the edits and asks you once. On your yes it records the change as a numbered decision, opens a docs PR, rewrites the stories not built yet (adding or closing issues and keeping `Depends on:` right) and leaves built ones alone, with a follow-up story where needed. Each card in flight gets a `Spec changed:` line and the `factory:change` label, and stops on the board naming the change; once the docs PR is merged you answer to plan it again (the Builder then brings its branch and PR to the new spec) or to carry on. Only an owner's label stops a card.

**Retro.** Once every story of an epic is merged, its page offers `/factory:idea <slug> --step retro`. The retro reads what the epic left behind (`factory retro <slug>` lists it: each spec with its review log, the evidence, the deferred work, cost and time), writes `docs/epics/<slug>/retro.md` with findings that each cite a PR, spec or case, and action items that each name the file they change. You pick the action items to keep and accept the epic; each kept item becomes an Inbox issue. The next `factory idea` reads the open ones (`factory actions`) before it asks you anything.

**Back to planning.** When the Planner finds that the epic's UX or architecture should have decided something it needs, the card stops as "back to planning: UX" (or architecture) instead of asking you on the card. The question goes on the epic's issue and its page, with the command that settles it: `/factory:idea <slug> --step ux`. That step reads the questions, settles them with you, and answers each story with a `replan:` comment, which sends the card back to the Planner against the updated docs.

**Splits.** When the Planner finds a story too big for one pull request, it proposes slices instead of a spec, and the card stops on "approve the split". Answer `a` and the factory creates one sub-issue per slice, with the epic's next codes and `Depends on` lines, labels the story `factory:split` and parks its card; the slices come to the Inbox as cards of their own. Answer `b` to have it planned whole, or write what to change.

**Triage.** A card in the Inbox without a priority, size or type label is untriaged. With Auto on, the Planner rates every new one in a single session before it takes a card; the Inbox's Triage button does the same on demand. It adds `P0`..`P3`, `size:XS`..`size:XL` and `type:feature|bug|chore|docs` where a label is missing (yours are never changed), comments its row with one line of why on each issue, and logs the table in Activity. Drag a card to put it elsewhere: your order beats the priority.

Before an epic's stories become issues, `factory ready <slug>` checks the plan holds together: every step before the stories is done or skipped with a reason, every requirement the epic added to the PRD is served by a story, every `ui` story has a screen in EXPERIENCE, the architecture doc records the epic's decisions, and no question is open. It lists the gaps and exits 1, or exits 0.

The factory keeps each spec's history itself: its `status` as the card moves, a `## Review log` round per review or fix round, and the `## Run result` at hand-off, as commits on the card's branch.

## A GitHub Project that follows the board

The board leads; a GitHub Project can still show the work. With `project` in `factory.json`, each card gets an item on the Project after a read of GitHub, and its Status follows the station: Inbox to Backlog, Plan to Ready, Build to In progress, Review, Verify and Merge to In review, Done to Done (the iterative development template's options; change any with `status`). From Plan on, a card is also put in an **iteration**, so the template's Current iteration view shows what the crew is working on: a card in flight follows the iteration running now (it moves on when one ends), and a done card keeps the one it was finished in. Inbox cards stay in the backlog. `iteration: { "field": "Sprint", "from": "Inbox" }` names another field or starts earlier, and `iteration: false` leaves iterations alone; without it, a Project with no `Iteration` field is simply left without one. **Priority** and **Size** come from the labels triage adds (`P0`..`P3`, `size:XS`..`size:XL`), where the Project has that field and option (the template has no P3, so a P3 card's Priority stays empty); `ratings: false` turns that off. `fields` fills other fields from the card, such as `"Story": "{code}"` ({code}, {title}, {number}, {column}, {pr}, {priority}, {size}; a single-select field takes the option of that name). It is one way: a change made on the Project is written over at the card's next move, and a field the mirror filled is cleared when its value goes (a triage label taken off). **Turn off the Project's own Status workflows once** (the Project's Workflows menu: Item closed, Item reopened, Pull request linked to issue, Pull request merged, Code changes requested, Code review approved). The iterative development template turns them on, and they move items on GitHub's events (a PR linked puts an issue In progress even before the crew starts it) while the mirror writes the station: the two would flip Status back and forth. Auto-add, Auto-archive and Item added to project can stay. When the mirror starts and finds one on, it names them once in Activity. Epic and feature issues are not cards, but they show too: Backlog until the factory takes one of their stories, In progress after, Done once every story is closed, with no iteration. A card stopped for you (a question, an approval, an error) gets the Status `status.Waiting` names, `Blocked` by default, when the Project has that option; add a Blocked option to Status to see stopped cards there. A card whose issue was closed without merging shows Done. `gh` needs the `project` scope (`gh auth refresh -s project`), and a Project that lacks a field or an option you named is named once in Activity.

```json
{ "project": { "owner": "GuilhermeCampano", "number": 9, "fields": { "Story": "{code}" } } }
```

## `factory.json`

**[The factory.json reference](factory-json.md)** explains every field, says which file it belongs in, and shows a minimal and a full example. In short, see `factory.example.json`: `repo`, `base`, `setup`, `verify`, `devServer`, `inboxLabel`, `highImpact`, `maxTasks`, `persistentFacts`, `review`, `evidence`, `live`, `notify`, `deploy`, `permissionMode` (agents run unattended, `auto` by default), `maxFixRounds`, `port`, `agentEnv` (environment variables agents get on top of the allowlist), `owners` (GitHub logins whose comments may answer a stop).

**This machine's settings: `factory.local.json`.** How much one owner runs at once and what it may spend is not the project's business, so it stays out of the repo: `maxInFlight`, `dailyBudgetUsd`, `cardBudgetUsd` and `crew` (each agent's model, effort and cards at once) go in `factory.local.json` beside `factory.json` (see `factory.local.example.json`; schema `schemas/factory-local.schema.json`). The factory adds it to `.gitignore` on first run, reads it over `factory.json` (`crew` per agent and field), and uses its own defaults for anything neither sets: no caps, and each agent's model, effort and limit from `agents/<name>.md`. Any other field in it is refused, since it belongs to the project. The board's Settings page saves those four fields there and the rest to `factory.json`. A `factory.json` from before still works: the factory names the fields it should not hold when it starts (and `factory validate` notes them without failing), the next save in Settings moves them out, and `factory settings --move` does it from the command line. Commit `factory.json` after either. `factory settings` alone says what each file sets. Auto's on or off is kept in `.factory/state.json`, also per machine, and `port` stays in `factory.json` (the repo's docs name it; `FACTORY_PORT` overrides it on one machine).

`verify` and `setup` entries can be scoped to paths, so a change runs only the checks it needs: `{ "run": "cd apps/api && uv run pytest", "paths": ["apps/api/**"] }` runs only when the change touches the API. An entry without `paths` always runs. The Builder sees every command with when it applies; the Verifier and each fix round get only the ones the branch's changed files call for, with the rest named as not run. A scoped `setup` entry runs once per worktree, when the spec's code map or the changed files first touch its paths. On the board's Settings, a scoped entry is one line written `[apps/api/**] uv run pytest`.

`devServer` is a command the Verifier starts itself, or a stack the factory runs for it: `{ "services": [{ "name": "api", "run": "uv run uvicorn app:app --port {port}", "ready": "http://127.0.0.1:{port}/health" }, { "name": "web", "run": "npm run dev -- --port {port}", "env": { "VITE_API_URL": "http://127.0.0.1:{port:api}" }, "ready": "http://127.0.0.1:{port}/" }], "timeoutSec": 120 }`. Each service gets a free port of its own (`{port}`, or `{port:<name>}` for another service's, and `PORT` in its environment), so a card never takes your ports or another card's. The factory starts the stack before the Verifier, waits for every `ready` URL, tells the Verifier where each service is, and stops the whole stack (each service's process group) when the Verifier answers, whatever it answered. The stack gets the agents' environment without tokens. Before it starts, every `setup` command that has not run in the worktree yet runs, scoped ones included: the stack starts every service whatever the change touches, so a web-only story still needs the API's install. If it doesn't start (a setup command failing included), the card stops with the service's last lines; reply `retry` to start it again.

`handoff.workflows` lists GitHub Actions workflows the factory runs on the branch before it hands the PR over, such as a baselines refresh: `{ "workflow": "e2e-baselines.yml", "paths": ["apps/web/src/**"], "inputs": { … }, "timeoutMin": 30 }`. Each one whose `paths` the branch touches (any change when unset) is dispatched on the branch (it needs `workflow_dispatch`), and the factory waits for its run. The PR description and the hand-off comment name each run, how it ended and the files it committed; the worktree follows those commits. A run that fails or times out stops the card: reply `retry` to run it again, or `skip` to hand over without it.

A workflow that commits pushes with `GITHUB_TOKEN`, and GitHub starts no `pull_request` run for that push (or one with no jobs that waits for approval), so the required checks would never run on the new head. When a hand-off workflow committed, the factory makes sure CI runs on it. A draft whose CI listens to `ready_for_review` (`on: pull_request: types: [opened, synchronize, reopened, ready_for_review]`) gets its run when the factory marks it ready. Otherwise (a PR already ready after a CI fix round, or a CI that leaves `ready_for_review` out) the factory starts `handoff.ci` on the branch once the PR is ready: name the CI workflow there (it needs `workflow_dispatch`). With neither, the card stops before the hand-off and says so: add `handoff.ci` and reply `retry` (factory.json is read again, no restart), or push a commit yourself and reply `skip`. The factory reads the workflow files in the card's worktree: `handoff.ci` when set, else every workflow.

Before any of that, the hand-off runs `factory validate` on the branch: the spec, and every factory artifact the branch adds or changes. A problem goes back to the Builder as a fix round (reviewers `factory validate`), so a PR is never marked ready with an artifact the repo's own validate job rejects. A spec from before v1, on a card resumed across the upgrade, is carried up to v1 first.

**What stops a card.** The Planner sorts each open point as an ambiguity, contradiction, risk, scope or design question. On a low-impact card whose questions are all ambiguities, each with a recommended option, the factory takes the recommendations (the spec is already written on them), posts them as a `Factory · decisions taken` comment and builds. A contradiction, risk, scope or design question stops the card whatever its impact, and so does any question on a medium or high impact plan.

### Gate A and Gate B: checks the factory runs itself

Two gates sit in the pipeline, and no agent runs either of them ([ADR 0009](decisions/0009-gates.md)):

- **Gate A, between Build and Review.** With `gate` in factory.json (`{ "checks": ["npm run typecheck", "npm run lint", { "run": "npm test -- --coverage", "paths": ["web/**"] }] }`), every Builder round goes to the `gate` station first. The factory runs the checks in the card's worktree, one card at a time, and keeps every line they print in `.factory/log/gate-<card>-<sha>.log`. A pass is one line in the activity and costs no tokens. A failure sends the Builder only the failing lines (at most `maxLines`, default 150) and the log's path, so it never reads the whole log. A check that fails and then passes when run again (`retries`, default 2) is marked flaky instead of being sent back. Files left uncommitted fail the gate (`strays`). After `maxRounds` failures in a row (default 2) the card stops for you: reply `fixed` or `retry` to run the gate again, `rerun` (the **Rerun failed** button on the card's row) to run only the checks that failed again on the same commit while the ones that passed keep their result (a flake past its retries, a service that was down: no Builder, no cost), or say what the Builder should do. A head that passed is never run again. After a fix (a review's blockers, a failed Verify), a check scoped by `paths` that passed on the last passing head keeps its result when the fix touched none of its paths (`kept`, shown as "passed before, kept"); a check without `paths` runs every time.
- **Gate B, before you merge.** The project's CI on the handed-over PR (GitHub Actions, or `localCi` below): the full suite, once per head. A red head goes back to the Builder; with `localCi`, with the failing lines of its log.

**Mechanical conflicts.** Before its checks, Gate A merges the base branch in when it moved (`gate.mergeBase`, default on), so the checks judge what will be merged; Gate B does the same when a handed-over PR conflicts. A conflict in a file that a factory.json `conflicts` rule covers is settled by the rule with no agent: `{ "paths": ["web/e2e/**/*-snapshots/*.png"], "take": "base" }` takes the base's version (add `run` to regenerate the files, `{files}` names them), `"take": "branch"` keeps the card's, and `"take": "both"` keeps both sides' lines (a changelog). A conflict in any other file is a real code conflict: the merge is undone and the Builder is told which files conflict.

**Cards that share files wait.** With `holdSharedFiles: true`, a planned card waits before Build while a card already building or further on changes a file its spec's code map names (a file a `conflicts` rule covers doesn't count). The card says which card and files it waits for, and builds once that card is merged, so neither has to merge the other's changes and run CI again.

Put the fast, deterministic checks in Gate A (types, lint, format, build, size and bundle limits, unit tests with their coverage floor, the changed e2e specs) and leave the slow full e2e suite to Gate B. Without `gate`, Build goes straight to Review as before.

### Local CI: when GitHub Actions can't run

GitHub Actions stops when the account's minutes or spending limit run out, or a payment fails, and then every job is refused. Actions still reports those jobs as `skipped`, which reads as a pass. `localCi` keeps the line going without it: `{ "run": "scripts/ci-local.sh --post all", "timeoutMin": 60 }`. With it on:

- For each handed-over PR (in Merge), the factory runs the command on its own machine, one head at a time, in a clean detached checkout of the PR's head under `.factory/ci/`. The output goes to `.factory/log/ci-<sha>.log`. The placeholders `{sha}`, `{branch}` and `{pr}` are filled in, shell-quoted, and also passed as `FACTORY_SHA`, `FACTORY_BRANCH` and `FACTORY_PR`.
- The command posts one GitHub commit status per check (`gh api -X POST repos/<owner>/<repo>/statuses/<sha> -f context=check -f state=success`). Commit statuses are not part of Actions, so the PR page and branch protection show them too. You can run the command by hand on any branch; a head that already has a status for a required check is not run again.
- The command is also told what it need not repeat. `FACTORY_GATE_PASSED` lists the Gate A commands (one per line, exactly as `gate.checks` writes them) that passed on the same code: Gate A's last passing head is an ancestor of this one, no merge came in between, and nothing changed since in the check's `paths` (a check with no paths: nothing changed at all). `FACTORY_GATE_SHA` is that head. A check Gate A kept from an earlier head never counts. Any other difference, the base merged in included, leaves the list empty and the command runs everything. Saolora's `scripts/ci-local.sh` skips its web typecheck, lint, format and unit tests that way.
- A red head runs once more before a fix round, and only its failed checks: `FACTORY_CI_ONLY` names the required checks whose status failed (space-separated), and the passing ones keep their statuses. A command that ignores it runs everything again, as before. The failed run's log is kept as `ci-<sha>.1.log` (then `.2`, …); the newest is always `ci-<sha>.log`.
- A run that failed because of the machine (a full disk, Docker not running, out of memory, no network, a checkout that could not start) is not sent to the Builder: the card stops for you, and "rerun" runs the failed checks again once it is fixed. Gate A does the same for its checks.
- Only commit statuses count toward `requiredChecks`, so a refused (skipped) Actions job never passes a PR. A required check the command leaves unreported (it crashed, or hit `timeoutMin`) gets an `error` status, which fails the PR instead of leaving it pending forever.
- `handoff.ci` is not dispatched, and a hand-off workflow that has `run` runs that command in the card's worktree instead of the workflow (`{ "workflow": "e2e-baselines.yml", "run": "scripts/e2e-local.sh --update" }`). The factory commits what it leaves changed and pushes the branch; local CI then runs on the new head.

Turn it off (remove `localCi`) once Actions runs again; both can't own the same check names at once.

Once a PR is handed over, the factory keeps watching it. While Auto is on, a failing check (only those in `requiredChecks`, when it is set) or a conflict with the base sends the card back: the Builder gets a fix round, which counts toward `maxFixRounds`, the Reviewer reviews only the commits since the red head, and the card is verified and handed over again. Each red head starts one round; when the rounds run out, the card stops for you. A review's blockers work the same way: after the Builder's fix the Reviewer reviews only the commits since that review, checking each blocker is fixed and the fix adds nothing wrong, instead of the whole PR again. A high-impact card gets the whole review again.

`branch` names each card's branch. The default is `feature/{change}` (`feature/pay-01-payout-list`, or `feature/issue-12-payout-list` for an issue with no code). Its placeholders are `{type}` (`feature`, `bugfix` for a `type:bug` issue, `task` for a chore or docs), `{code}` (the story code in lower case, or `issue-<n>` when the issue has none), `{slug}` (the title), `{n}` and `{change}` (the code and slug, or `issue-<n>-<slug>`). Saolora's convention is `{type}/{code}-{slug}`, which gives `feature/pay-01-payout-list`. A template must use `{n}`, `{code}` or `{change}` so no two cards share a branch; one that doesn't is named when the factory starts, and the default is used. `context` lists what the Planner reads as the repo's truth, highest precedence first: each entry has a `path`, an optional `for` (what it settles) and `archive: true` for history that never settles a question, such as an old BMAD output folder. Files missing on the branch are left out of the prompt. Without it, the Planner reads CLAUDE.md, AGENTS.md, then the PRD, EXPERIENCE, DESIGN and architecture docs.

## Deploys

The Deploy page (`#/deploy`, key 4) ships merged work. Nothing deploys by itself: each environment waits for you to press **Deploy**, then a box lists what ships (the merged PRs, with their cards, since the environment's last deploy by the factory) and calls out database changes before you confirm. The box reads the base branch again, and the deploy runs only on the commit it showed.

Set targets up on the board: **Add a target** on the Deploy page (or, with none yet, one of three starting points: an API by a command, a website by a GitHub workflow, infrastructure) opens an editor for the name, how it ships, the paths that count, the environments in order, the health check and what a failure does. Each field that needs a fix says so, and nothing is written until you press **Save changes**. A rename keeps the target's id, so its deploys stay its own.

Targets live in `factory.json` under `deploy.targets`. Each one runs a command or starts a GitHub Actions workflow, once per environment:

```json
{
  "deploy": {
    "targets": [
      { "name": "API", "kind": "workflow", "workflow": "api-deploy.yml", "envs": ["production"] },
      { "name": "Web", "kind": "workflow", "workflow": "web-deploy.yml", "envs": ["production"], "after": "api" }
    ]
  }
}
```

- `envs` is the order they deploy in. One is fine (production only). The first gets the base branch's head; each later one gets what the one before runs.
- A `command` target runs one step per line in a clean copy of the commit, with `{env}` and `{sha}` filled in and `FACTORY_ENV`, `FACTORY_SHA` set. It runs with your environment, since you started it.
- A `workflow` target is started with `workflow_dispatch` on the base branch, with its `inputs` (`{env}`, `{sha}` filled in), and followed job by job until it ends. With more than one environment it needs an input carrying `{sha}`.
- `paths` limits what counts as shipping to the target; `after` names a target that ships first (the box warns while it has work waiting); `deploy.migrations` lists the globs of database changes (default: `migrations/`, `migrate/`, `*.sql`, `schema.prisma`).

When a deploy ends well, every card it took (the merged PRs the factory built, since the environment's last deploy) is marked shipped: its Done card says where ("Shipped to production"), its issue gets a "Factory · shipped to …" comment with the run's link, and the `shipped` label once it reaches the target's last environment.

`version: { "url": "https://{env}.example.com/version" }` lets each environment say what it runs: a JSON answer with `sha`, `commit` or `version`, or text holding a commit. The Deploy page shows it next to what Factory last deployed, and counts what waits from it, so a deploy made outside Factory is seen. A URL that doesn't answer, or names a commit the base branch doesn't have, says so on its environment; deploys still work.

When a deploy goes wrong:

- `health: { "url": "https://{env}.api.example.com/health", "wait": 60 }` adds a last step: the factory reads the URL until it answers 2xx, for up to `wait` seconds (5 to 900). Only `https://`, or `http://localhost`.
- A failed deploy goes back to the release the environment ran before (`onFail: "rollback"`, the default), once something ran past the checkout. A command target runs its command again on that commit; a workflow target needs `rollback: { "inputs": { "release": "{sha}" } }`, the inputs its workflow takes to deploy an older release. `onFail: "stop"` leaves the environment as it is and tells you. Never a rollback of a rollback.
- When you open a failed deploy, the Deployer (`agents/deployer.md`, read-only) reads its steps, the end of its log and the code, and says what failed, why, and your next step. It runs once per failed deploy, and changes nothing.
- A failed deploy waits on Your turn, saying what users kept ("Production went back to 0de4239, so users kept the version they had"), until you press **Mark as handled**.
- **Stop deploy** cuts off the running step (its process group, or cancels the workflow run). What ran stays done and nothing rolls back by itself.
- **Roll back to …** on an environment takes it back to the release before the one it runs, after a confirm that lists the cards taken back. They lose their shipped mark, their issue gets a "Factory · taken back" comment and loses the `shipped` label. Only code goes back: a database change stays.
- While a deploy runs, a bar shows how far it is, going by the last good deploy's time.

Each deploy's log is in `.factory/deploys/<id>.log` and on the board.


## Watching a release

With `watch` in factory.json, every good deploy to a watched environment is read again after it ships. Rollbacks are not watched. By default the watched environment is each target's last one.

```json
"watch": {
  "windows": [1, 24, 72],
  "sources": [
    { "name": "Errors", "run": "node scripts/watch-errors.mjs", "timeout": 60 }
  ]
}
```

- At each window (hours after the deploy ended), every source runs in the main checkout with your environment, so it uses its own credentials.
  - It gets `FACTORY_WATCH_FROM`, `_TO` and `_BEFORE_FROM` (ISO times), plus `_SHA`, `_PREV_SHA`, `_TARGET`, `_ENV` and `_FILES` (the files the release changed, one per line).
  - It prints `{"checks": [{"name", "before", "after", "unit"?, "max"?, "rise"?, "noise"?, "status"?, "link"?, "series"?}], "links"?, "note"?}`. `before` is the same length of time before the deploy. `series` (`{"before": [..], "after": [..]}`, oldest first, at most 48 each) draws the check's chart on the board.
  - A number is a problem past `max`, or when it rose by more than `rise` times (1.5 by default) and by more than `noise`.
- A source that fails, times out, prints no JSON or answers no checks is **unchecked**. It is never taken as healthy.
- When a source finds a problem, the read-only Watcher (`agents/watcher.md`) ties it to the shipped card that most likely caused it. It sees only the numbers and the code, never user content.
- Each shipped card gets one comment per window: "Factory · watch · 24 h after deploy: ok | problem", with the numbers and links.
- The release report is on the deploy's log side. The environment card shows each window's result.
- A newer release or a rollback skips the windows still waiting.
- Watch only reads. It never rolls back: you decide on the Deploy page.

### Built-in sources

Three kinds are built in. They read with your own credentials, and every query asks only for counts, rates, durations or dollars. A source never reads an event's text, a log line or a request's content, so a report can't quote what a user wrote.

```json
"sources": [
  { "name": "PostHog", "kind": "posthog", "project": 12345, "pages": { "apps/web/src/pages/Study*": "/study" },
    "funnels": [{ "name": "Review", "steps": ["review_started", "review_finished"] }] },
  { "name": "AWS", "kind": "aws", "profile": "readonly", "functions": ["saolora-api"], "apis": ["a1b2c3"],
    "distributions": ["E1ABC"], "tables": ["saolora-owned"], "logGroups": ["/aws/lambda/saolora-api"],
    "routes": { "apps/api/src/**/sync/**": "POST /v1/sync/push" }, "budget": "monthly" },
  { "name": "Claude", "kind": "anthropic", "workspaces": ["wrkspc_..."] }
]
```

- **posthog** reads, through HogQL with `POSTHOG_PERSONAL_API_KEY` (`keyEnv` to rename it):
  - errors and new error issues
  - pageviews and bounce on the pages the release changed (`pages` maps file globs to paths)
  - each funnel's conversion
  - A fall is the problem for pageviews and funnels.
- **aws** reads, through your `aws` CLI (`profile`, `region`, default eu-west-1):
  - alarms that went to ALARM
  - Lambda errors, throttles and p95 duration
  - API Gateway 4xx and 5xx
  - CloudFront 5xx rate (from us-east-1)
  - DynamoDB throttles
  - a Logs Insights count of error lines on the routes the release changed
  - cost per day from Cost Explorer, from the 24 h window on (each call costs $0.01; `"cost": false` turns it off)
  - a budget's forecast against its limit
  - Every call is a describe, a get or a query.
- **anthropic** reads the Usage and Cost Analytics API with an Admin API key in `ANTHROPIC_ADMIN_KEY`: model cost, tokens and requests for the window, as totals only. Its data lands 4 to 24 hours late, so an early window may be unchecked or say how far it counted.

### Findings become Inbox issues

Every problem a watch run finds becomes one issue labelled `watch`. Triage ranks it with the rest of the Inbox.

- The issue holds:
  - the release
  - a before/after table of the numbers
  - the source's links
  - the card the Watcher tied the problem to
- The same problem (same target, environment, source and check) seen again comments on its open issue instead of opening another.
- A finding at `watch.stopAt` times its number before stops the line. From nothing, it takes `stopAt` itself. The default is 10; set `false` to turn it off.
- When the line stops:
  - Auto takes no new card.
  - The stop waits on Your turn and on the environment's card, and the phone gets a push.
  - It clears when you roll the release back, ship a newer one, or press **Keep it running**.
- Watch itself never rolls back.
