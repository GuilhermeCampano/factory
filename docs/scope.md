# Scope: what's built and what's proven

Every planned feature is built and tested with fakes (a fake Agent SDK and a fake `gh`). Real agents have run it on [factory-playground](https://github.com/GuilhermeCampano/factory-playground) (the TRY epic, stopped after five stories) and on Saolora's stories since 11 December 2026; the table below still lists each stage's planned proof. Epics and tickets live as [issues](https://github.com/GuilhermeCampano/factory/issues) in this repo.

| Stage | Built | Proven on a real run |
|---|---|---|
| **Idea** (you, macro) | `factory idea` conducts forge, PRD, UX with mockups for every state, architecture, stories and the hand-off, each in its own skill with review lenses; `factory ready` checks the plan; features, context sources, slices as issues | PRD, UX and architecture steps on a real epic ([#39](https://github.com/GuilhermeCampano/factory/issues/39), [#40](https://github.com/GuilhermeCampano/factory/issues/40), [#41](https://github.com/GuilhermeCampano/factory/issues/41)), at TRY-02 |
| **Spec format** | versioned formats with JSON Schemas, `factory validate` (`factory.json` included), `factory migrate`; decision record [0001](decisions/0001-spec-format.md) | TRY-02 |
| **Inbox and triage** | owners' issues only, triage into priority, size and type labels, your own order, Auto with daily and per-card budgets | TRY-02 |
| **Plan** (small decisions) | spec with a QA matrix, impact rating, typed questions with a recommended answer, decidable ones taken and logged, approval stop for high-impact plans, `factory impact` and change requests | TRY-03 |
| **Build** | build at full depth with a self-review, respec when a spec is too big, branch names from a template, a multi-service dev stack on free ports, a cap on cards in flight | TRY-02 |
| **Quality gates and CI** | your `verify` commands, scoped by path; the card follows the PR's required checks and fixes red CI and conflicts itself; hand-off workflows run on the branch | TRY-02, TRY-03 |
| **Review** | review lenses in parallel (blind, edge cases, acceptance, structure, your own), blockers vs nits, a walkthrough for you | TRY-02 |
| **Verify and evidence** | every criterion proved in a browser at phone and desktop widths; an evidence page per card, published to an artifact by you; a journey run across a feature's merged stories; a live run when you ask | TRY-02, TRY-04 |
| **Merge** (you) | PR marked ready with walkthrough and evidence; you merge, the card moves to Done | TRY-02 |
| **Deploy** (you, one click) | Deploy page with a target editor, production-only targets, a confirm box with what ships, health check, rollback, version readout, a Deployer agent that explains a failed log | TRY-04 (GitHub Pages on factory-playground) |
| **Watch the release** | release watcher over 1 h, 24 h and 72 h with PostHog, AWS and model-cost sources; findings filed as `watch` issues; a stop of the line on repeated findings | TRY-04 |
| **Learn** | retrospectives (`factory retro`), correct course (`factory impact`, `--change`), deferred-work log | TRY-04 |
| **Board** | navigation, Your turn, epic pages, activity, settings with cost estimates, proof on the card, phone board, keyboard, light and dark | in use since BOARD; on real data at TRY-02 |
| **Safety** | only owners answer stops; only owners' issues reach an agent; crash-safe state, resume after restart, a state machine, one GitHub read per tick, agent limits enforced | TRY-02 |
| **Notifications** | desktop notifications, phone pushes (ntfy), a GitHub Projects mirror with Status, Iteration, Priority and Size | TRY-02 (Project 9) |

Before the factory drives a real product, it runs a whole epic on factory-playground and ships v1.0 ([TRY #81](https://github.com/GuilhermeCampano/factory/issues/81)). The decisions behind all this are in [`docs/decisions/`](decisions/).


## The flow in detail

See the diagram in the [README](../README.md#what-you-do-what-the-crew-does). A stop (◆ there) is a `Factory · needs you` comment on the issue, the `factory:needs-human` label, and a card on the board's **Your turn**. Answer it on the board, or by replying on GitHub (only people in `owners` can).
