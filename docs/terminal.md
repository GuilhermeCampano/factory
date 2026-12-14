# The board in a terminal

Three ways to see the board without opening its page. All three read the running board's `/api/board` at `port` in
`factory.json` (or `FACTORY_PORT`), the same data the page shows.

![The board in a terminal, 120 columns](screenshots/terminal-board.png)

## `factory board`

Prints the board once and exits, sized to the terminal (`--width <n>` to choose, `--no-color` or `NO_COLOR` for plain text):

- the header: the repo, Auto, today's spend against the budget, cards in flight, and **live** with the time;
- **Needs you**: every stop (approve a plan, questions, a split), a card stopped on an error or paused, a merge that is
  ready, and a failed deploy, the same rules as `/factory:status`. A red check or a conflict the crew is fixing is not
  yours, so it shows on the card only;
- the six stations, Plan to Done, side by side. Each card shows its code, its title on up to two lines, its PR, a red
  check, and its tasks done. `!` marks a card that needs you, `✗` an error, `‖` a pause, `●B` an agent at work on it
  (Planner, Builder, Reviewer, Verifier) and `○V` one queued for it. An empty station shrinks to its name; Done keeps its
  newest three;
- the next three in the Inbox, with what each waits for, and the crew: who works on what.

It holds up from 80 columns. With the board off it reads `.factory/state.json` instead and says, in yellow, that this is
the last state the board saved and when. That file has the cards the crew took, not the Inbox (that lives on GitHub:
`/factory:status` reads it there).

```
me/app · Auto on · $18.40 of $30 today · 7/8 in flight             live 22:24
────────────────────────────────────────────────────────────────────────────────
5 things need you
 ! PAY-04 Split payouts between two shop owners → approve the plan
 ! BOOK-04 Wishlist → stopped: npm test exits 1
 ! BOOK-06 Search by author → answer 2 questions
 ! PAY-03 Payout schedule → merge PR #13
 ! Web production: deploy failed, roll back or keep it
────────────────────────────────────────────────────────────────────────────────
 Plan 2     │ Build 3    │ Review 1   │ Verify 2   │ Merge 2    │ Done 4
────────────┼────────────┼────────────┼────────────┼────────────┼───────────
!PAY-04     │ BOOK-02 ●B │ PAY-02  ●R │ PAY-09  ○V │!PAY-03     │ PAY-01
 Split      │ Checkout   │ Refunds    │ Payouts    │ Payout     │ Card charge
 payouts…   │ flow with… │ PR#12      │ journey    │ schedule   │
```

## `factory board --watch`

![factory board --watch on the demo data: the selected card is highlighted, with its title and the key help below](screenshots/tui.png)

The same board, kept live: it follows the board's event stream and reads it again at most once a second, redraws when
the window changes size, and waits for the board when it is off. Below the board, the selected card's full title and
its agent's latest line. Keys:

| Key | Does |
| --- | --- |
| `↑` `↓` (or `k` `j`) | select a card: the stations left to right, then the Inbox |
| Enter | open the card in full (below); Esc, ← or Backspace goes back |
| `o` | open the card's issue in the browser |
| `p` | open its PR |
| `a` | answer its stop: shows the questions and their options, then takes your answer as on GitHub ("approve", "1a 2b", "retry" or your own words). Empty cancels |
| `w` | open the board's page |
| `r` | read the board again now |
| `q`, Esc or Ctrl-C | quit, leaving the terminal as it was |

An opened card shows what the board's side panel does: its epic, branch and spec, the agent on it, the stop with each
question and its lettered options, the PR with its CI and failing checks and the diff's size, the spec's tasks and QA
cases ticked, and the agent's last lines of log. It stays live; `↑` `↓` move to the next card, and `a`, `o` and `p`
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
