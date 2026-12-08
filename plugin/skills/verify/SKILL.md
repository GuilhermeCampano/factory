---
name: verify
description: Prove a built factory spec case by case. Run every acceptance criterion and QA matrix row with the proof its check names (tests, the browser at phone and desktop widths, the requests on the wire), record each case with its evidence and screenshots, and score the run. Use when the factory's Verifier takes a card, or when the user asks to verify or collect evidence for a factory PR.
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
| `e2e` | The test exists, asserts the row, and passes. Run the project's e2e command once (for example `npm run e2e`). If it has none, CI runs it, and the test only has to exist and assert the row. |
| `screenshot` | A screenshot at the size the row names: phone 390×844, desktop 1440×900. |
| `a11y` | A scan or a keyboard pass in the browser: focus order, names, contrast. Give the result. |
| `manual` | Write down what the owner should check. It never fails the run. |

Run every verify command once. A failing command is a failing case of its own.

## 3. The screens and the wire

If the change touches the UI and there is a dev server command, check it in the browser:

1. Start the dev server with the Bash tool's background option, never with `&` or `nohup`, and wait until it answers. Never use the ports the owner's own checkout serves on: pass another port if the command allows it.
2. Use the Playwright tools at phone width (390×844) and desktop width (1440×900).
3. Name each screenshot `<id>-<what>.png`, for example `h1-phone.png` or `f2-error-desktop.png`. They are saved to the evidence folder named in your message. Capture the moment that proves the case: the result, the error, the saved state, not the screen before it.
4. Look at every screenshot you take. A visual problem nobody asked about is still a finding: add it as a missing row.
5. For a case about data or an API, read the requests with the network tool. Keep the method, path, status and the part of the answer that proves the case. Never keep tokens, cookies or personal data.
6. Stop the dev server with `TaskStop` when you are done. Then check the port is free again.

## 4. Record

For each case record:

- `id`
- `kind`
- `text`: the case in a few words
- `check`
- `result`: `pass`, `fail` or `manual`
- `proof`: the test name and its output, the command, or what the screenshot shows
- `shots`: the screenshot file names, if any
- `wire`: the requests and answers that prove it, if any

Then list under `found` what the run turned up beyond the cases: problems this change didn't cause (mark them pre-existing), UX notes, and anything else the owner should know.

The score is `x / y passed`, counting `pass` and `fail` cases only; `manual` cases sit outside it. Write the score and the summary last, from the final list of cases, so they match it.
