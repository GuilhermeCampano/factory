// Installing and updating the factory in a repo, in one command each.
// `factory init [vX.Y.Z]` pins a release: `.factory-version`, `scripts/factory.sh` (templates/factory.sh, which runs
// the pinned commit), `.factory-bin/` in .gitignore, and the Claude Code plugin wired in `.claude/settings.json`.
// `factory update [vX.Y.Z]` moves the pin to a release (default: the latest) and brings everything that follows it:
// the settings' ref, this machine's installed plugin (Claude Code caches it per commit and keeps an old copy, #248),
// the wrapper when `init` wrote it, and `validate`. scripts/factory.sh runs `update` from the release it moves to, so
// each release brings its own steps. Releases are the repo's `vX.Y.Z` tags, read with `git ls-remote` (no GitHub
// token needed). Pure apart from the files under root and the commands it runs through `deps`.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  FACTORY_REPO,
  PIN_FILE,
  PLUGIN_ID,
  SETTINGS_FILE,
  installSkills,
  installedCommit,
  pinnedRef,
} from './skills.js';
import { validate } from './validate.js';

export const REPO_URL = `https://github.com/${FACTORY_REPO}`;
export const WRAPPER = 'scripts/factory.sh';
/** The line that marks a wrapper `factory init` wrote: `update` replaces only such a file. */
export const WRAPPER_MARK = 'Written by `factory init`';

export type Release = { tag: string; sha: string };
export type Ran = { code: number; out: string; err: string };
export type Deps = {
  /** `git ls-remote --tags` of the factory repo. */
  lsRemote: () => string;
  /** Runs a command (the `claude` CLI); code 127 when it is not installed. */
  run: (cmd: string, args: string[], cwd: string) => Ran;
  /** The wrapper this release ships. */
  template: () => string;
  /** Where Claude Code records its installs (installed_plugins.json). */
  pluginsFile?: string;
};

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
const newer = (a: string, b: string) => {
  const x = SEMVER.exec(a)?.slice(1).map(Number) ?? [];
  const y = SEMVER.exec(b)?.slice(1).map(Number) ?? [];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/** The releases in `git ls-remote --tags` output, each at its commit (an annotated tag's peeled `^{}` line wins). */
export function parseTags(text: string): Release[] {
  const at = new Map<string, string>();
  const peeled = new Set<string>();
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{40})\s+refs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/.exec(line.trim());
    if (!m?.[1] || !m[2]) continue;
    if (m[3]) {
      at.set(m[2], m[1]);
      peeled.add(m[2]);
    } else if (!peeled.has(m[2])) at.set(m[2], m[1]);
  }
  return [...at].map(([tag, sha]) => ({ tag, sha })).sort((a, b) => (newer(a.tag, b.tag) ? -1 : 1));
}

/** The release asked for (`1.4.0` or `v1.4.0`), or the latest; null when there is none. */
export function pickRelease(releases: Release[], want?: string): Release | null {
  if (!want) return releases[0] ?? null;
  const tag = want.startsWith('v') ? want : `v${want}`;
  return releases.find((r) => r.tag === tag) ?? null;
}

/** The release a commit is, for messages; the short sha when it is none. */
const nameOf = (releases: Release[], sha: string | null) =>
  sha ? (releases.find((r) => r.sha === sha)?.tag ?? sha.slice(0, 7)) : 'nothing';

export const realDeps = (packageRoot: string): Deps => ({
  lsRemote: () => {
    const r = spawnSync('git', ['ls-remote', '--tags', REPO_URL], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`could not read the releases of ${REPO_URL}: ${r.stderr.trim()}`);
    return r.stdout;
  },
  run: (cmd, args, cwd) => {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
    const missing = r.error !== undefined && 'code' in r.error && r.error.code === 'ENOENT';
    return { code: missing ? 127 : (r.status ?? 1), out: r.stdout, err: r.stderr };
  },
  template: () => fs.readFileSync(path.join(packageRoot, 'templates', 'factory.sh'), 'utf8'),
});

function writeAtomic(file: string, text: string, mode?: number) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, text, mode === undefined ? {} : { mode });
  fs.renameSync(tmp, file);
}

