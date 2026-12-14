# Gallery

The factory's screens. Built ones come from `npm run demo`; the rest are design concepts with sample data, each linked to the ticket that builds it.

**Every epic gets a home.** The idea step writes a product brief, the UX with every screen and state, and the architecture with its data and contracts. The epic page shows all three beside the stories' progress.

<sub>Design concept (sample data): the epic page lands with [BOARD-03](https://github.com/GuilhermeCampano/factory/issues/34) and [BOARD-07](https://github.com/GuilhermeCampano/factory/issues/77). Today an epic page shows the brief in tabs.</sub>

| Product brief | UX: screens and the journey |
|---|---|
| ![Epic page, Product brief tab: the problem, who it is for, done when, scope](screenshots/concept/epic-brief.png) | ![Epic page, UX tab: every screen with its states, and the journey](screenshots/concept/epic-ux.png) |

![Epic page, Architecture tab: how it fits together, new and changed parts, data tables and API contracts](screenshots/concept/epic-architecture.png)

**A card waits for you only when it must.** Open any card to see its stations, its spec and the agent's live session. A stop comes with the recommended answer already picked.

![A card waiting on you: the Planner's high-impact plan to approve, with the recommended answer marked](screenshots/answer-a-question.png)

**Every criterion is proved.** The Verifier runs each acceptance criterion and edge case and writes an evidence page per card. The page holds screenshots, requests, and the data before and after.

![The top of an evidence page: the score by result and the diagrams of how the change works](screenshots/evidence-top.png)

![One case of an evidence page: its screenshot, requests and answers, and the code that decides it](screenshots/evidence-case.png)

**Deploys wait for your click.** The Deploy page shows what will ship and warns about database changes, with the rollback ready. The release watcher then follows errors, alarms and cost at 1 h, 24 h and 72 h, and files what it finds as new issues.

<sub>Design concept (sample data): Deploy lands with [OPS](https://github.com/GuilhermeCampano/factory/issues/61). The release watcher ([OPS-04](https://github.com/GuilhermeCampano/factory/issues/65)) has no screen yet; it reports in Activity and on the issues.</sub>

| What ships | You confirm |
|---|---|
| ![Deploy page: targets, what is live, what is waiting, recent deploys](screenshots/concept/deploy-ready.png) | ![Deploy confirmation: the stories that ship and a database-change warning](screenshots/concept/deploy-confirm.png) |

![Activity: every agent step, decision and deploy, filterable](screenshots/concept/activity.png)

<sub>Design concept: Activity lands with [BOARD-05](https://github.com/GuilhermeCampano/factory/issues/36).</sub>
