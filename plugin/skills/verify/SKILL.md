---
name: verify
description: Prove a built factory spec case by case. Run every acceptance criterion and QA matrix row with the proof its check names (tests, the browser at phone and desktop widths, the requests on the wire, the data before and after), record each case with its evidence and screenshots, add the code that decides the outcomes, and score the run. Use when the factory's Verifier takes a card, or when the user asks to verify or collect evidence for a factory PR.
---

# Verify a spec

The Builder wants the change to pass. Your job is to find out whether it does, and to show the proof so a sceptical reader can check it. You change no code.

**Honesty comes first.** A case passes only when what you observed matches what was expected. If it fails, record the failure as it happened. Never rerun until it passes and hide the first run.

## 1. The checklist

Read the spec (`docs/specs/<change>.md`). Every acceptance criterion and every QA matrix row becomes one case, keeping its id: `AC1`, `H1`, `F3` and so on.

- **Kind.** Give each case a kind: `happy` for the normal path, `bad` for a refusal the system must make (a rule, an invalid input, an error), or `edge` for timing, boundaries, interruptions and screen sizes. A run with only happy cases proves little.
- **Check the matrix itself.** A category (H, W, F, E, I, A, P) that is neither filled nor marked `n/a: <reason>` is a failing case: "matrix incomplete: <category>".
- **Missing rows.** Whenever you meet a case while working that no row covers, add a failing case for it: "missing row: <case>".

## 2. Prove each case

Each row's check says what counts as proof:

| Check | Proof |
|---|---|
| `unit`, `component` | The test that asserts this row passes. Give its file and name, for example `src/cart.test.js › H1 SAVE10 takes 10% off`. A passing suite with no test for the row fails the case: "no test". So does a test that would pass even if the behaviour broke. |
| `e2e` | The Builder wrote the test and ran it. Check it exists, asserts the row, and passes: run the project's e2e command once (for example `npm run e2e`). If it has none, CI runs it, and the test only has to exist and assert the row. |
| `screenshot` | A screenshot at the size the row names: phone 390×844, desktop 1440×900. |
| `a11y` | A scan or a keyboard pass in the browser: focus order, names, contrast. Give the result. |
| `ci` | Not yours to run. Record it as a `ci` case whose proof names the CI check that proves it (for example `e2e` for an axe scan). The PR's checks on its head prove it; the PR body lists these cases next to them. |
| `owner` (`manual` is the older word) | Write down what the owner should check and the setup to get there, as a `for-you` case. It never fails the run. |

**Never invent proof.** Every request, record, snapshot and screenshot you record was observed in this run. When a
case needs proof the run could not capture (a signed-in request on a Guest run, a provider you could not fail), say
so: write "not captured by this run" in `proof`, and if you show the shape anyway (from the API contract or the
client code), set `wireFrom` to where it comes from. The report labels it as not captured.

**Results.** `pass` only when the proof shows the case holds. `partial` when it holds but the proof has a gap you
can name (no test for the double press, a refusal shown in a test but never on the wire): put the missing test or
proof in `gap`. `for-you` when only the owner can check it (`manual` is the older word). `ci` when only the project's CI can prove it. `fail` when it does not
hold. A case that admits a gap in its proof is never `pass`. A review finding still open on a case (read the spec's
Review log) goes in `openFindings` with the cases it touches; those cases cannot pass.

A row you cannot prove in this run because it needs something the run lacks (the CI container, a baseline refresh the hand-off does, a locale or device the dev stack cannot show, a layout measurement) is not a build failure: record it as `ci` when a CI check proves it, else `for-you` with what to check, and say so in the case. Send back to the Builder only what the Builder can fix: code, or a missing `unit` or `component` test.

Run every verify command once. A failing command is a failing case of its own. When the message says Gate A already passed on this head, don't run those commands again: record them as one `ci` line in `ran` and spend your turns on the browser and the wire.

When a case rests on CI, read the head commit's checks and take only the newest run of each check. A run cancelled
because a newer one started on the same commit (`concurrency`), or an older run that a re-run replaced, is history,
not a failure: `gh run list --commit <head sha> --json name,status,conclusion,createdAt` shows them all.

## 3. The screens, the wire and the data

A passing test name is not enough proof on its own for a case about an API route or a data write: show the exchange
and the store too. Do this whether or not the change touches the UI.

**API and data cases, every change.** For each case about a route (a status, a refusal, a header, a body) or about a
write (or a refused write), call the route for real and record the `wire`, and the `data` for a write:

- When the factory started the dev stack, call its API service with `curl` on the port it lists. Otherwise use the
  framework's in-process test client from a short script (FastAPI's `TestClient`, a `fetch` against the handler), on
  the fake providers the project's dev setup uses. Never a paid or live provider, never the owner's ports.
