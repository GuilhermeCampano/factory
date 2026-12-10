# Security

The factory runs coding agents on your machine with your GitHub access, so a hole in it is a hole in whatever that access reaches. Please report one privately.

## Reporting

Open a [private security advisory](https://github.com/GuilhermeCampano/factory/security/advisories/new) on this repo. Please don't use a public issue. Say what you found, how to reproduce it, and what it lets someone do. You'll get an answer within a week.

## What counts

- **The board.** It serves on localhost only and refuses requests with another Host or Origin, or without a JSON content type, because a message there can start an agent. A way past those guards counts.
- **An agent doing more than its role allows.** Read-only agents must not write code, git history, PRs or issues. No agent may push outside its card's branch or see variables outside `agentEnv`. A way around `src/limits.ts` counts.
- **Someone else's words steering the crew.** Only the owners in `factory.json` can answer a stop or put an issue in the Inbox. Text from another user that is acted on counts.
- **Secrets leaking.** A token, key or ntfy topic reaching a log, a comment, an evidence page or a push counts.
- **The watcher reading user content.** Its sources may read counts, rates and dollars only.

Out of scope: what an agent writes inside its own worktree and branch (that is its job, and the owner reviews the PR), and attacks that already need a shell on the owner's machine.

## Supported versions

Only the latest release gets fixes.

## What the repo does about it

CI scans the whole git history for secrets with [gitleaks](https://github.com/gitleaks/gitleaks) on every pull request and on `main`. Credentials stay in the environment, never in `factory.json`: see [docs/guide.md](docs/guide.md).
