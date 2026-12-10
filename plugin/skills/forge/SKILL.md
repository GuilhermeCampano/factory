---
name: forge
description: The forge step of factory idea - question an idea with four voices until it holds up, find the smallest version that proves it, and end in the owner's go, smaller or drop, written to docs/epics/<slug>/forge.md. Use only from /factory:idea.
---

# Forge: question the idea

The idea is tested before anything is planned, at the depth of `bmad-forge-idea`: the weak points are found now,
when changing course costs a sentence. Read the format first: `factory format forge`.

## Steps

1. **What exists.** A subagent lists what the repo already has for this idea: code, docs, issues and earlier epics,
   with paths. Write it under `## What exists` and tell the owner in three lines.
2. **The idea.** Restate it in two or three lines, and who has the problem, under `## The idea`. Ask the owner only if
   you cannot tell who has the problem.
3. **Voices.** Probe with four voices, one at a time, each a `### ` subsection under `## Voices`:
   - **the user:** would I notice it, and would I miss it if it went away?
   - **the sceptic:** what is the cheapest version that proves it's worth it? What would make this a waste?
   - **the engineer:** what breaks, what is hard, what does it cost to run, what does it make harder later?
   - **the supporter:** what will people get wrong, and what will they write in asking for help?

   Each voice asks its sharpest two or three questions. Answer what the repo and the docs answer yourself, and say
   so; bring the owner only what only they know. Write what each voice changed.
4. **Weak points.** Number them under `## Weak points`, each with what settles it: a scope cut, a risk accepted, or a
   question the PRD step must answer.
5. **Smaller version.** The cheapest version that proves the idea, under `## Smaller version`.
6. **Verdict.** Run the review lenses (see the idea skill) on the brief, then ask the owner: go, go with the smaller
   version, or drop. Write their choice and reason under `## Verdict`, set `status: decided` and `verdict`.

A `drop` ends the epic. A `smaller` verdict sets the scope the PRD step writes requirements for.
