# Evidence (`factory/evidence@1`)

What the Verifier proved, case by case, with the proof a sceptical reader can check. The board renders it as the card's
evidence page, and the hand-off links it from the PR.

- **Path:** `.factory/evidence/<n>/evidence.json`, with its screenshots beside it in the same folder.
- **Written by:** the factory, from the Verifier's answer (`factory:verify`), once per verify round. A later round
  replaces it; `round` says which.
- **Screenshots no case names** (an earlier round's, say) stay in the folder; the board's page and the static copy show them under "Other screenshots". They are not part of the record.
- **The report is the one place for the cases.** The PR's Evidence section holds only the score, the cases left for the owner and the report's link; it never lists the cases.
- **Read by:** the board's evidence page, the owner, the hand-off, the retro step, publishers (EVD-01).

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
| `score` | yes | string | `"<passed> / <pass+fail> passed"`; `manual` cases sit outside it |
| `cases` | yes | array of cases | below; at least one |
| `ran` | yes | array of strings | what the run used, a few words each (`npm test`, `390×844 and 1440×900`) |
| `found` | yes | array of strings | what the run turned up beyond the cases; empty if nothing |
| `excerpts` | yes | array of excerpts | the places that decide the outcomes: `{ file, why, snippet }`, three to five |

A case:

| Field | Required | Type | Meaning |
| --- | --- | --- | --- |
| `id` | yes | string | `AC<n>` or a QA id from the spec (`H1`, `F2`) |
| `kind` | yes | `"happy"`, `"bad"`, `"edge"` | the normal path, a refusal the system must make, or timing, limits and screen sizes |
| `text` | yes | string | the case in a few words |
| `check` | yes | the spec's check | `unit`, `component`, `api`, `e2e`, `screenshot`, `a11y`, `manual` |
| `result` | yes | `"pass"`, `"fail"`, `"manual"` | |
| `proof` | yes | string | the test and its output, the command, or what the screenshot shows |
| `shots` | with `check: screenshot` | array of file names | screenshots in the same folder; a passing `screenshot` case without one is sent back to the Verifier once |
| `wire` | with `check: api` | string | the requests and answers that prove it; a passing `api` case without it is sent back to the Verifier once |
| `data` | no | string | what the store held before and after, only what changed |
| `code` | no | `{ file, snippet }` | the code that decides the outcome when it is not obvious: `file` is `path:line`, `snippet` 3 to 15 lines as they stand. A case that touches the wire shows `wire`; one that does not (a UI state) shows `code` and, when it helps, `dom` |
| `dom` | no | string | the accessibility or DOM snapshot of the state a case proves, for a case with no wire |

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
  "score": "2 / 2 passed",
  "cases": [
    {
      "id": "H1",
      "kind": "happy",
      "text": "owner owed 40.00 EUR is paid",
      "check": "unit",
      "result": "pass",
      "proof": "payouts.test.ts › pays what is owed: 1 transfer of 4000 EUR cents",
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
      "file": "src/jobs/payouts.ts",
      "why": "decides H1 and I1: the row is written before the transfer, with the week in the key",
      "snippet": "const key = `owner-${o.id}-${isoWeek(now)}`;\nawait db.insertPayout({ ...p, status: 'sending', key });"
    }
  ]
}
```
