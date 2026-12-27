#!/usr/bin/env bash
# Runs the factory commit this repo pins (.factory-version, a commit of GuilhermeCampano/factory), installed once per
# commit into .factory-bin/<sha>/ (gitignored). Written by `factory init`; `factory update` keeps it current.
#   scripts/factory.sh                 the board (factory.json `port`, default http://localhost:4400)
#   scripts/factory.sh update [vX.Y.Z] move the pin to a release (default: the latest), with the Claude Code plugin
#   scripts/factory.sh validate        check factory.json and the artifacts, as CI does
#   scripts/factory.sh board --watch   the board in the terminal (also status, run, stop, answer, say, deploy)
#   scripts/factory.sh --help          every other command
# The factory plugin's bin/factory calls this script, so the /factory: skills run the pinned commit too.
# FACTORY_BIN=/path/to/factory/dist/server.js runs a local clone; FACTORY_REF=<sha|branch> another commit.
# `npm install`, not `npx github:…`: npm 10's npx fails on a git package that builds itself.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
if [[ -n "${FACTORY_BIN:-}" ]]; then exec node "$FACTORY_BIN" "$@"; fi
repo=https://github.com/GuilhermeCampano/factory
# `update` runs the release it moves to, so a new release brings its own update steps: find that release's commit.
if [[ "${1:-}" == update && -z "${FACTORY_REF:-}" ]]; then
  want="${2:-}"
  if [[ "$want" == --ref ]]; then
    sha="${3:-}"
  elif [[ -z "$want" || "$want" == -* ]]; then
    want="$(git ls-remote --tags --refs "$repo" 'v*' | sed 's|.*refs/tags/||' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)"
  fi
  if [[ "$want" != --ref ]]; then
    [[ "$want" == v* ]] || want="v$want"
    if [[ "$(printf '%s\n' v1.4.0 "$want" | sort -V | head -1)" != v1.4.0 ]]; then
      echo "factory update: $want has no update command (it came in v1.4.0); move .factory-version by hand." >&2
      exit 2
    fi
    sha="$(git ls-remote --tags "$repo" "refs/tags/$want" "refs/tags/$want^{}" | awk '{ s = $1 } /\^\{\}$/ { p = $1 } END { print (p ? p : s) }')"
  fi
  if [[ ! "${sha:-}" =~ ^[0-9a-f]{40}$ ]]; then
    echo "factory update: no release ${want:-} in $repo (see its releases page)." >&2
    exit 2
  fi
  FACTORY_REF="$sha" exec "$0" "$@"
fi
ref="${FACTORY_REF:-$(tr -d '[:space:]' < .factory-version)}"
dir="$root/.factory-bin/${ref//\//_}"
bin="$dir/node_modules/.bin/factory"
# One install at a time, and never half of one: a second run (the board and a `status` started together, or the
# Claude Code plugin's bin/factory) waits for the lock, and the install is built beside the final folder and renamed
# into place, so .factory-bin/<sha> is either complete or absent. A lock older than 10 minutes is from a killed run.
lock="$root/.factory-bin/.lock"
install() {
  mkdir -p "$root/.factory-bin"
  local waited=0
  until mkdir "$lock" 2>/dev/null; do
    if [[ -n "$(find "$lock" -maxdepth 0 -mmin +10 2>/dev/null)" ]]; then rmdir "$lock" 2>/dev/null || true; continue; fi
    (( waited++ == 0 )) && echo "Waiting for another run to install the factory…" >&2
    sleep 1
  done
  trap 'rm -rf "$lock" "${tmp:-}"' EXIT
  if [[ -x "$bin" && "$ref" =~ ^[0-9a-f]{40}$ ]]; then rm -rf "$lock"; trap - EXIT; return; fi # it did, while we waited
  echo "Installing the factory at ${ref}…" >&2
  tmp="$(mktemp -d "$root/.factory-bin/.install.XXXXXX")"
  (cd "$tmp" && echo '{"private":true}' > package.json \
    && npm install --no-audit --no-fund --loglevel=error "github:GuilhermeCampano/factory#$ref" >&2)
  rm -rf "$dir"
  mv "$tmp" "$dir"
  rm -rf "$lock"
  trap - EXIT
}
if [[ ! -x "$bin" || ! "$ref" =~ ^[0-9a-f]{40}$ ]]; then install; fi
exec "$bin" "$@"
