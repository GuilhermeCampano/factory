---
format: factory/spec@1
issue: '#5'
title: Show the code sample
impact: low
impact_reason: Docs page only.
status: building
baseline: '1a2b3c4'
review_round: 0
updated: 2026-12-09
---
# Show the code sample (#5)

## Why
The guide shows `## Tasks` in a code sample, and the board must not read it as the spec's tasks.

## What changes
The sample is shown as written:

```markdown
## Tasks
- [ ] 1 this is inside the fence

## Why
not the spec's Why
```

## Tasks
- [ ] 1 `docs/guide.md` – add the sample – show the format

## QA matrix
- [ ] H1 the sample renders → as code (check: screenshot)
- [ ] E1 a case with no check
