---
name: retro
description: The retro step of factory idea - once every story of an epic is merged, read what it left behind (its specs with their review logs, the evidence, the deferred-work log, the time and cost) and write docs/epics/<slug>/retro.md with sourced findings, action items and the owner's acceptance; approved action items become Inbox issues. Use from /factory:idea <slug> --step retro, or when asked for an epic's retrospective.
---

# Retro: what the epic taught

As `bmad-retrospective` does in Saolora, from the evidence, never from memory. Run it once every story of the epic is
merged (the epic's page offers it then). Read the format first: `factory format retro`.

## Steps

1. **Gather.** Run `factory retro <slug>`: it lists the epic, each story's spec with its review log, each evidence file
   and the deferred-work items the stories found or resolved, with the numbers (rounds, findings by bucket, cases,
   cost and time). Start the retro's `## Sources` and `## Numbers` from it; every number keeps its source. Read the
   specs, review logs and evidence it names, and the merged PRs (`gh pr view <n> --comments`), in a subagent if they
   are long.
2. **Findings.** Number them `R<n>`: what happened, why it matters, and its sources as links (a PR, a spec's review
   round, an evidence case, a `DW-<n>` item). Look for what repeated (the same blocker in several stories), what the
   owner had to catch, what the plan missed, cases that failed, estimates that were far off, and what went well enough
   to keep. A finding without a source is left out.
3. **Action items.** Number them `A<n>`: the change, the file it changes (a skill under `plugin/skills/`, a format
   under `docs/format/`, the code, or the product docs), and the finding it answers. Keep only changes that would have
   prevented or caught a finding; no generic advice.
4. **Review lenses**, then show the owner the draft (`status: draft`).
5. **The owner decides.** Ask once, for all the action items: which to keep (recommend), and the acceptance of the
   epic (`accepted`, `accepted-with-follow-ups`, `not-accepted`) with its reason. Record it under `## Acceptance` and
   as `D<n>` in the epic.
6. **Issues.** Make each kept action item an issue (`gh issue create --label type:chore`, with `inboxLabel` from
   factory.json if it sets one), titled with the change, whose body names the file to change, the finding and a link to the retro. Write its
   number at the end of the item's line (`… Answers R1. #41`). Set the retro's `status: approved` and the epic's
   `status: done` (the factory closed the epic issue once every story merged), run `factory validate` on both, and
   commit with `docs(epic-<slug>): retro`.

The step's row in the epic's steps table is `Retro`, its artifact the retro, its outcome the acceptance and
`<n> action items`.
