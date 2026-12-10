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
  review["<b>4 · Review</b><br/>Reviewer: four lenses"]
  verify["<b>5 · Verify</b><br/>Verifier: proof in a browser"]
  merge["<b>6 · Merge</b> (you)<br/>read the walkthrough, merge"]
  deploy["<b>7 · Deploy</b> (you, one click)<br/>health check, rollback · TBD"]
  watch["<b>8 · Watch the release</b><br/>PostHog, AWS, cost · TBD"]
  idea --> plan --> build --> review --> verify --> merge --> deploy --> watch
  review -. blockers .-> build
  verify -. fails .-> build
  watch -. findings become new issues .-> plan
  classDef human fill:#fff4e5,stroke:#d97706,color:#000
  classDef tbd stroke-dasharray:4 3
  class idea,merge,deploy human
  class deploy,watch tbd
```

Orange is you; ◆ is a stop where the crew waits for your answer; dashed is still TBD.

**Where your time goes**

- **Up front, the macro decisions.** `factory idea` questions the idea with you and writes the brief, the screens and the stories.
- **During the build, the odd small one.** The crew asks a question with its recommended answer already picked, or asks you to approve a high-impact plan. Answer on the board or in a GitHub comment.
- **At the end, two clicks.** You read the walkthrough and the evidence, then merge. Deploys are only ever your click: there is no auto-deploy, staging included.

**Quality gates.** Every card runs your repo's own checks (typecheck, lint, tests) and follows the PR's CI. A reviewer checks the diff through four lenses. A verifier proves each acceptance criterion in a real browser and saves screenshots and data on an evidence page.

## See it

**Every epic gets a home.** The idea step writes a product brief, the UX with every screen and state, and the architecture with its data and contracts, all on the epic page beside the stories' progress.

![Epic page, Architecture tab: how it fits together, new and changed parts, data tables and API contracts](docs/screenshots/concept/epic-architecture.png)

<sub>Design concept (sample data): lands with [BOARD-03](https://github.com/GuilhermeCampano/factory/issues/34) and [BOARD-07](https://github.com/GuilhermeCampano/factory/issues/77).</sub>

**Every criterion is proved.** The Verifier runs each acceptance criterion and edge case and writes an evidence page per card, with screenshots, requests, and the data before and after.

![The evidence page for a card: cases passed, by kind, with the proof for each](docs/screenshots/evidence.png)

**Deploys wait for your click**, and a release watcher follows errors, alarms and cost afterwards. [More screens, built and planned →](docs/gallery.md)

## Try it

In a clone of your repo, with `gh auth login` done and Claude Code signed in:

```sh
npx github:GuilhermeCampano/factory#v0.1.0    # serves the board at http://localhost:4400
factory idea "let customers use discount codes"
factory validate                               # checks specs, epics and evidence against their formats
```

The first run writes a `factory.json` for you to check and commit. Every agent is a real Claude Code session on your login: you can watch it, message it, interrupt it, or take it over in your terminal.

## Status

v0.1. The loop from idea to merge works today. Deploy, the release watcher and retros are next. [Full scope, stage by stage →](docs/scope.md)

| | Works today | Next |
|---|---|---|
| Idea | brief, screens, stories, epic on GitHub | full PRD, UX with mockups, architecture ([PLAN](https://github.com/GuilhermeCampano/factory/issues/38)) |
| Plan, build, review, verify | the whole crew, stops, fix rounds, evidence pages | deeper build and review, CI fix loop ([DLV](https://github.com/GuilhermeCampano/factory/issues/47)) |
| Safety | owner-only answers and issues, crash-safe state, resume after restart | state machine, budgets ([SAFE](https://github.com/GuilhermeCampano/factory/issues/15)) |
| Deploy and watch | Deploy page with a confirm box, production-only targets | one-click deploy with rollback, release watcher ([OPS](https://github.com/GuilhermeCampano/factory/issues/61)) |
| Board | crew, Your turn, live sessions, epics, keyboard | redesign, phone board ([BOARD](https://github.com/GuilhermeCampano/factory/issues/31)) |

## Docs

- [Using the factory](docs/guide.md): setup, ideas and epics, the board, the pipeline, what each agent may use, `factory.json`
- [Artifact formats](docs/format/README.md): every file the factory writes or reads, field by field, with examples
- [Pipeline](docs/pipeline.md): every move a card can make, generated from the code
- [Gallery](docs/gallery.md): every screen, built and planned
- [Saolora parity](docs/migration/saolora-parity.md): every rule of Saolora's in-repo factory and where it lives here (MIG-01)
- [Scope](docs/scope.md): what works today and what's TBD, each linked to its ticket
- [Developing it](docs/development.md): releases, the code, the checks
- [Decisions](docs/decisions/): why it's built the way it is
- [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md): how to send a change, and how to report a hole privately

## License

[MIT](LICENSE). The skills adapt ideas from [BMAD Method](https://github.com/bmad-code-org/BMAD-METHOD) (MIT).
