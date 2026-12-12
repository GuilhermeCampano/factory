# 0008. Rendered mockups and screenshots stay out of git

- **Status:** Proposed, 2026-12-12 (the owner asked that the UX step link the Claude artifact instead of committing mockup screens)
- **Tickets:** Saolora's docs folder grew with mockup PNGs written by the idea step

## Context

Git keeps every version of every file forever. A text file diffs and compresses; a PNG does neither, so each redraw of
a mockup adds its whole size to every future clone, even after the file is deleted. Measured on 2026-12-12:

| Repo | Full clone (pack) | Images in history | Images in the working tree |
| --- | --- | --- | --- |
| Saolora | 96.6 MiB | 81.9 MiB, 883 versions | 9.5 MiB |
| factory | 14.1 MiB | 12.2 MiB, 132 versions | 4.8 MiB |

In Saolora the mockup step wrote 14 PNGs into `docs/epics/glossary-desktop/mockups/`, and boards were copied into
`docs/design/` as PNGs "so the factory's agents can read them": agents run headless and cannot open a claude.ai
artifact. Most of the history, though, is screenshot baselines (`apps/web/e2e/*-snapshots/`, 76 MiB), which a visual
test needs in the repo.

Evidence screenshots were never committed (ADR 0005, 0007); mockups were the gap.

## Decision

1. **The factory's docs hold text only.** No image under `docs/epics/`, `docs/specs/`, `docs/deferred/` or the product
   docs' folder. `factory validate` refuses one (`media/in-docs`), so CI catches it, and `factory mockups` names one in
   the epic's folder.
2. **The owner's page is an artifact.** The mockup step publishes its page to a Claude artifact and the epic links it.
   Without one, the page is HTML with the frames drawn in HTML and CSS, never `<img>` of a screenshot.
3. **Agents' frames live outside git.** The step renders each frame into `.factory/design/<slug>/` (gitignored). The
   factory copies that folder into each new worktree and tells the Planner it is there, so specs can name a frame by
   path. With `media.store: "s3"` the frames also go to the evidence bucket (ADR 0007's `evidence.s3`, under
   `<prefix>/design/<slug>/`): `factory design push <slug>` uploads them, and every new worktree, on any machine,
   brings them down first with `aws s3 sync`. One bucket, one profile, one login for people: nothing new to run.
4. **The words carry the build.** DESIGN and EXPERIENCE keep each screen's layout, components, states and copy. A
   frame shows them; a builder that cannot see it still builds from the text.
5. **Other images are the project's call, within a limit.** `media.maxKb` (default 100) and `media.allow` (globs)
   in factory.json: with `media` set, `factory validate` refuses a committed image over the limit outside `allow`
   (`media/too-large`). Screenshot baselines and app icons go in `allow`.

## Consequences

- New epics add no images to git. A Saolora-sized epic's mockups (about 1 MiB) stay out of every clone.
- What is already in history stays there. Deleting the files shrinks the checkout, not a full clone; only a history
  rewrite (`git filter-repo`, then a force-push every clone must follow) would, and that is the owner's decision.
- Screenshot baselines, the largest share, still grow with each UI change. This decision does not change them;
  Git LFS or fewer baselines are the options, each with its own cost.
- Without `media.store`, frames exist only on the machine that drew them. A second machine gets them once the
  project turns the store on.

## Options considered

- **Git LFS for mockups.** Keeps the files beside the docs, but GitHub bills LFS storage and bandwidth, every CI
  checkout and agent worktree downloads them, and a clone without LFS gets pointer files the agent cannot read.
- **GitHub release assets.** No new infrastructure, but a release per epic is noise, and the evidence bucket already
  exists with a scoped profile and a login.
- **Keep committing PNGs, smaller.** Lower resolution or JPEG halves the growth but does not stop it, and blurs the
  detail a builder needs.
