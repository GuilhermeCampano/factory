# Software factory

A local kanban board for one GitHub repo, where Claude agents take an issue through **plan → build → review → verify** with [OpenSpec](https://openspec.dev), stop only for your decisions, and hand you a PR to merge. On the board you can see what each agent is doing, answer it, talk to it, or stop it.

```
browser board ── server.mjs (conductor) ── Claude Agent SDK ── planner · builder · reviewer · verifier
                      │                                          (each in the card's own git worktree)
                      └── gh: issues, comments, labels, PRs, project Status column
```

GitHub is the source of truth: issues are the cards, the GitHub Project's **Status** field is the column, and every stop is also an issue comment, so you can answer from your phone too.

## Set up a project

1. In the target repo: `openspec init --tools claude` and commit it (the agents use its `openspec-propose` and `openspec-apply-change` skills).
2. Copy `factory.example.json` to the target repo root as `factory.json` and fill in `repo`, `project` (the GitHub Project's owner and number) and `verify`. Add `.factory/` to its `.gitignore`.
3. The Project needs a single-select **Status** field with `Backlog`, `Ready`, `In progress`, `In review` and `Done`. A **Priority** field (`P0`–`P2`) is optional and sets the order of auto picks.
4. `gh auth login`, and Claude Code signed in (the Agent SDK uses it).
5. Here: `npm install`, then `npm start -- ~/Projects/<target>` and open http://localhost:4400.

## Using the board

- **Run** a card to start it, or turn **Auto** on: the factory takes the top card (Ready, then Backlog, by Priority), one at a time, up to `maxNewPerSession`.
- A live card shows its agent and its latest step. Open it to read the full transcript.
- **Needs you** cards wait for an answer: pick options or type your own, then send. A reply in an issue comment works too: the loop checks every minute.
- **Message the agent:** while an agent works, your message goes to it; afterwards, it starts a new turn with the last agent and doesn't move the card.
- **Stop** interrupts the agent. **Continue** resumes the card from its stage.

## The pipeline

| Stage | Agent | Does | Moves the card to |
|---|---|---|---|
| plan | planner (Opus, high) | `openspec-propose` into `openspec/changes/issue-<n>-<slug>/`, plus a QA matrix in `tasks.md`; rates the impact | Ready |
| build | builder (Opus, medium) | `openspec-apply-change`, tests, draft PR | In progress → In review |
| review | reviewer (Sonnet, high) | the diff against the change's specs; blockers go back to the builder | |
| verify | verifier (Sonnet, medium) | proves every scenario and QA row; failures go back to the builder | |
| handoff | the server | `openspec archive`, evidence into the PR body, PR ready, "ready for you" comment | |
| merge | you | merge; GitHub's project workflow moves it to Done | Done |

**Stops** (a `Factory · needs you` comment and the `factory:needs-human` label): plan questions, approval of a high-impact plan, a builder question, review questions, and anything still failing after `maxFixRounds` fix rounds. The factory never merges or deploys.

Agent prompts live in `agents/*.md`; the frontmatter sets the model, effort and disallowed tools. Runtime state, logs and worktrees go in the target's `.factory/`.

## Not ported from Saolora's factory (yet)

Triage (set Priority on the board yourself), the feature journey-evidence run, the post-deploy watch, and evidence pages as published artifacts. The verifier's evidence goes in the PR description instead.

## Check

`npm test` starts the server against a fake `gh` and checks the board API and the local-only guards (Host, Origin and JSON content type, since a message here runs an agent).
