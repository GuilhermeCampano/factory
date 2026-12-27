# The board in a terminal

Three ways to see the board without opening its page. All three read the running board's `/api/board` at `port` in
`factory.json` (or `FACTORY_PORT`), the same data the page shows.

![The board in a terminal, 100 columns](screenshots/terminal-board.png)

## `factory board`

Prints the board once and exits, sized to the terminal (`--width <n>` to choose, `--no-color` or `NO_COLOR` for plain text):

- the header: the repo, Auto, today's spend against the budget, cards in flight, and **live** with the time (the
  groups below count what needs you and what is working);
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

It holds up from 80 columns. With the board off it reads `.factory/state.json` instead and says, in yellow, that this is
the last state the board saved and when. That file has the cards the crew took, not the Inbox (that lives on GitHub:
`/factory:status` reads it there).

```
me/app · Auto on · $18.40 of $30 today · 7/8 in flight                live 10:34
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

![factory board --watch on the sample data: the selected row is lit, its full title and its keys below](screenshots/tui.png)

The same board, kept live: it follows the board's event stream and reads it again at most once a second, redraws when
the window changes size, and waits for the board when it is off. A running step turns (a braille spinner), and a row
whose card just moved to another step lifts for a moment; it redraws line over line, so nothing flickers, and only
while something runs. Below the board: the selected row's full title and its agent's latest line, then **only the keys
that row can use**, such as `a answer  ⏎ open  o issue  : commands  ? help` on a card that waits for you. The marks'
legend is in `?`, not under the board. A card that waits for you shows only its answer; on a card the crew has, `m`,
`p` and `t` act on its agent.

**The watcher.** While the watcher reads a release, the header says so in cyan (`watcher ⠙ reading Web r14`); between
checks it says when it reads next (`watcher · next API r9 24 h at 14:20`). A release it flags is in **Needs you**
(`! API r9: Lambda errors 3 → 41, roll back or keep it`), and `w` opens a row per release.

![The watcher in the header, a flagged release in Needs you, and w open on two releases](screenshots/tui-watcher.png)

| Key | Does |
| --- | --- |
| `↑` `↓` (or `k` `j`) | select a row, top to bottom |
| Enter | open the card in full (below); Esc, ← or Backspace goes back |
| Space | peek at the row in place: one line per step, Gate A's checks with the lines a failed one sent the Builder (and the ones kept from an earlier pass), Gate B's CI checks, Review's lenses. Space again closes it |
| `a` | answer its stop: shows the questions and their options, then takes your answer as on GitHub ("approve", "1a 2b", "retry" or your own words). Empty cancels |
| `o` | open its PR in the browser, or its issue when it has no PR |
| `r` | on a card Gate A stopped, rerun only its failed checks (the answer `rerun`: same head, $0, no Builder) |
| `s` | start a card from the Inbox, or carry on one that is paused or stopped on an error (`factory run`) |
| `p` | pause the card; its work is kept (`factory stop`) |
| `m` | message the card's agent, delivered after its current step; start the message with `!` to stop that step and tell it now (`factory say`, `--interrupt`) |
| `t` | take over the card's latest agent session in Claude Code, right in this terminal (`claude --resume` in its worktree); quit Claude Code to come back to the board. A working agent is paused first (`p`): two writers on one session would interleave |
| `A` | Auto on or off |
| `,` | Settings (below) |
| `d` | Deploy: CI on main, what ships where, and your own commands such as a Terraform plan (below) |
| `w` | open or close the release watch: under the line that says how many releases the watcher reads, a row per release with its windows (`✓1h─!24h─○72h`), what it reads as, and a problem's numbers |
| `b` | open the board's page |
| `:` | the commands (below) |
| `?` | every key and what the marks mean, in a frame over the board; any key closes it |
| `q` or Ctrl-C | quit, leaving the terminal as it was |

![? over the board: the keys by what they act on, and the marks](screenshots/tui-help.png)

**Settings.** `,` (or `:settings`) opens this machine's settings, the ones in `factory.local.json`: each agent's model,
effort and cards at once, then cards in flight and the two budgets. `↑` `↓` pick a row, Tab a column, `←` `→` change
the value: a model is a pinned version (Opus 5.6, Opus 5.5, Sonnet 5.6) or the newest one Claude Code knows. A changed
crew shows what it does to a story's cost, from past stories. `s` saves through the board, with the same check as its
Settings page, and the next step uses it. `e` opens `factory.json` (commands, branch, high impact) in `$VISUAL` or
`$EDITOR` and checks it when you close it; the board reads it again when it restarts.

![Settings over the board: the crew's models, effort and cards at once, and the limits](screenshots/tui-settings.png)

**Deploy.** `d` (or `:deploy`) shows, first, whether CI passed on the base branch's head, the commit a deploy ships:
a repo whose CI does not run on a merge has nothing on it until you run it, and `c` (or `:ci`) does, with local CI when
it is on, else the workflow named in `handoff.ci`. Then each target's environments: the live version, what waits, and
on the chosen one what ships. Enter asks "Deploy … to production?" with what ships, a database change and CI that has
not passed, and `y` deploys; `r` asks to roll back to the release before; `K` keeps a release the watcher flagged.
Every deploy waits for your `y`, as on the board's page.

![Deploy: CI not run on main yet, two changes waiting for the API, and the Terraform commands](screenshots/tui-deploy.png)

**Your own commands.** factory.json `commands` lists commands you run from here, in this terminal, so one that asks
for a code works: Saolora's Terraform plan and apply ask for an MFA code. `:plan` finds one by name; Enter on its row
in Deploy runs it too. One with a `confirm` question asks it first (`y`), and when it ends, Enter comes back to the
board. No agent and no Auto ever runs them.

```json
"commands": [
  { "name": "plan", "run": "scripts/tf.sh plan", "about": "Terraform plan (asks your MFA code)" },
  { "name": "apply", "run": "scripts/tf.sh apply", "about": "apply the saved plan", "confirm": "Apply the saved plan to production?" }
]
```

![apply asks before it runs](screenshots/tui-apply.png)

**Commands.** `:` opens a box where you find any action by name, so no key needs remembering: type part of it ("ope",
"rerun", "iss"), choose with `↑` `↓`, run with Enter, Esc closes. It lists only what the selected row and the board
allow now, each with its key for next time. It also has what has no key: open the issue when the card has a PR, and
read the board again.

![: over the board: "ope" finds the three commands that open something](screenshots/tui-commands.png)

An opened card shows what the board's side panel does: its epic, branch and spec, the agent on it, the stop with each
question and its lettered options, the PR with its CI and failing checks and the diff's size, the spec's tasks and QA
cases ticked, and the agent's last lines of log. It stays live; `↑` `↓` move to the next card, and its keys work there
too.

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
