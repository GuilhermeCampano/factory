# Evidence (`factory/evidence@1`)

What the Verifier proved, case by case, with the proof a sceptical reader can check. The board renders it as the card's
evidence page, and the hand-off links it from the PR.

- **Path:** `.factory/evidence/<n>/evidence.json`, with its screenshots beside it in the same folder.
- **Written by:** the factory, from the Verifier's answer (`factory:verify`), once per verify round. A later round
  replaces it; `round` says which.
- **Screenshots no case names** (an earlier round's, say) stay in the folder; the board's page and the static copy show them under "Other screenshots". They are not part of the record.
- **The report is the one place for the cases.** The PR's Evidence section holds only the score, the cases left for the owner and the report's link; it never lists the cases.
- **Read by:** the board's evidence page, the owner, the hand-off, the retro step, publishers (EVD-01).
- **The report** (EVD-06) is rendered from this record when the page is written (`src/report.ts`): the score counted
  from the cases, the diagrams, then one open card per case, grouped by `group`. Its code is coloured then, so the page
  carries no script library, and it follows the light or dark theme.

## Fields

Evidence is JSON. Top level:

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `format` | yes | `"factory/evidence@1"` | |
| `kind` | no | `"story"`, `"journey"` | `story` (the default): one PR's run; `journey`: a feature's run across its merged stories |
| `number` | yes | integer | the issue |
| `title` | yes | string | the issue's title, without its code |
| `code` | no | string | the story's code |
| `pr` | yes | integer or null | |
| `spec` | yes, except a journey | string | the spec's path |
| `journey` | a journey | string | the feature's `Journey:` line |
| `stories` | a journey | array of integers | the feature's stories, in the journey's order |
| `at` | yes | ISO 8601 date-time | when the run ended |
| `round` | yes | integer | the fix round it ran after (0 for the first build) |
| `status` | yes | `"pass"`, `"fail"` | `pass` only if no case failed |
| `summary` | yes | string | one or two sentences, no counts (the board counts the cases) |
| `score` | yes | `{ pass, partial, forYou, fail, total }` | counted from `cases` when the record is written, never typed. A record from before EVD-06 has the older string `"<passed> / <counted> passed"`; readers count the cases again either way |
| `cases` | yes | array of cases | below; at least one |
| `ran` | yes | array of strings | what the run used, a few words each (`npm test`, `390×844 and 1440×900`) |
| `found` | yes | array of strings | what the run turned up beyond the cases; empty if nothing |
| `excerpts` | yes | array of excerpts | the places that decide the outcomes: `{ file, why, snippet, cases }`, three to five. `file` is `path:line` or `path:first-last` (the report numbers the lines from there); `cases` names the cases it decides, and the report shows it once, with the first of them |
| `diagrams` | no | array of diagrams | below: how the change works, in the shape that fits its architecture. The default for a change across components, routes, services or stores |
| `noDiagram` | no | string, 1 to 200 characters | why there is no diagram, in one line. Given when `diagrams` is absent; the report shows it as "No diagram: …" under How it works. A change across several top-level areas (`apps/web` and `apps/api`, `infra`) with neither gets the `found` line "No diagram for a change across several areas" (a warning, never a failure) |
| `openFindings` | no | array of `{ text, where, cases }` | review findings still open. A case they name cannot pass: the record makes it `partial`, with the finding as its gap |
| `baselines` | no | `{ base, head, total, pairs, leftOut }` | Before / after, written by the factory from git, never by the Verifier, when factory.json `evidence.baselines` is set and the PR changes a matching screenshot baseline. `base` is the merge-base with the base branch, `head` the PR head; `total` counts every matching baseline the PR changes, `leftOut` those not shown (past `max`, default 40, or 24 MB of images). Each pair is `{ file, change, before, after, note }`: `change` is `changed`, `new` (no `before`) or `removed` (no `after`); `before` and `after` name the images copied into the folder as `baseline-<nn>-before.png` and `baseline-<nn>-after.png`; `note` says why a side over 3 MB is not shown. Phone and mobile screens come first, then the rest, by file name |

A case:

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `id` | yes | string | `AC<n>` or a QA id from the spec (`H1`, `F2`) |
| `kind` | yes | `"happy"`, `"bad"`, `"edge"` | the normal path, a refusal the system must make, or timing, limits and screen sizes |
| `text` | yes | string | the case in a few words |
| `check` | yes | the spec's check | `unit`, `component`, `api`, `e2e`, `screenshot`, `a11y`, `ci`, `owner` (`manual` is the older word for `owner`) |
| `result` | yes | `"pass"`, `"partial"`, `"for-you"`, `"ci"`, `"fail"` | `partial`: it holds, but its proof has a gap; `for-you`: the owner checks it (`manual` is the older word, read as `for-you`); `ci`: the PR's CI checks prove it, outside the score like `for-you`. Only `pass` counts as passed |
| `proof` | yes | string | the test and its output, the command, or what the screenshot shows |
| `design` | no | object | a screenshot case next to its mockup: `ref` the frame, `differences` each `{ text, verdict: intended or defect, spec? }`; a defect fails the run |
| `gap` | with `partial` | string | the test or proof that is missing, by name: what would make it pass |
| `group` | no | string | what the person does, in a few words (`Saves an edit`); the report groups the cases by it, in the order groups first appear |
| `learn` | no | string | one line a reader learns from the case about how the app works |
| `tests` | no | array of `{ file, line, name }` | the tests that decide it, by file and line |
| `shots` | with `check: screenshot` | array of file names | screenshots in the same folder; a passing `screenshot` case without one is sent back to the Verifier once |
| `wire` | with `check: api` | string | the requests and answers that prove it; a passing `api` case without it is sent back to the Verifier once |
| `wireFrom` | no | string | set when `wire` was not captured in this run: where its shape comes from (`apps/api/openapi.json UpdateStudyItemRequest`). The report labels it "not captured by this run" |
| `data` | no | string, or `{ before, after, source }` | what the store held before and after, only what changed |
| `code` | no | `{ file, snippet }` | the code that decides the outcome when it is not obvious: `file` is `path:line`, `snippet` 3 to 15 lines as they stand. A case that touches the wire shows `wire`; one that does not (a UI state) shows `code` and, when it helps, `dom` |
| `dom` | no | string | the accessibility or DOM snapshot of the state a case proves, for a case with no wire |

A screenshot the run took that no case names is asked about once; if it still belongs to no case, the run fails.
Pictures from an earlier round stay in the folder and show apart, under "Other screenshots". The `baseline-*` images are
the factory's own: they are never a case's screenshot, never an orphan, and are replaced on every run.

## Diagrams

Each diagram has `kind`, `title`, the `cases` it explains and an optional `caption`. Pick the kind that fits the
architecture of the change (backend, auth and data flows usually want `sequence` or `layers`). A diagram is the
default for a change that touches more than one component, route, service, store or process boundary; only a copy
change, a style fix, a pure rename or a refactor with no behaviour change may skip it, and then `noDiagram` says why. Every box can carry `ref` (`path:line`) and a
`tone` (`main`, `ok`, `bad`, `muted`, `gap`); ids join arrows to boxes, and a diagram whose ids do not join is left
out with a `found` line. The renderers draw SVG with classes only, so the page's light and dark colours apply.

| `kind` | Fields | Draws |
| --- | --- | --- |
| `flow` | `nodes` `[{ id, label, text, ref, tone }]`, `edges` `[{ from, to, label, tone }]` | boxes left to right by distance from a start, branches stacked, a loop back under the boxes; a step number per box |
| `sequence` | `lanes` `[{ id, label, text }]`, `messages` `[{ from, to, label, ref, tone }]`, `spans` `[{ from, to, label }]` | lanes with dashed lifelines and numbered messages; a span marks messages, such as those not captured |
| `layers` | `layers` `[{ label, nodes }]`, `edges` | stacked containers (C4-like) with their boxes, arrows between boxes |
| `state` | `states`, `transitions` `[{ from, to, label, ref }]`, `initial` | states in a row, numbered transitions: forward above, back below, a loop over its state |
| `tree` | `root` `{ label, ref, children: [...] }` | a hierarchy top down (at most 200 nodes, 12 levels) |
| `svg` | `svg` | an SVG you wrote, kept only as far as an allow-list lets it: shapes, text, markers and gradients; no script, no event handler, no `style`, no `foreignObject`, `image`, `use` or link, no reference outside the SVG. Colour it with `currentColor` or the page's CSS variables (`var(--ink)`) |
| `text` | `text` | ASCII in a `<pre>`, the last resort |

```json
{ "kind": "flow", "title": "Saving an edit", "cases": ["H3"],
  "nodes": [{ "id": "save", "label": "Save", "ref": "src/Editor.tsx:56" },
            { "id": "store", "label": "Store decides", "ref": "src/store.ts:276", "tone": "main" },
            { "id": "long", "label": "Too long", "tone": "bad" }],
  "edges": [{ "from": "save", "to": "store" }, { "from": "store", "to": "long", "label": "> 300" }] }
{ "kind": "sequence", "title": "One signed-in save",
  "lanes": [{ "id": "ui", "label": "Editor" }, { "id": "api", "label": "API" }],
  "messages": [{ "from": "ui", "to": "api", "label": "PATCH /items/1", "ref": "src/client.ts:228" },
               { "from": "api", "to": "ui", "label": "200 SavedRecord", "tone": "muted" }],
  "spans": [{ "from": 1, "to": 2, "label": "shape from the contract, not captured" }] }
{ "kind": "layers", "title": "Where it runs",
  "layers": [{ "label": "Browser", "nodes": [{ "id": "web", "label": "Web app" }] },
             { "label": "AWS", "nodes": [{ "id": "api", "label": "API" }] }],
  "edges": [{ "from": "web", "to": "api", "label": "HTTPS" }] }
{ "kind": "state", "title": "A word", "initial": "new",
  "states": [{ "id": "new", "label": "New" }, { "id": "done", "label": "Mastered" }],
  "transitions": [{ "from": "new", "to": "done", "label": "fifth Good" }] }
{ "kind": "tree", "title": "Routes", "root": { "label": "/v1", "children": [{ "label": "/me" }] } }
{ "kind": "svg", "title": "By hand", "svg": "<svg viewBox=\"0 0 90 30\"><rect width=\"90\" height=\"30\" fill=\"var(--card)\" stroke=\"currentColor\"/></svg>" }
{ "kind": "text", "title": "In words", "text": "UI -> store -> API" }
```

A **journey run** (`kind: "journey"`, EVD-04) is written to the feature issue's folder once every story of a feature is
merged. It runs on the base branch, so `pr` is null, and `round` counts the earlier runs of the same journey. Its cases
are the journey's steps plus every case a story's own run left `manual` or unproved.

Every case of the spec's QA matrix and every acceptance criterion appears once. A `found` line that names a problem
this change did not cause starts with `pre-existing:`, and the run adds it to the deferred-work log.

## Example

```json
{
  "format": "factory/evidence@1",
  "number": 21,
  "title": "Payout schedule",
  "code": "PAY-03",
  "pr": 31,
  "spec": "docs/specs/issue-21-payout-schedule.md",
  "at": "2026-12-08T10:42:00Z",
  "round": 1,
  "status": "pass",
  "summary": "Owners owed money are paid once a week, and a crash never pays twice.",
  "score": { "pass": 2, "partial": 0, "forYou": 0, "fail": 0, "total": 2 },
  "cases": [
    {
      "id": "H1",
      "kind": "happy",
      "text": "owner owed 40.00 EUR is paid",
      "check": "unit",
      "result": "pass",
      "proof": "payouts.test.ts › pays what is owed: 1 transfer of 4000 EUR cents",
      "group": "Gets paid",
      "learn": "The row is written before the transfer, so a crash leaves a record to resume from.",
      "tests": [{ "file": "src/jobs/payouts.test.ts", "line": 14, "name": "pays what is owed" }],
      "data": "payouts#91  (none) → sending → sent, amount 4000"
    },
    {
      "id": "I1",
      "kind": "edge",
      "text": "crash after send, run again",
      "check": "unit",
      "result": "pass",
      "proof": "payouts.test.ts › a rerun reuses the key: Stripe saw one transfer",
      "wire": "POST /v1/transfers  Idempotency-Key: owner-7-2026-W50  → 200 (replayed)"
    }
  ],
  "ran": ["npm test", "fake Stripe"],
  "found": ["pre-existing: checkout assumes EUR (src/checkout/charge.ts:88)"],
  "excerpts": [
    {
      "file": "src/jobs/payouts.ts:41-42",
      "why": "decides H1 and I1: the row is written before the transfer, with the week in the key",
      "snippet": "const key = `owner-${o.id}-${isoWeek(now)}`;\nawait db.insertPayout({ ...p, status: 'sending', key });",
      "cases": ["H1", "I1"]
    }
  ],
  "diagrams": [
    {
      "kind": "flow",
      "title": "A weekly payout",
      "cases": ["H1", "I1"],
      "nodes": [
        { "id": "due", "label": "Owner owed money", "ref": "src/jobs/payouts.ts:30" },
        { "id": "row", "label": "Row written: sending", "ref": "src/jobs/payouts.ts:42", "tone": "main" },
        { "id": "send", "label": "Transfer, keyed by week", "ref": "src/jobs/payouts.ts:47" }
      ],
      "edges": [
        { "from": "due", "to": "row" },
        { "from": "row", "to": "send", "label": "same key on a rerun" }
      ]
    }
  ]
}
```