/** Adds `.factory-bin/` (the installed commits) to .gitignore when it is missing; true when it added it. */
function ignoreBin(root: string): boolean {
  const file = path.join(root, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (/^\/?\.factory-bin\/?$/m.test(text)) return false;
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}.factory-bin/\n`);
  return true;
}

/**
 * Brings this machine's Claude Code plugin to `sha`: registers the marketplace at that commit and updates the plugin;
 * a copy that stays behind (#248) is reinstalled, keeping its data. The `claude` CLI rewrites the settings' key order,
 * so the settings file is put back byte for byte afterwards. Lines to print; none when `claude` is not installed.
 */
function bringPlugin(root: string, sha: string, deps: Deps): string[] {
  const file = path.join(root, SETTINGS_FILE);
  const before = fs.readFileSync(file, 'utf8');
  const claude = (...args: string[]) => deps.run('claude', ['plugin', ...args], root);
  try {
    const added = claude('marketplace', 'add', `${FACTORY_REPO}#${sha}`, '--scope', 'project');
    if (added.code === 127)
      return [
        `Claude Code is not installed here: once it is, run \`claude plugin install ${PLUGIN_ID} --scope project\`.`,
      ];
    claude('update', PLUGIN_ID, '--scope', 'project');
    if (installedCommit(root, deps.pluginsFile) !== sha) {
      claude('uninstall', PLUGIN_ID, '--scope', 'project', '--keep-data');
      claude('install', PLUGIN_ID, '--scope', 'project');
    }
  } finally {
    if (fs.readFileSync(file, 'utf8') !== before) writeAtomic(file, before);
  }
  const have = installedCommit(root, deps.pluginsFile);
  return have === sha
    ? [`Claude Code here has the factory plugin at ${sha.slice(0, 7)}.`]
    : [
        `Claude Code here still has the factory plugin at ${have ? have.slice(0, 7) : 'no commit'}: run \`claude plugin install ${PLUGIN_ID} --scope project\`, then /reload-plugins.`,
      ];
}

/** The wrapper, written when missing and replaced when `init` wrote it and this release ships another. */
function writeWrapper(root: string, deps: Deps): 'written' | 'updated' | 'kept' | 'same' {
  const file = path.join(root, WRAPPER);
  const want = deps.template();
  if (!fs.existsSync(file)) {
    writeAtomic(file, want, 0o755);
    return 'written';
  }
  const have = fs.readFileSync(file, 'utf8');
  if (have === want) return 'same';
  if (!have.includes(WRAPPER_MARK)) return 'kept';
  writeAtomic(file, want, 0o755);
  return 'updated';
}

type Out = { out: string[]; err: string[]; code: number };

function releasesOr(deps: Deps): Release[] | Out {
  try {
    return parseTags(deps.lsRemote());
  } catch (e) {
    return { out: [], err: [`factory: ${(e as Error).message}`], code: 2 };
  }
}

function pinTo(root: string, release: Release, deps: Deps, plugin: boolean): string[] {
  const lines: string[] = [];
  writeAtomic(path.join(root, PIN_FILE), `${release.sha}\n`);
  installSkills(root, release.sha);
  if (ignoreBin(root)) lines.push('Added .factory-bin/ to .gitignore.');
  const wrapper = writeWrapper(root, deps);
  if (wrapper === 'written') lines.push(`Wrote ${WRAPPER}, which runs the pinned commit.`);
  if (wrapper === 'updated') lines.push(`Updated ${WRAPPER} to this release's.`);
  if (wrapper === 'kept')
    lines.push(`Kept your own ${WRAPPER}; this release's is templates/factory.sh in the factory.`);
  if (plugin) lines.push(...bringPlugin(root, release.sha, deps));
  return lines;
}

const INIT_USAGE = `Usage: factory init [vX.Y.Z] [--no-plugin]
  Pins the factory in this repo: ${PIN_FILE} (the release's commit), ${WRAPPER} (runs that commit), the Claude Code
  plugin in ${SETTINGS_FILE}, and factory.json on the board's first run. Default: this factory's own release.
  --no-plugin  leave this machine's Claude Code alone (the settings are still wired)`;

