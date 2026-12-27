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

In Claude Code, in the repo: `/plugin install factory --marketplace GuilhermeCampano/factory`, then `/factory:setup`. Or in a terminal:

```sh
npm install --prefix ~/.factory github:GuilhermeCampano/factory   # npm 10 can't run a GitHub package with npx or -g
cd your-repo && ~/.factory/node_modules/.bin/factory init           # pins the release: .factory-version, scripts/factory.sh, the plugin, factory.json
scripts/factory.sh                                                 # serves the board at http://localhost:4400
scripts/factory.sh validate                                        # factory.json, specs, epics and evidence against their formats
```

Check the commands `init` guessed in `factory.json` ([every field, with a minimal and a full example](factory-json.md)), then commit it with `.factory-version`, `scripts/factory.sh`, `.claude/settings.json` and `.gitignore`. This machine's crew choices, budgets and cards in flight go in the gitignored `factory.local.json`, which the board's Settings write. Every agent is a real Claude Code session on your login: you can watch it, message it, interrupt it, or take it over in your terminal.

### Update it

```sh
scripts/factory.sh update           # the latest release, or: update v1.4.0
scripts/factory.sh update --check   # only says whether a newer one is out (exit 1 when one is)
```

`scripts/factory.sh` runs `update` from the release it moves to. That release writes `.factory-version`, points `.claude/settings.json` at the same commit, brings this machine's Claude Code plugin to it (reinstalling it when Claude Code keeps the old copy, and putting the settings file back as it was, since the `claude` CLI rewrites its key order), replaces `scripts/factory.sh` when `init` wrote it, and runs `validate`. Commit the files it names, run `/reload-plugins`, and restart the board. Each teammate's own Claude Code picks the new commit up at its next start; `claude plugin update factory@software-factory`, then `/reload-plugins`, brings it in at once.

### The factory's skills in your own Claude Code

This repo is a Claude Code plugin marketplace (`software-factory`, the plugin in [`plugin/`](../plugin)). `init` and `update` wire it for you: `.claude/settings.json` lists the factory repo, at the commit `.factory-version` pins, in `extraKnownMarketplaces` and turns on `factory@software-factory`. Everyone who clones the repo gets `/factory:idea`, `/factory:status` and the rest once they trust the folder and run `/reload-plugins` (or start a new session). The plugin has no `version`, so Claude Code versions it by commit and every pin move is an update; `factory validate` and the board's start say when this machine's copy is behind the pin. `scripts/factory.sh skills` rewires only the settings, and `skills --check` says whether they load the pinned commit (`factory validate` fails while they disagree). The skills run the factory's commands as `factory …`; the plugin's `bin/factory` finds your `scripts/factory.sh`, `node_modules/.bin/factory` or `~/.factory` for that.

Without a pin, the plugin alone: `/plugin install factory --marketplace GuilhermeCampano/factory`. A pinned ref needs Claude Code 2.1.324 or later; Claude Code on the web skips marketplaces a repo lists, because it shows no trust dialog.

## Use it from the terminal

The board's page is optional. `factory` (or `scripts/factory.sh`) runs the board's server and the crew in one terminal; everything else works from another, in the same repo:

```sh
factory board --watch            # the board, live: ↑↓ select a card, Enter opens it, a answers its stop, ? every key, : commands, q quits
factory board                    # the same, printed once (sized to the terminal; it reads .factory/state.json when the board is off)
factory status                   # what needs you first, each stop with its questions, then every column (--json for a script)
factory answer 12 "1a 2b"        # answer a stop: "approve" a plan, questions by number and letter, "retry"
factory auto on                  # Auto takes cards from the Inbox (off, or no argument to read it)
factory run 12                   # start #12 from the Inbox, or carry a paused card on; `factory stop 12` pauses it
factory say 12 "use the helper"  # message the agent on the card (--interrupt to cut in)
factory deploy api production    # what ships, then "Deploy this? [y/N]", then each step (`factory deploy` lists targets)
```

`factory statusline` gives Claude Code's status line one line (`factory: 3 running · 2 need you · 4 in inbox`), and in Claude Code itself `/factory:status`, `/factory:idea` and the rest work once the skills are wired (below). Merging stays on GitHub (`gh pr merge`). Settings, the evidence page and the epic pages still need the page, or the files. [The board in a terminal →](docs/terminal.md) · [every command →](docs/guide.md#from-the-terminal)
