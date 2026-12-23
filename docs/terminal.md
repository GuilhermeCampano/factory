# The board in a terminal

Three ways to see the board without opening its page. All three read the running board's `/api/board` at `port` in
`factory.json` (or `FACTORY_PORT`), the same data the page shows.

![The board in a terminal, 120 columns](screenshots/terminal-board.png)

## `factory board`

Prints the board once and exits, sized to the terminal (`--width <n>` to choose, `--no-color` or `NO_COLOR` for plain text):

- the header: the repo, how many things need you and how many cards are working, Auto, today's spend against the
  budget, cards in flight, and **live** with the time;
- one row per card, grouped as on the page: **Working**, which opens on a **Needs you** band (a stop, a card stopped on
  an error or paused, a merge that is ready, and a failed deploy, the same rules as `/factory:status`) and goes on with
  **In progress**; the release watch; **Waiting** (in line for an agent, or held on files another card changes); the
  **Inbox** by epic (each epic's line says "7 of 16 merged · 2 in flight" with a bar; a big epic shows its next three
  and "+ N more"; with no epics, the next five) with what each waits for; and **Done** in one line, its newest three.
  A red check or a conflict the crew is fixing is not yours, so it is an In progress row;
- each row: the code, the title on one line, the card's pipeline, then what it says (what you do, or what is happening).
  The pipeline is one mark per step (Plan, Build, Review, Verify, Merge; with `gate` on, Gate A after Build and Gate B
  before Merge): `✓` done, `✕` failed, `!` yours, `●` an agent or a gate at it now, `‖` held. A step still to come
  keeps its shape: `○` an agent's, `□` a gate's ($0), `◇` yours. The step the card is at, or stuck on, is followed by its
  letter (`✓─✓─✕GA─○─○─□─◇`), the rest stand alone. A card waiting for another names it by code and title. A key under the board says
  so.

With `watch` on and no release to read, one line says so: `W Watch on · PostHog, AWS · starts after the next deploy from
the board`.

It holds up from 80 columns. With the board off it reads `.factory/state.json` instead and says, in yellow, that this is
the last state the board saved and when. That file has the cards the crew took, not the Inbox (that lives on GitHub:
`/factory:status` reads it there).

```
me/app · 5 need you · 10 working · Auto on · $18.40 of $30 today · 7… live 10:34
────────────────────────────────────────────────────────────────────────────────
Working · 10
 Needs you · 5
 PAY-04  Split payouts between two shop o… !P─○─○─○─◇   Approve the plan
 BOOK-04 Wishlist                          ✓─✕B─○─○─◇   Stopped: npm test exits…
 BOOK-06 Search by author                  ✓─✓─✓─!V─◇   Answer 2 questions
 PAY-03  Payout schedule                   ✓─✓─✓─✓─!M   Merge PR #13
 ! Web production: deploy failed, roll back or keep it
 In progress · 5
 BOOK-03 Order history                     ●P─○─○─○─◇   Writing the spec
 BOOK-02 Checkout flow with saved address… ✓─●B─○─○─◇   Tasks 2 of 5
 PAY-05  Payout schedule settings page     ✓─●B─○─○─◇   Tasks 0 of 3
 PAY-02  Refunds                           ✓─✓─●R─○─◇   The diff against the sp…
 PAY-10  Payout emails                     ✓─✓─✓─✓─◇M   PR #22 · CI red, the cr…

Waiting · 1
 PAY-09  Payouts journey                   ✓─✓─✓─○V─◇   In line for the verifier

Inbox · 5
 BOOK-01 Catalogue page                                 Next up
 BOOK-05 Gift wrapping at checkout                      Waits for BOOK-02 Check…
 PAY-06  Receipts by email
 PAY-07  Currency per shop
 PAY-08  Tax lines on invoices

Done · 4
 ✓ PAY-01 Card charge, BOOK-00 Shop skeleton, PAY-00 Stripe keys and 1 more
────────────────────────────────────────────────────────────────────────────────
✓ done  ● now  ✕ failed  ! yours  ‖ held · ○ an agent  □ a gate ($0)  ◇ you
```

## `factory board --watch`

![factory board --watch on the demo data: the selected card is highlighted, with its title and the key help below](screenshots/tui.png)

The same board, kept live: it follows the board's event stream and reads it again at most once a second, redraws when
the window changes size, and waits for the board when it is off. A running step turns (a braille spinner), and a row
whose card just moved to another step lifts for a moment; it redraws line over line, so nothing flickers, and only
while something runs. Below the board, the selected card's full title and
its agent's latest line, then the keys that do something on that card now. `h` shows them all, with what the marks and
letters mean:

| Key | Does |
| --- | --- |
| `↑` `↓` (or `k` `j`) | select a row, top to bottom |
| Enter | open the row in place: one line per step, Gate A's checks with the lines a failed one sent the Builder (and the ones kept from an earlier pass), Gate B's CI checks, Review's lenses. Enter again closes it |
| `c` | open the card in full (below); Esc, ← or Backspace goes back |
| `o` | open the card's issue in the browser |
| `p` | open its PR |
| `a` | answer its stop: shows the questions and their options, then takes your answer as on GitHub ("approve", "1a 2b", "retry" or your own words). Empty cancels |
| `m` | send a message to the agent working on the card, as `factory say` does: it keeps working and reads it at its next step. Empty cancels |
| `w` | open or close the release watch: under the line that says how many releases the watcher reads, a row per release with its windows (`✓1h─!24h─○72h`), what it reads as, and a problem's numbers |
| `b` | open the board's page |
| `r` | on a card Gate A stopped, rerun only its failed checks (the answer `rerun`: same head, $0, no Builder) |
| `h` (or `?`) | the help screen: every key, the marks and the steps' letters. `h` or Esc goes back |
| `q`, Esc or Ctrl-C | quit, leaving the terminal as it was |

An opened card shows what the board's side panel does: its epic, branch and spec, the agent on it, the stop with each
question and its lettered options, the PR with its CI and failing checks and the diff's size, the spec's tasks and QA
cases ticked, and the agent's last lines of log. It stays live; `↑` `↓` move to the next card, and `a`, `m`, `r`, `o` and `p`
work there too.

![A card opened in the terminal](screenshots/terminal-card.png)

It needs a terminal: piped, it says so and exits. The other commands (`factory run`, `stop`, `say`, `deploy`,
[From the terminal](guide.md#from-the-terminal)) work beside it.

## `factory statusline`

One line for Claude Code's status line: `factory: 3 running · 2 need you · 4 in inbox`, plus `· Auto off` when it is.
It reads the folder Claude Code is in, gives no line at all in a repo without `factory.json`, and says
`factory: board off` when nothing answers within a second. In the repo's `.claude/settings.json` (or your own
`~/.claude/settings.json`):

```json
{ "statusLine": { "type": "command", "command": "scripts/factory.sh statusline" } }
```

Use whichever way the repo runs its pinned factory (`scripts/factory.sh`, `npx factory`, or `factory` on your `PATH`).
