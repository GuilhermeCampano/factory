# Software factory

**You make the big decisions. A crew of Claude Code agents builds, reviews and verifies the rest.**

Spend your time on the idea, the requirements, the UX and the architecture. The crew turns each story into a reviewed, verified pull request, and only stops to ask you the occasional small question. Nothing reaches `main` or production without your click.

![The board: the crew at the top, what waits on you on the right, and a column per station](docs/screenshots/board.png)

<sub>The board, with sample data.</sub>

## How it works

```mermaid
flowchart TD
  idea["<b>1 · Idea</b> (you)<br/>PRD, UX, architecture, stories"]
  plan["<b>2 · Plan</b><br/>Planner writes the spec<br/>◆ may ask you or need your approval"]
  build["<b>3 · Build</b><br/>Builder: code, tests, PR, CI<br/>◆ may ask you"]
  review["<b>4 · Review</b><br/>Reviewer: review lenses"]
  verify["<b>5 · Verify</b><br/>Verifier: proof in a browser"]
  merge["<b>6 · Merge</b> (you)<br/>read the walkthrough, merge"]
  deploy["<b>7 · Deploy</b> (you, one click)<br/>health check, rollback"]
  watch["<b>8 · Watch the release</b><br/>PostHog, AWS, cost"]
  idea --> plan --> build --> review --> verify --> merge --> deploy --> watch
  review -. blockers .-> build
  verify -. fails .-> build
  watch -. findings become new issues .-> plan
  classDef human fill:#fff4e5,stroke:#d97706,color:#000
  class idea,merge,deploy human
```

Orange is you; ◆ is a stop where the crew waits for your answer.

**Where your time goes**

- **Up front, the macro decisions.** `factory idea` questions the idea with you and writes the brief, the screens and the stories.
- **During the build, the odd small one.** The crew asks a question with its recommended answer already picked, or asks you to approve a high-impact plan. Answer on the board or in a GitHub comment.
- **At the end, two clicks.** You read the walkthrough and the evidence, then merge. Deploys are only ever your click: there is no auto-deploy, staging included.

**Quality gates.** Every card runs your repo's own checks (typecheck, lint, tests) and follows the PR's CI. A reviewer checks the diff through several lenses (blind, edge cases, acceptance, structure, and your own). A verifier proves each acceptance criterion in a real browser and saves screenshots and data on an evidence page.

## See it

**Every epic gets a home.** The idea step writes a product brief, the UX with every screen and state, and the architecture with its data and contracts, all on the epic page beside the stories' progress.

![Epic page, Architecture tab: how it fits together, new and changed parts, data tables and API contracts](docs/screenshots/epic-architecture.png)

<sub>The epic page, with sample data.</sub>

**Every criterion is proved.** The Verifier runs each acceptance criterion and edge case and writes an evidence page per card, with screenshots, requests, and the data before and after.

![The top of an evidence page: the score by result (pass, partial, for you, fail) and the diagrams of how the change works](docs/screenshots/evidence-top.png)
<sub>The top of the page: an honest score, then how the change works (sample data).</sub>

![One case of an evidence page: its screenshot, the requests and answers, and the code that decides it, highlighted](docs/screenshots/evidence-case.png)
<sub>One case, open: the screenshot, the wire, and the code that decides it.</sub>

**Deploys wait for your click**, and a release watcher follows errors, alarms and cost afterwards. [More screens, built and planned →](docs/gallery.md)

## Try it on the playground

