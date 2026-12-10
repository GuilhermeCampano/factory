---
name: handoff
description: The hand-off step of factory idea - once factory ready passes, open the plan's PR and create the epic and its stories as GitHub issues the factory builds. Use only from /factory:idea.
---

# Hand-off: the issues

Run `factory ready <slug>` first. Hand off only when it exits 0.

1. Push the branch and open a PR titled `docs(epic-<slug>): plan`. The factory reads from the base branch, so wait for
   the owner to merge it, unless they say to go straight to the issues.
2. Create the epic: a parent issue labelled `epic` in the same command (`gh issue create --label epic`; never add the
   label afterwards, or the board may build the parent as a story), titled `<Code>: <title>`. Its body holds the
   summary and a link naming the epic's path, `docs/epics/<slug>.md` (the board finds the epic by that path).
3. Create one issue per story, in order, titled `<Code>-<NN>: <title>` (the board reads this prefix as the card's
   chip), labelled `type:feature` in the same command (`type:docs` for a `docs` story, `type:chore` for `infra`; triage
   keeps a type already set). Each body holds the story's value line, its acceptance criteria, `Serves: FR-<n>, …`, `Depends on: #<n>`
   lines for its dependencies, and a link to the epic.
4. Add each story as a sub-issue of the parent: `gh api repos/<owner>/<repo>/issues/<parent>/sub_issues -F
   sub_issue_id=<id>`, the id from `gh api repos/<owner>/<repo>/issues/<n> --jq .id`.
5. If `factory.json` sets an `inboxLabel`, add it to each story.
6. Create one issue per row of the epic's `## Features`, labelled `feature` in the same command (`gh issue create
   --label feature`; the factory never builds a feature as a card), titled with the feature's name. Its body holds
   `Part of epic #<parent>.`, a `Journey: <the journey sentence>` line and a `Stories: #<n>, #<m>` line with the story
   issues in the journey's order (the board reads both lines). Do not add it as a sub-issue: a story keeps the epic as
   its only parent.
7. Write the issue numbers into the epic's stories and features tables and `issue: '#<n>'` into its frontmatter, set `status:
   ready`, mark Hand-off done, validate and commit.
