---
name: idea
description: Turn an idea into an epic the factory can build. Question the idea until it holds up, write a short brief, settle the screens and data decisions with the owner, split the work into stories with acceptance criteria, and create the epic and its stories as GitHub issues. Use when the user types /factory:idea, or asks to plan a feature, shape an idea, or turn an idea into issues for the factory.
---

# Turn an idea into an epic

An idea is what the owner brings. Once it holds up, it becomes an **epic**: a parent issue whose sub-issues are its stories, shipped together.

This skill runs in the owner's own session, so you ask them directly. The factory builds the stories afterwards. You stop at the issues: never write code, never start the factory.

## Your rules

- **Only decisions reach the owner.** A decision is something that changes the product:
  - who it is for, and the scope
  - behaviour, copy and layout
  - data, contracts, cost and privacy
  - the order of the stories

  Everything routine you settle yourself, and say what you chose in one line.
- **Look before you ask.** Before any question, check whether it is already settled. Look in the README, CLAUDE.md or AGENTS.md, `docs/`, earlier briefs in `docs/epics/` (and `docs/ideas/`, from before epics had their name), specs in `docs/specs/`, open issues (`gh issue list`) and the code. Say what you found ("The README already says sign-in is by email link…") and ask only what is left.
- **How to ask.** One question at a time. Put the option you recommend first and mark it "(Recommended)", with one line per option on its consequence. Before a batch of three or more questions, offer "take all recommended" as the first choice.
- **Write it down.** Record every answer in the brief before the next question, so the work can stop and resume at any point.
- **Hand research to subagents.** Give reading across the code and docs, and web research, to a subagent with a narrow brief. Keep its conclusion, not its file dumps.

## The brief

Keep everything in one file, `docs/epics/<slug>.md`. Create it at the start and update it after every answer and every step:

```markdown
# <title> (<slug>)
Idea: <the owner's own words>
Code: <the epic's acronym>
Status: <the step you are on; never a PR's or a merge's state, which goes stale>

## Brief
## Screens
## Architecture
## Data and contracts
## Stories
## Decisions (numbered, newest last: question → answer)
## Open questions
```

The factory board shows this file as the epic's own page, a tab per section, so keep these headings. A ` ```mermaid ` block is drawn as a diagram there, and a `[name](link)` under `## Screens` shows as a mockup button.

Pick the epic's `Code` when you create the brief: 3–4 letters from the title, 5 at most (`BOOK`, `PAY`), upper case, not already used by another epic (check `docs/epics/*.md` and open issues labelled `epic`). This is routine: choose it yourself and say what you chose in one line.

Work on a branch `epic/<slug>` from the base branch. If the working tree has uncommitted changes, stop and say so. Commit after each step with `docs(epic-<slug>): <step>`.

To resume, the owner calls `/factory:idea <slug>`. Read the brief, then carry on from its status.

## Steps

At each step, say in one line what it is for. When a step doesn't apply, say why in one line and move on.

1. **What exists.** Have a subagent list what the repo already has for this idea: code, docs, issues and earlier briefs. Tell the owner in three lines.

2. **Question the idea.** Probe its weak points with four voices, one at a time:
   - the person who would use it: would I notice it, and would I miss it?
   - a sceptic: what is the cheapest version that proves it's worth it?
   - an engineer: what breaks, what is hard, and what does it cost to run?
   - someone who supports users: what will people get wrong?

   End with the owner's choice: go, go with a smaller version, or drop it. A drop ends the skill. Write the reason in the brief.

3. **Brief.** Under `## Brief`, in about a page:
   - the problem and who has it
   - what success looks like, as something you can measure
   - what is in and what is out of scope
   - the risks

4. **Screens.** Skip this if users won't see the change.
   - List every screen it touches. For each one, its states: empty, loading, failed, at a limit, signed out, phone and desktop.
   - If you can show mockups (for example as an artifact page), make two or three options so the owner can compare them. Otherwise describe the options in words.
   - Write the chosen design under `## Screens`. Link every mockup there as `[Option A: one list](<url>)`: an artifact's link, or a file you saved under `docs/epics/<slug>/`, by its path from the repo root.

5. **Architecture.** Skip this if the change stays inside one part of the code. Otherwise, under `## Architecture`, a few lines on the parts it touches and how they talk, with one ` ```mermaid ` diagram: a `flowchart` of the parts, or a `sequenceDiagram` of one request. Keep it to the parts this idea adds or changes, about ten boxes at most.

6. **Data and contracts.** Only when the idea adds or changes data, an API or contract, sign-in, limits or quotas, money, infrastructure, or a new pattern in the code. These decisions are always the owner's: never take a recommended option silently here. Write them under `## Data and contracts`.

7. **Stories.** Split the work into stories and write them under `## Stories`.
   - Make each story one layer where you can (data, API, UI). Keep each one small enough for one pull request of about 400 changed lines or fewer.
   - Each story has a title, one or two lines on its value, acceptance criteria as `Given …, when …, then …`, and `Depends on:` the stories it needs first.
   - Ask the owner the order, and what goes in the first release.

8. **Hand-off.**
   1. Push the branch and open a PR titled `docs(epic-<slug>): plan`. The factory reads from the base branch, so wait for the owner to merge it, unless they say to go straight to the issues.
   2. Create the epic: a parent issue labelled `epic` in the same command (`gh issue create --label epic`; never add the label afterwards, or the board may build the parent as a story), titled `<Code>: <title>`. Its body holds the summary and a link to the brief that names its path, `docs/epics/<slug>.md` (the board finds the brief by that path).
   3. Create one issue per story, in order, titled `<Code>-<NN>: <title>` (`NN` the story's position in the epic, from `01`; the board reads this prefix as the card's chip). Each body holds the story's value line, its acceptance criteria, `Depends on: #<n>` lines for its dependencies, and a link to the brief.
   4. Add each story as a sub-issue of the parent: `gh api repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<id>`. Get the id from `gh api repos/<owner>/<repo>/issues/<n> --jq .id`.
   5. If `factory.json` sets an `inboxLabel`, add it to each story.

   End with a summary: the epic, the stories in order with their numbers, the decisions taken, and "start the board with `factory` and turn on Auto, or press Run on the first story".
