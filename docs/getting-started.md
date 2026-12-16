# Getting started

The quick start is in the [README](../README.md). This page has the rest: the playground walkthrough, setting up your own repo, the skills in your own Claude Code, and the terminal commands.

## Try it on the playground

[factory-playground](https://github.com/GuilhermeCampano/factory-playground) is a tiny reading-list app (a web page and an API, CI, a GitHub Pages deploy) set up to exercise every feature. With Node 22, `gh auth login` done and Claude Code signed in:

```sh
git clone https://github.com/GuilhermeCampano/factory-playground && cd factory-playground
scripts/factory.sh                                     # installs the pinned factory, board at http://localhost:4401
scripts/factory.sh idea "Book details from a catalog"   # plan an epic with you: PRD, UX, architecture, stories
scripts/factory.sh board --watch                       # or follow it in the terminal (another tab)
```

Then turn on **Auto** on the board, answer what lands in **Your turn**, merge, and deploy from the Deploy page, or do it all [from the terminal](#use-it-from-the-terminal). The playground's README has the steps, and [`docs/factory-coverage.md`](https://github.com/GuilhermeCampano/factory-playground/blob/main/docs/factory-coverage.md) maps each factory feature to what exercises it.

## Use it on your repo

```sh
npm install --prefix ~/.factory github:GuilhermeCampano/factory   # npm 10 can't run a GitHub package with npx or -g
cd your-repo && ~/.factory/node_modules/.bin/factory              # serves the board at http://localhost:4400
~/.factory/node_modules/.bin/factory validate                     # factory.json, specs, epics and evidence against their formats
```

The first run writes a `factory.json` for you to check and commit ([every field, with a minimal and a full example](factory-json.md)); this machine's crew choices, budgets and cards in flight go in the gitignored `factory.local.json`, which the board's Settings write. Every agent is a real Claude Code session on your login: you can watch it, message it, interrupt it, or take it over in your terminal. To pin a version in the repo, copy the playground's `scripts/factory.sh` and `.factory-version`.

### The factory's skills in your own Claude Code

This repo is a Claude Code plugin marketplace (`software-factory`, the plugin in [`plugin/`](../plugin)). In a repo that pins the factory, load its skills at the pinned commit:

```sh
scripts/factory.sh skills           # .claude/settings.json loads the factory repo at the commit .factory-version pins; commit it
scripts/factory.sh skills --check   # does it? (`factory validate` fails while the two commits disagree)
```

That adds the factory repo, at that commit, to `extraKnownMarketplaces` and turns on `factory@software-factory`. Everyone who clones the repo gets `/factory:idea`, `/factory:status` and the rest: Claude Code registers the marketplace once they trust the folder, then `/reload-plugins` (or a new session) loads it, and from then on every session does. If the plugin does not show up (the marketplace was already known from another repo, or the folder was trusted before the settings existed), install it for this project from the command line: `claude plugin install factory@software-factory --scope project`, then `/reload-plugins`. `scripts/factory.sh skills --check` says when the copy this machine runs is not the pinned commit, and names the commit it is at. When you move the pin, run it again and commit: Claude Code fetches the new commit at its next start, and `claude plugin update factory@software-factory` then `/reload-plugins` installs it (or turn on auto-update for the `software-factory` marketplace in `/plugin` → Marketplaces). The plugin has no `version`, so Claude Code versions it by commit and every pin move is an update; `factory validate` and the board's start say when this machine's copy is behind the pin, with the steps. A copy installed before this change (as `0.1.0`) may answer "already at the latest version" once: reinstall it then (`claude plugin uninstall factory@software-factory --scope project --keep-data`, `claude plugin install factory@software-factory --scope project`). Running it again changes nothing when the settings are right, and it keeps every other setting. The skills run the factory's commands as `factory …`; the plugin's `bin/factory` finds your `scripts/factory.sh` (or `node_modules/.bin/factory`) for that.

Without a pin, add it by hand: `/plugin marketplace add GuilhermeCampano/factory`, then `/plugin install factory@software-factory`. A ref needs Claude Code 2.1.324 or later; Claude Code on the web skips marketplaces a repo lists, because it shows no trust dialog.

## Use it from the terminal

The board's page is optional. `factory` (or `scripts/factory.sh`) runs the board's server and the crew in one terminal; everything else works from another, in the same repo:

```sh
factory board --watch            # the board, live: ↑↓ select a card, Enter opens it, a answers its stop, o/p open the issue/PR, q quits
factory board                    # the same, printed once (sized to the terminal; it reads .factory/state.json when the board is off)
factory status                   # what needs you first, each stop with its questions, then every column (--json for a script)
factory answer 12 "1a 2b"        # answer a stop: "approve" a plan, questions by number and letter, "retry"
factory auto on                  # Auto takes cards from the Inbox (off, or no argument to read it)
factory run 12                   # start #12 from the Inbox, or carry a paused card on; `factory stop 12` pauses it
factory say 12 "use the helper"  # message the agent on the card (--interrupt to cut in)
factory deploy api production    # what ships, then "Deploy this? [y/N]", then each step (`factory deploy` lists targets)
```

`factory statusline` gives Claude Code's status line one line (`factory: 3 running · 2 need you · 4 in inbox`), and in Claude Code itself `/factory:status`, `/factory:idea` and the rest work once the skills are wired ([above](#the-factorys-skills-in-your-own-claude-code)). Merging stays on GitHub (`gh pr merge`). Settings, the evidence page and the epic pages still need the page, or the files. [The board in a terminal →](terminal.md) · [every command →](guide.md#from-the-terminal)
