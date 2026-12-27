---
name: setup
description: Install the software factory in the current repo, or update it to the latest release. Use when the user asks to install, set up, add, upgrade or update the factory, or when `factory` is not found in a repo that wants it.
---

# Install or update the factory

The factory is a Node CLI (the board, the crew, `factory validate`) plus this Claude Code plugin. A repo pins one release: `.factory-version` holds its commit, and `scripts/factory.sh` runs that commit. Two commands do everything: `factory init` the first time, `scripts/factory.sh update` after that.

## 1. Check the ground

Run these and stop with what is missing, in one message:

```sh
node --version          # 22 or later
gh auth status          # signed in, with access to this repo
git remote get-url origin   # a GitHub repo
```

## 2. Already pinned? Update it

If `.factory-version` exists, the factory is installed:

```sh
scripts/factory.sh update --check   # is a newer release out?
scripts/factory.sh update           # move to the latest (or: update v1.4.0)
```

`update` moves the pin, the plugin's ref in `.claude/settings.json`, this machine's installed plugin and the wrapper, then validates. Show the user its output, then the files to commit. Never commit or push for them unless they asked.

## 3. Not pinned yet? Install it

```sh
npm install --prefix ~/.factory github:GuilhermeCampano/factory   # npm 10 can't run a GitHub package with npx or -g
~/.factory/node_modules/.bin/factory init                        # pins this factory's release in the repo
```

`init` writes `.factory-version`, `scripts/factory.sh`, `.factory-bin/` in `.gitignore`, the plugin in `.claude/settings.json`, and `factory.json` with commands guessed from `package.json`. Read `factory.json` back to the user: `setup`, `verify` and `devServer` are guesses they should check ([every field](https://github.com/GuilhermeCampano/factory/blob/main/docs/factory-json.md)).

## 4. Finish

Tell the user, in this order:

1. The files to commit: `.factory-version`, `scripts/factory.sh`, `.claude/settings.json`, `.gitignore`, `factory.json`.
2. `/reload-plugins` loads this plugin at the pinned commit.
3. `scripts/factory.sh` starts the board (http://localhost:4400); `scripts/factory.sh board --watch` shows it in the terminal.
4. `/factory:idea "…"` plans the first epic.
