---
name: status
description: A short, skimmable report of every card on the factory board, grouped by phase, that opens with whether anything needs the owner. Reads the live board (or GitHub when the board is not running), never memory. Use when the owner asks for a status report, where things stand, or what the board is doing.
---

# Status: where every card stands

One report the owner can read in ten seconds: does anything need me, and where is everything else. Read the state
fresh every time; never answer from memory or from an earlier report.

## 1. Read the live state

Read in this order and use the first that answers:

1. **The board.** The port is `port` in `factory.json` (default 4400), or `FACTORY_PORT` when it is set.
   - `curl -s http://localhost:<port>/api/board`: `cards` (each with `number`, `code`, `title`, `column`, `stage`,
     `waiting`, `error`, `paused`, `working`, `agent`, `pr`, `ci`, `ready`, `conflicting`, `doneAt`, `sliceIssues`),
     `deployStops` (failed deploys and watch findings the owner has not set aside), `auto`, `spentToday`, `budget`,
     `inFlight`, `maxInFlight` and `loadError`.
   - `curl -s http://localhost:<port>/api/deploy`: each target's environments, with `pending` (merged work not yet
     shipped there) and `running`.
   - `curl -s "http://localhost:<port>/api/card?n=<n>"` only for a card whose line needs more than the board gives.
2. **GitHub, when the board is not running.** `gh issue list --label factory --state open --json number,title,labels`,
   `gh pr list --json number,title,headRefName,isDraft,reviewDecision,statusCheckRollup,mergeable`, and the merged PRs
   of today (`gh pr list --state merged --search "merged:>=<today>"`). `.factory/state.json`, when it exists on this
   machine, gives each card's stage and what it waits on. Say in the first line that this is the last known state, not
   a live read, and from when.

If `loadError` is set, the board could not read GitHub: say so in the first line, with the error.

## 2. Put each card in one phase

By `column`: **Plan**, **Build**, **Review**, **Verify**, **Merge**, **Done today** (`column` Done and `doneAt` today
in the owner's time zone; older Done cards are left out) and **Inbox**. A card the Planner split (`stage` split) is
done as **split into** its slices (`sliceIssues`), not merged.

## 3. Decide what needs the owner

A card needs the owner only when the work cannot go on without them:

- a decision or an approval: `waiting` is set (its `title` says which: approve the plan, questions, a design question);
- a stop the crew cannot clear: `error`, `paused`, or a budget stop;
- a merge: `column` Merge with `ready` true (the factory never merges);
- a manual step: a deploy whose next environment has `pending` work, a failed deploy or watch finding in
  `deployStops`, an infra apply (`terraform apply`, `scripts/tf.sh apply`) a story names as its next step. A deploy or
  an apply that is the next step is always under **Needs you**, whatever the card's column says.

Paperwork the crew is fixing is not the owner's: a red check or a conflict while a fix round runs (`working` true), a
validate problem the Builder is fixing, a card queued for a free agent.

## 4. Write the report

```
<One line: "Nothing needs you." or "<n> things need you.", plus "Live at 14:05." or "Last known state, from 13:40 (board not running).">

Needs you
- AIS-03 Lookup quota: approve the plan · PR #512
- Web deploy: 2 merged PRs wait for production

Plan
- AIS-07 Model picker

Build
- AIS-05 Break down tab · PR #514 (stopped: npm test exits 1)

Review
- AIS-04 Usage meter · PR #513

Merge
- AIS-02 Daily cap · PR #511 (CI red, fix round 2)

Done today
- AIS-01 Break down route · PR #509

Inbox, next 3
- AIS-08 Saved breakdowns
- AIS-09 Breakdown history
- AIS-10 Export a breakdown
- and 4 more
```

Rules:

- The first line says whether anything needs the owner, and whether this is a live read.
- One line per card: its code and its title together, always, then the PR as a link in the words (`[PR #512](url)`),
  then a short note in brackets only when it is stuck or waiting.
- **Needs you** says what is needed in a few words: approve the plan, answer 2 questions, merge, deploy to
  production, run `tf apply`.
- Leave out a phase with no cards. Inbox shows its first three in board order and counts the rest.
- Times in the owner's local time zone.
- No narration before or after the report: the report is the answer.