/** `factory init`: the lines it prints and its exit code. */
export function initCli(argv: string[], root: string, deps: Deps, ownVersion: string): Out {
  if (argv.includes('--help') || argv.includes('-h')) return { out: [INIT_USAGE], err: [], code: 0 };
  const want = argv.find((a) => !a.startsWith('-'));
  const releases = releasesOr(deps);
  if (!Array.isArray(releases)) return releases;
  const release = pickRelease(releases, want ?? `v${ownVersion}`) ?? (want ? null : pickRelease(releases));
  if (!release) return { out: [], err: [`factory init: no release ${want ?? ''} in ${REPO_URL}.`], code: 2 };
  const was = pinnedRef(root);
  if (was && was !== release.sha)
    return {
      out: [],
      err: [`factory init: this repo already pins ${nameOf(releases, was)}: use \`${WRAPPER} update\` to move it.`],
      code: 2,
    };
  const lines = [`Pinned the factory at ${release.tag} (${release.sha.slice(0, 7)}).`];
  lines.push(...pinTo(root, release, deps, !argv.includes('--no-plugin')));
  lines.push(
    `Next: check factory.json's commands, commit it with ${PIN_FILE}, ${WRAPPER}, ${SETTINGS_FILE} and .gitignore, then \`${WRAPPER}\` starts the board. In Claude Code, /reload-plugins for /factory:idea and the rest.`,
  );
  return { out: lines, err: [], code: 0 };
}

const UPDATE_USAGE = `Usage: factory update [vX.Y.Z | --ref <sha>] [--check] [--no-plugin]
  Moves the pin (${PIN_FILE}) to a release, the latest by default, with everything that follows it: the plugin's ref
  in ${SETTINGS_FILE}, this machine's Claude Code plugin, ${WRAPPER} when \`factory init\` wrote it, and validate.
  Run it as \`${WRAPPER} update\`, which runs the new release's own update.
  --check      only says whether a newer release is out (exit 1 when one is)
  --ref <sha>  a commit that is not a release
  --no-plugin  leave this machine's Claude Code alone (the settings are still wired)`;

/** `factory update`: the lines it prints and its exit code. */
export function updateCli(argv: string[], root: string, deps: Deps): Out {
  if (argv.includes('--help') || argv.includes('-h')) return { out: [UPDATE_USAGE], err: [], code: 0 };
  const r = argv.indexOf('--ref');
  const ref = r >= 0 ? argv[r + 1] : undefined;
  if (r >= 0 && !/^[0-9a-f]{40}$/.test(ref ?? ''))
    return { out: [], err: ['factory update: --ref needs a full 40-character commit sha.', UPDATE_USAGE], code: 2 };
  const want = argv.find((a, i) => !a.startsWith('-') && !(r >= 0 && i === r + 1));
  const releases = releasesOr(deps);
  if (!Array.isArray(releases)) return releases;
  const pin = pinnedRef(root);
  if (argv.includes('--check')) {
    const latest = pickRelease(releases);
    if (!latest) return { out: [`No release in ${REPO_URL} yet.`], err: [], code: 0 };
    return latest.sha === pin || !pin
      ? {
          out: [pin ? `${nameOf(releases, pin)} is the latest release.` : `Latest release: ${latest.tag}.`],
          err: [],
          code: 0,
        }
      : {
          out: [`${latest.tag} is out; this repo pins ${nameOf(releases, pin)}. Run \`${WRAPPER} update\`.`],
          err: [],
          code: 1,
        };
  }
  const release = ref ? { tag: nameOf(releases, ref), sha: ref } : pickRelease(releases, want);
  if (!release) return { out: [], err: [`factory update: no release ${want ?? ''} in ${REPO_URL}.`], code: 2 };
  const tracked = [PIN_FILE, SETTINGS_FILE, WRAPPER, '.gitignore'];
  const read = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '');
  const before = tracked.map(read);
  const lines = [
    pin === release.sha
      ? `The pin is already ${release.tag}; checking what follows it.`
      : `Moved the pin from ${nameOf(releases, pin)} to ${release.tag} (${release.sha.slice(0, 7)}).`,
  ];
  lines.push(...pinTo(root, release, deps, !argv.includes('--no-plugin')));
  const changed = tracked.filter((f, i) => read(f) !== before[i]);
  const checked = validate([], root);
  lines.push(...checked.out);
  lines.push(
    changed.length
      ? `Next: commit ${changed.join(', ')}, then /reload-plugins in Claude Code and restart the board.`
      : 'Nothing to commit. If the board or Claude Code was already open, /reload-plugins and restart the board.',
  );
  return { out: lines, err: checked.err, code: checked.code };
}