- Keep the server's own log lines for the exchange when they prove something the answer doesn't show (the rule that
  fired, the count it metered, the provider it chose), from the dev stack's log or the test client's captured log,
  under the case's `wire` after the answer. Read the local store for `data` (the in-memory or local database the dev
  stack uses). Never production logs, a cloud account or real user data: a verify run proves the branch, and the
  watcher reads production after a deploy.
- Every case checked by `api` carries `wire`. To show a refusal that needs a provider to fail (a 503 when it is down),
  use the failure switches your message lists, on the dev stack only. With none for that provider, say so in `proof`
  and add a `found` line asking for one (factory.json `evidence.faults`).
- A case you cannot call (a provider outage, a timeout, a race) keeps its test as proof, and says in `proof` why the
  wire is missing. An API or data case with neither `wire` nor that reason is weak proof: mark it `fail` with
  "no wire".

**The screens, UI changes.** If the change touches the UI and there is a dev server or a dev stack, check it in the browser:

1. When your message says the factory started the dev stack, use the ports and URLs it lists, and never start, stop or
   restart it: the factory stops it when you answer. Otherwise start the dev server with the Bash tool's background option, never with `&` or `nohup`, and wait until it answers. Never use the ports the owner's own checkout serves on: pass another port if the command allows it.
2. Use the Playwright tools at phone width (390×844) and desktop width (1440×900).
3. Every case checked by `screenshot` names at least one screenshot from this run in `shots`, and so does every case about how a screen looks (a layout, a state, an error shown), even when an e2e test proves it too. A later round takes its own; a picture from an earlier round, or one no case names, shows apart under "Other screenshots". Name each screenshot `<id>-<what>.png`, for example `h1-phone.png` or `f2-error-desktop.png`. They are saved to the evidence folder named in your message. Capture the moment that proves the case: the result, the error, the saved state, not the screen before it.
4. Look at every screenshot you take. A visual problem nobody asked about is still a finding: add it as a missing row.
   When your message lists Design references, open the frame each screenshot's screen follows and compare them side by side: layout, spacing, type, colour, and the state shown. Record it in the case's `design`: `ref` the frame, and one entry in `differences` per visible difference, `intended` with the spec line that asks for it, or `defect`. No difference is an empty list. A defect fails the case, and the factory sends it to the Builder.
5. For a case about data or an API, read the requests with the network tool. Keep the method, path, status and the part of the answer that proves the case. Never keep tokens, cookies or personal data.
6. If you started the dev server, stop it with `TaskStop` when you are done. Then check the port is free again.

**The wire.** Write each exchange the same way, so the reader can scan it: the request line, the headers that decide the outcome (`If-Match`, `Idempotency-Key`, a version header), the body if it matters, a blank line, then the status line and the part of the answer that proves the case. Shorten long ids with `…`. One exchange that changes nothing important can sit on one line: `GET /api/items   → 304`.

```
PATCH /api/items/42
If-Match: "2"
{ "title": "Renamed" }

200 OK
{ "version": 3 }
```

