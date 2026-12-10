---
name: stories
description: The stories step of factory idea - split the epic into small, one-layer stories with acceptance criteria, each naming the requirements it serves, its layer and its dependencies, in the order the owner chooses. Use only from /factory:idea.
---

# Stories: split the work

The epic becomes stories the factory can build one pull request at a time.

## Steps

1. **Split.** Make each story one layer where you can (`ui`, `api`, `data`, `infra` or `docs`), small enough for one
   pull request of about 400 changed lines or fewer. Every requirement the epic added (`FR-<n> … (<CODE>)` in the PRD)
   is served by at least one story; every story serves at least one requirement.
2. **Each story** has a code `<CODE>-<NN>` (from `01`, in order), a title, one or two lines on its value, acceptance
   criteria as `Given …, when …, then …` (each one a requirement could be checked against), its layer, the
   requirement ids it serves, and the stories it depends on.
3. **Screens.** Add the story's code to the `Stories:` line of each EXPERIENCE screen it builds. Every `ui` story is
   named by at least one screen.
4. **Order.** Ask the owner the order and what goes in the first release; that is theirs. Stories that only make sense
   together form a feature: note it in the outcome.
5. **Write the table** under the epic's `## Stories`: code, issue (blank until hand-off), title, layer, serves, depends
   on. Keep each story's value line and criteria in `docs/epics/<slug>/stories.md`, one `## <CODE>-<NN>: <title>`
   section each, so the hand-off can copy them into the issues.
6. Run the review lenses on the stories, then `factory ready <slug>`, and fix what either names.

The step's artifact link points at `stories.md`, and its outcome is `<n> stories, in order`.