[factory-playground](https://github.com/GuilhermeCampano/factory-playground) is a tiny reading-list app (a web page and an API, CI, a GitHub Pages deploy) set up to exercise every feature. With Node 22, `gh auth login` done and Claude Code signed in:

```sh
git clone https://github.com/GuilhermeCampano/factory-playground && cd factory-playground
scripts/factory.sh                                     # installs the pinned factory, board at http://localhost:4401
scripts/factory.sh idea "Book details from a catalog"   # plan an epic with you: PRD, UX, architecture, stories
scripts/factory.sh board --watch                       # or follow it in the terminal (another tab)
```

Then turn on **Auto** on the board, answer what lands in **Your turn**, merge, and deploy from the Deploy page, or do it all [from the terminal](#use-it-from-the-terminal). The playground's README has the steps, and [`docs/factory-coverage.md`](https://github.com/GuilhermeCampano/factory-playground/blob/main/docs/factory-coverage.md) maps each factory feature to what exercises it.

## Use it on your repo

```sh
npm install --prefix ~/.factory github:GuilhermeCampano/factory   # npm 10 can't run a GitHub package with npx or -g
cd your-repo && ~/.factory/node_modules/.bin/factory              # serves the board at http://localhost:4400
~/.factory/node_modules/.bin/factory validate                     # factory.json, specs, epics and evidence against their formats
```

The first run writes a `factory.json` for you to check and commit ([every field, with a minimal and a full example](docs/factory-json.md)); this machine's crew choices, budgets and cards in flight go in the gitignored `factory.local.json`, which the board's Settings write. Every agent is a real Claude Code session on your login: you can watch it, message it, interrupt it, or take it over in your terminal. To pin a version in the repo, copy the playground's `scripts/factory.sh` and `.factory-version`.

### The factory's skills in your own Claude Code

This repo is a Claude Code plugin marketplace (`software-factory`, the plugin in [`plugin/`](plugin)). In a repo that pins the factory, load its skills at the pinned commit:

```sh
scripts/factory.sh skills           # .claude/settings.json loads the factory repo at the commit .factory-version pins; commit it
scripts/factory.sh skills --check   # does it? (`factory validate` fails while the two commits disagree)
```

That adds the factory repo, at that commit, to `extraKnownMarketplaces` and turns on `factory@software-factory`. Everyone who clones the repo gets `/factory:idea`, `/factory:status` and the rest: Claude Code registers the marketplace once they trust the folder, then `/reload-plugins` (or a new session) loads it, and from then on every session does. When you move the pin, run it again and commit: Claude Code fetches the new commit at its next start. Running it again changes nothing when the settings are right, and it keeps every other setting. The skills run the factory's commands as `factory …`; the plugin's `bin/factory` finds your `scripts/factory.sh` (or `node_modules/.bin/factory`) for that.

Without a pin, add it by hand: `/plugin marketplace add GuilhermeCampano/factory`, then `/plugin install factory@software-factory`. A ref needs Claude Code 2.1.324 or later; Claude Code on the web skips marketplaces a repo lists, because it shows no trust dialog.

## Use it from the terminal

The board's page is optional. `factory` (or `scripts/factory.sh`) runs the board's server and the crew in one terminal; everything else works from another, in the same repo:

![factory board --watch: what needs you, a column per station, the inbox and the crew](docs/screenshots/tui.png)
<sub>`factory board --watch` on the demo data.</sub>

```sh
factory board --watch            # the board, live: ↑↓ select a card, Enter opens it, a answers its stop, o/p open the issue/PR, q quits
factory board                    # the same, printed once (sized to the terminal; it reads .factory/state.json when the board is off)
factory status                   # what needs you first, each stop with its questions, then every column (--json for a script)
factory answer 12 "1a 2b"        # answer a stop: "approve" a plan, questions by number and letter, "retry"
factory auto on                  # Auto takes cards from the Inbox (off, or no argument to read it)
factory run 12                   # start #12 from the Inbox, or carry a paused card on; `factory stop 12` pauses it
factory say 12 "use the helper"  # message the agent on the card (--interrupt to cut in)
factory deploy api production    # what ships, then "Deploy this? [y/N]", then each step (`factory deploy` lists targets)
```

`factory statusline` gives Claude Code's status line one line (`factory: 3 running · 2 need you · 4 in inbox`), and in Claude Code itself `/factory:status`, `/factory:idea` and the rest work once the skills are wired (below). Merging stays on GitHub (`gh pr merge`). Settings, the evidence page and the epic pages still need the page, or the files. [The board in a terminal →](docs/terminal.md) · [every command →](docs/guide.md#from-the-terminal)

## Status

Every planned feature is built and tested with a fake Agent SDK and a fake `gh`: idea to merge, deploy with rollback, the release watcher, retros, the Projects mirror. Next is proving it with real agents on factory-playground, then v1.0 ([TRY](https://github.com/GuilhermeCampano/factory/issues/81)), then Saolora moves onto it. [What's built and what's proven, stage by stage →](docs/scope.md)

## Docs

- [Using the factory](docs/guide.md): setup, ideas and epics, the board, the pipeline, what each agent may use, `factory.json`
- [The board in a terminal](docs/terminal.md): `factory board`, live with `--watch`, and a line for Claude Code's status line
- [factory.json](docs/factory-json.md): every field of `factory.json` and `factory.local.json`, generated from the schema, with a minimal and a full example
- [Artifact formats](docs/format/README.md): every file the factory writes or reads, field by field, with examples
- [Pipeline](docs/pipeline.md): every move a card can make, generated from the code
- [Gallery](docs/gallery.md): every screen, built and planned
- [Saolora parity](docs/migration/saolora-parity.md): every rule of Saolora's in-repo factory and where it lives here (MIG-01)
- [Scope](docs/scope.md): what's built and what's proven on a real run, stage by stage
- [Developing it](docs/development.md): releases, the code, the checks
- [Decisions](docs/decisions/README.md): the ADRs, why it's built the way it is
- [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md): how to send a change, and how to report a hole privately

## License

[MIT](LICENSE). The skills adapt ideas from [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) (MIT).
