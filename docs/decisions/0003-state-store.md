# 0003. State lives in one JSON file per repo, under `.factory/`

- **Status:** Accepted, 2026-12-09
- **Tickets:** SAFE-03 (#18) hardens the writes

## Context

The factory remembers, per repo: one record per card it took (stage, branch, worktree, PR, agent sessions, fix rounds, cost), the Inbox order, spend per day, and whether auto mode is on. It runs as one process on the owner's machine, for one repo at a time, and the owner may stop and restart it at any point. GitHub stays the source of truth for issues, labels, comments and PRs; the state file only holds what GitHub does not.

## Decision

- State is one JSON file, `.factory/state.json`, in the target repo's checkout (gitignored), next to the cards' logs, evidence and worktrees.
- It is read once at start and written after every change.
- One factory process per repo. SAFE-03 makes a second process on the same repo exit with a clear message.
- SAFE-03 makes the writes durable: write to a temporary file and rename it over the old one, so a crash never leaves half a file, and give the file a schema version that migrates.

## Consequences

- No database to install or run; the owner can read and repair the file by hand.
- A restart picks up every card where it stopped, and anything lost can be rebuilt from GitHub (labels, comments, PR state).
- It does not scale to many writers or many repos in one process; neither is a goal.
- Until SAFE-03 lands, a crash during a write can corrupt the file.

## Options considered

- **SQLite.** Transactions and concurrent readers, but a native dependency for a few kilobytes of state.
- **GitHub only** (labels and hidden comments as state). No local state, but slow, rate-limited, and spend and sessions do not belong on issues.
- **One file per card.** Smaller writes, but the Inbox order and daily spend span cards and would need a file of their own anyway.
