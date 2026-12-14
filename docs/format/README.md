# Spec format v1

This is the contract for every file the factory's skills write and its agents read. Each artifact has one page: where
it lives, who writes and reads it, its frontmatter, its sections and a full example. Schemas (FMT-02) and
`factory validate` (FMT-03) check files against these pages, so a change here is a change to the format.

The JSON Schemas are in [`schemas/`](../../schemas): one per kind for the frontmatter (and for `evidence.json`), shared
definitions in `common.schema.json`, and `spec-log.schema.json` for a spec's Review log and Run result. A test checks
that every example below passes its schema.

| Artifact | Kind | Path | Written by | Page |
| --- | --- | --- | --- | --- |
| Epic | `epic` | `docs/epics/<slug>.md` | `factory idea`, every step | [epic.md](epic.md) |
| Forge | `forge` | `docs/epics/<slug>/forge.md` | idea's forge step | [forge.md](forge.md) |
| PRD | `prd` | `prd` in factory.json, default `docs/product/PRD.md` | idea's PRD step, in place | [prd.md](prd.md) |
| DESIGN | `design` | `design` in factory.json, default `docs/product/DESIGN.md` | idea's UX step, in place | [design.md](design.md) |
| EXPERIENCE | `experience` | `experience` in factory.json, default `docs/product/EXPERIENCE.md` | idea's UX step, in place | [experience.md](experience.md) |
| Architecture | `architecture` | `architecture` in factory.json, default `docs/product/architecture.md` | idea's architecture step, in place | [architecture.md](architecture.md) |
| Spec | `spec` | `docs/specs/issue-<n>-<slug>.md` | the Planner; the review and fix rounds add their logs | [spec.md](spec.md) |
| Evidence | `evidence` | `.factory/evidence/<n>/evidence.json` | the Verifier, through the factory | [evidence.md](evidence.md) |
| PR description | none (not a file) | the PR body on GitHub | the Builder's `prBody` answer, rendered by the factory | [pr-body.md](pr-body.md) |
| Retro | `retro` | `docs/epics/<slug>/retro.md` | idea's retro step | [retro.md](retro.md) |
| Deferred-work item | `deferred` | `docs/deferred/DW-<n>.md` | the factory, after a review round; at hand-off when taken in | [deferred.md](deferred.md) |

The epic, forge and retro belong to one epic. The PRD, DESIGN, EXPERIENCE and architecture belong to the product:
each epic updates them in place, so they always describe the product as it is planned now. Specs and evidence belong
to one story.

## Rules every artifact follows

**Frontmatter.** Every Markdown artifact starts with YAML frontmatter between `---` lines. Its first key is `format`,
`factory/<kind>@<major>`, such as `format: factory/spec@1`. A file without it is from before v1: `factory migrate`
(FMT-06) rewrites it. Evidence is JSON, so its `format` is a top-level key.

**Quoting.** Quote a value YAML would read as something else: an issue (`issue: '#21'`, since a bare `#` starts a
comment) and a commit SHA (`baseline: '4f2c9e1'`, since `1234567` or `4e12` read as numbers). Dates stay bare.

**Versions.** The number after `@` is the major version. A change that an older reader would misread (a renamed or
removed field, a new required field, a changed meaning) raises it, and `factory migrate` carries files up. Adding an
optional field or section does not.

**Fields that recur.** Where an artifact has them, they mean the same everywhere:

| Field | Values | Meaning |
| --- | --- | --- |
| `format` | `factory/<kind>@1` | the kind and major version |
| `code` | `PAY`, `PAY-03` | the epic's code (2 to 5 capitals), or a story's code (`<epic>-<NN>`) |
| `status` | per artifact | where the artifact is in its life; each page lists its values |
| `impact` | `high`, `medium`, `low` | `high` if it touches a high-impact area in factory.json, `medium` for any other change users can see, `low` otherwise |
| `updated` | `YYYY-MM-DD` | the last day a skill changed the file |
| `epics` | list of codes | in a product document: the epics that shaped it, oldest first |

Product documents (PRD, DESIGN, EXPERIENCE, architecture) have no single `code` or `impact`: several epics write to
them. They carry `epics` instead.

**Ids.** Numbered things keep their number for life and are never reused, so a link to `FR-12` or `AD-4` stays true:

| Prefix | What | Lives in |
| --- | --- | --- |
| `FR-<n>`, `NFR-<n>` | functional and non-functional requirements | PRD |
| `UX-<n>` | a UX rule or decision | DESIGN or EXPERIENCE |
| `AD-<n>` | an architecture decision | architecture |
| `D<n>` | an owner's decision on one epic | epic |
| `AC<n>` | an acceptance criterion | spec |
| `H1`, `W1`, `F1`, `E1`, `I1`, `A1`, `P1` | a QA case, by category | spec, evidence |
| `DW-<n>` | a deferred-work item | deferred-work log |
| `R<n>` | a retro finding; `A<n>` an action item | retro |

**Headings.** Section headings are part of the format: the board and the validator find sections by their exact
`## ` heading, so keep them as written. A required section with nothing to say holds one line saying why. Extra
sections are allowed after the required ones.

**Links.** A link from one artifact to another is a relative Markdown link, so it works on GitHub and in the board.
A path written as text, in frontmatter or a code map, is from the repo root. Issues and PRs are `#<n>`.

**Mermaid.** A diagram is a fenced `mermaid` block. The board draws it, and GitHub does too.