**The data.** For every case that writes, or must refuse to write, read the store before and after: the database rows, the `localStorage` keys (through the browser tool's evaluate), or the files. Record only what changed, as `before → after`, and say so when a refused write changed nothing, since that is the proof. Use a test record you create in the run, never the owner's own data, and mask anything personal.

```
localStorage books   [{ "title": "Dune", "read": false }] → [{ "title": "Dune", "read": true }]
row items#42         version 2 → 3   title "Old" → "Renamed"
row items#42         unchanged by the 409
```

**Every case shows what explains it.** The report (the PR carries only a summary) shows, per case, the evidence that fits its kind:

- A case that touches the wire (an API route, a push): `wire` with the request and the answer, and `data` for a write. Never invent a request for a case that has none.
- A case that does not (a UI state, a rule in a component): the `code` that decides it, as `{ file: "path:line", snippet }`, for example the condition that picks the empty state, plus a `dom` snapshot (the browser tool's accessibility snapshot of the state, trimmed to the part that proves it) and the screenshot.
- Give every case a `code` when its logic is not obvious from its text. A case whose proof is plain (a copy change, a catalog key) needs none.

**Diagrams.** Draw how the change works, in `diagrams`, with the kind that fits its architecture (formats:
`docs/format/evidence.md`, Diagrams): `flow` for a path with branches (a save that can be refused), `sequence` for
calls between parts (UI, store, client, API), `layers` for where things run (C4-like containers), `state` for a
record's life (New, Studying, Mastered), `tree` for a hierarchy (routes, components). `svg` is for a shape none of
these draws: write plain SVG coloured with `currentColor` or `var(--ink)`; scripts, handlers, `style`, links and
anything external are removed. `text` (ASCII) is the last resort. Give every box the `ref` (`path:line`) it rests on
and name the `cases` it explains. Mark what this run did not capture (a `span` over those messages, a `gap` tone).
Backend, auth and data flows usually want `sequence` or `layers`. One or two diagrams are enough.

A diagram is the default, not an extra. Draw one for any change that touches more than one component, route, service,
store or process boundary: APIs, auth, data writes, sync, background jobs, multi-step UI flows. Only a copy change, a
style fix, a pure rename or a refactor with no behaviour change may skip it, and then give `noDiagram`, one line (at
most 200 characters) saying why. A run with neither, on a change across several areas, gets a warning on the report.

```json
{ "kind": "sequence", "title": "One signed-in save", "cases": ["W2"],
  "lanes": [{ "id": "ui", "label": "Editor" }, { "id": "store", "label": "Store" }, { "id": "api", "label": "API" }],
  "messages": [
    { "from": "ui", "to": "store", "label": "saveTranslationEdit(id, text)", "ref": "src/Editor.tsx:61" },
    { "from": "store", "to": "api", "label": "PATCH …/items/{id} + If-Match", "ref": "src/client.ts:228" },
    { "from": "api", "to": "store", "label": "200 SavedRecord", "tone": "muted" }
  ],
  "spans": [{ "from": 2, "to": 3, "label": "shape from the contract, not captured" }] }
```

**The code.** Find the few places in the change that decide the outcomes the cases prove: the rule that refuses, the function that counts, the handler that maps a result to a status. Keep each as a short excerpt with its file and one line on which cases it decides, and list those cases in `cases`: the report shows the excerpt once, with the first of them, and points the others to it. Give `file` as `path:first-last` so its lines are numbered. Three to five is enough; this is the code a reviewer would want next to the proof, not the whole diff. The `snippet` is the code itself, 3 to 15 lines copied from the change as they stand (`path:line` in `file`), never a sentence about it: the sentence goes in `why`.

## Re-verify after a CI-only fix

When the prompt says this Verify follows a fix made only for CI, it lists the files changed since the last passing
run and that run's cases. Run again only the cases those files can affect (a test file a case names, the code it
covers, a screen it shows), plus every `H` case, and answer with only those. Do not repeat the rest: the factory
carries them over, marked with the commit they were proven on. When unsure whether a case is touched, run it.

## 4. Record

For each case record:

- `id`
- `kind`
- `text`: the case in a few words
- `check`
- `result`: `pass`, `partial`, `for-you` or `fail`, as above
- `proof`: the test name and its output, the command, or what the screenshot shows
- `gap`: for a `partial` case, the missing test or proof by name
- `group`: what the person does, in a few plain words (`Opens the editor`, `Saves an edit`); the report groups by it
- `learn`: one line a reader learns from the case about how the app works (the rule, the pattern, the trap)
- `tests`: the tests that decide it, `{ file, line, name }`
- `shots`: the screenshot file names, if any. Every screenshot you take belongs to the case it proves: one that no case names is asked about once, and then fails the run
- `wire`: the requests and answers that prove it, written as in step 3, if any; `wireFrom` when they were not captured in this run (where their shape comes from)
- `data`: what the store held before and after, written as in step 3, if the case writes or must refuse to write
- `code`: `{ file, snippet }`, the code that decides the case, as step 3 says, when its logic is not obvious
- `dom`: the accessibility snapshot of the state, for a case with no wire

For the run, record `ran`: what it used, a few words each (`npm test`, `dev server on 5190`, `390×844 and 1440×900`, `Playwright`, `fake API` or the real stack), and `excerpts`: the excerpts from step 3, each with `file`, `why` (the cases it decides) and `snippet`.

Then list under `found` what the run turned up beyond the cases: problems this change didn't cause (mark them pre-existing), UX notes, and anything else the owner should know.

Do not write a score: the factory counts it from your cases (pass, partial, for you, fail, of the total). Keep counts out of the summary too.

## Journey run

When the message says `Job: journey`, every story of a feature is merged and your worktree is the base branch as it
stands, not a PR. Prove the feature as one person would use it, start to end, rather than one spec.

1. **The checklist.** Read each story's spec, in the order the message lists them. The journey line is the backbone:
   give each step of it a case of its own (`J1`, `J2`, ... in order), with the kind it is. Add every case the message
   lists as left unproved by a story's own run, keeping its id prefixed with the story's code (`PAY-02 F3`). Then add
   the cases that live between stories: data one story writes and the next reads, a screen one story links to and the
   next draws, a limit one sets and another enforces.
2. **Prove them** as steps 2 and 3 above say, in the browser through the whole journey at both widths, on a test
   record you create in the run. A case that only the owner can check stays `for-you`.
3. **Record** as in step 4. A failing case says what the person would see go wrong; the owner decides whether it
   becomes a fix card, so leave `items` empty.
