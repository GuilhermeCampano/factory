# Decision records

Each file records one decision that shapes the factory: the context, what was decided, and what it costs. A record is never rewritten once accepted; a later decision that changes it gets a new record, and the old one is marked **Superseded by** that record.

| # | Decision | Status |
|---|---|---|
| [0001](0001-spec-format.md) | Specs are the factory's own artifacts, made formal | Accepted, 2026-12-09 |
| [0002](0002-typescript.md) | The server is strict TypeScript, compiled on install | Accepted, 2026-12-09 |
| [0003](0003-state-store.md) | State lives in one JSON file per repo, under `.factory/` | Accepted, 2026-12-09 |
| [0004](0004-never-merges.md) | The factory never merges, and deploys only on the owner's click | Accepted, 2026-12-09 |
| [0005](0005-artifact-publishing.md) | Evidence reaches a Claude artifact through the owner's interactive session | Proposed, 2026-12-10 |
| [0006](0006-preact-board.md) | The board's views are Preact components, with no build step | Proposed, 2026-12-10 |
| [0007](0007-s3-evidence.md) | Evidence reports can go to an S3 bucket, uploaded by the factory with the AWS CLI | Proposed, 2026-12-12 |
| [0008](0008-images-out-of-git.md) | Rendered mockups and screenshots stay out of git | Proposed, 2026-12-12 |
| [0009](0009-gates.md) | Two gates the factory runs itself: Gate A before Review, Gate B before you merge | Proposed, 2026-12-23 |

New records take the next number and this layout: Status, Context, Decision, Consequences, and the options considered.
