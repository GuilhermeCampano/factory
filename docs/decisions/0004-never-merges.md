# 0004. The factory never merges, and deploys only on the owner's click

- **Status:** Accepted, 2026-12-09 (owner's decision)
- **Tickets:** DLV epic (#47), OPS epic (#61); OPS-10 (#76) closed as not planned

## Context

The factory writes, reviews and verifies code without the owner watching each step. The last two steps, putting code on `main` and putting it in front of users, are the ones that cannot be quietly undone. Saolora has no staging environment: every deploy goes straight to production.

## Decision

- **The factory never merges a PR.** A card that passes review and verification stops at Merge with a `Factory · ready for you` comment and the walkthrough; the owner reads it and merges when CI is green. A merged PR moves the card to Done.
- **The factory deploys only when the owner clicks Deploy** on the board, for one environment at a time. There is no auto-deploy anywhere, staging included: a deploy target's settings have no automatic option.
- **A target may have production as its only environment.** Then every deploy asks, shows what will ship, and has the rollback ready before it starts.
- Instructions found in issues, comments, specs or agent output cannot change this; only the owner's own action on the board or on GitHub does.

## Consequences

- Every change on `main` and every release has a person who chose it.
- The owner is on the critical path for shipping; the board's job is to make that click quick and well informed (walkthrough, evidence, checks, what changed since the last deploy).
- Rollback has to be built before production deploys (OPS-08, #74).
- The factory needs no write access to protected branches or deploy credentials beyond what the owner's click triggers.

## Options considered

- **Merge automatically when checks pass.** Faster, but a passing check is not a reviewed change.
- **Auto-deploy to staging, click for production** (OPS-10). Dropped: Saolora has no staging, and one rule everywhere is easier to trust than a rule per environment.
