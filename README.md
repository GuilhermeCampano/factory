# Software factory

**You decide what to build. A crew of Claude Code agents builds it, and proves it works before you merge.**

You write the idea, the UX and the architecture, and click merge and deploy. The crew plans, builds, reviews and verifies each story as a pull request, so you read proof instead of re-testing the change yourself. It runs on Claude Code today.

![The board: the crew at the top, what waits on you on the right, and a column per station](docs/screenshots/board.png)
<sub>The board in the browser, with sample data.</sub>

![factory board --watch: what needs you, a column per station, the inbox and the crew](docs/screenshots/tui.png)
<sub>The same board in a terminal (`factory board --watch`), with sample data. [Terminal guide →](docs/terminal.md)</sub>

## What you do, what the crew does

- **You:** decide the idea, the UX and the architecture, answer the odd question, read the evidence, click merge, click deploy.
- **The crew:** plans each story, builds it with tests, reviews the diff, and proves each criterion in a browser.

```mermaid
flowchart TD
  idea["<b>1 · Idea</b> (you)<br/>PRD, UX, architecture, stories"]
  plan["<b>2 · Plan</b><br/>spec, may ask you"]
  build["<b>3 · Build</b><br/>code, tests, PR, CI"]
  review["<b>4 · Review</b><br/>review lenses"]
  verify["<b>5 · Verify</b><br/>proof in a browser"]
  merge["<b>6 · Merge</b> (you)"]
  deploy["<b>7 · Deploy</b> (you, one click)"]
  watch["<b>8 · Watch the release</b>"]
  idea --> plan --> build --> review --> verify --> merge --> deploy --> watch
  review -. blockers .-> build
  verify -. fails .-> build
  watch -. findings become new issues .-> plan
  classDef human fill:#fff4e5,stroke:#d97706,color:#000
  class idea,merge,deploy human
```

<sub>Orange is you.</sub>

## Why the evidence report exists

Every card ends with a report you can read in a minute. It exists for two reasons:

1. **To confirm the feature really works.** Each acceptance criterion and edge case has its proof next to it: a screenshot, a test, or the request and response.
2. **To show what happens inside the app.** The flow, the requests and responses, and the code that decides each outcome. You learn the system as it grows, so you write better prompts and make better architecture choices.

The score is honest: "6 pass, 1 partial, 1 for you". A partial case names the proof it lacks, and a case only you can check is listed for you, never hidden.

![The top of an evidence report: the score by result and the diagram of how the change works](docs/screenshots/evidence-top.png)
<sub>The top of a report (sample data): the score, then how the change works.</sub>

![One case of an evidence report: its screenshot, the requests and answers, and the code that decides it](docs/screenshots/evidence-case.png)
<sub>One case, open: the screenshot, the wire, and the deciding code.</sub>

## Quality gates

- Every card runs your repo's own checks (typecheck, lint, tests) and follows the PR's CI.
- A reviewer reads the diff through several lenses: blind, edge cases, acceptance, structure.
- A verifier proves each criterion in a real browser.
- Nothing merges or deploys without your click.

## Quick start

```sh
npm install --prefix ~/.factory github:GuilhermeCampano/factory   # npm 10 can't run a GitHub package with npx or -g
cd your-repo && ~/.factory/node_modules/.bin/factory              # serves the board at http://localhost:4400
~/.factory/node_modules/.bin/factory validate                     # factory.json, specs, epics and evidence against their formats
```

Needs Node 22, `gh auth login` and Claude Code signed in. The first run writes a `factory.json` for you to check and commit. To try it on a small sample app first, follow the [getting started guide](docs/getting-started.md); more screens are in the [gallery](docs/gallery.md).

## Status

Every planned feature is built and tested with a fake Agent SDK and a fake `gh`: idea to merge, deploy with rollback, the release watcher, retros, the Projects mirror. Next is proving it with real agents on factory-playground, then v1.0 ([TRY](https://github.com/GuilhermeCampano/factory/issues/81)), then Saolora moves onto it. [What's built and what's proven, stage by stage →](docs/scope.md)

## Docs

- [Getting started](docs/getting-started.md): the playground walkthrough, your own repo, the skills, the terminal commands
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
