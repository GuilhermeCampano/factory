// The factory's skills in a plain Claude Code session (`factory skills`). The board's agents load the plugin from the
// factory package itself; a person working in the repo needs it there too, so /factory:idea, /factory:status and the
// rest work without `--plugin-dir`. The plugin is copied into the repo's `.claude/skills/factory/`, the folder Claude
// Code loads a repository's plugins from (a skills-directory plugin: a folder with a `.claude-plugin/plugin.json`), so
// it is committed, reaches everyone who clones the repo, needs no marketplace or install, and is exactly the version
// the repo pins. `factory validate` fails while the copy differs from the pinned factory's plugin, so a pin bump
// carries the skills with it. Pure apart from the files it reads and writes under the root it is given.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the copy lives in a repo, relative to its root. */
export const SKILLS_DIR = '.claude/skills/factory';
/** The factory's own plugin: plugin/ beside dist/, where this file is compiled to. */
export const PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');

const README = `# The software factory's skills

Copied from the factory's \`plugin/\` by \`factory skills\`, at the factory version this repo pins. Claude Code
loads this folder as the \`factory\` plugin (/factory:idea, /factory:status, ...) once you trust the repo's folder.

Do not edit it here: change the skills in the factory repo. After you move the pin, run \`factory skills\` and commit
this folder; \`factory validate\` fails while it differs from the pinned factory's plugin.
`;

/** Every file the copy should hold, by path relative to the copy (forward slashes), with its bytes. */
export function expectedFiles(pluginDir = PLUGIN_DIR): Map<string, Buffer> {
  const files = readTree(pluginDir);
  files.set('README.md', Buffer.from(README));
  return files;
}

function readTree(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  if (!fs.existsSync(dir)) return out;
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.set(r, fs.readFileSync(path.join(dir, r)));
    }
  };
  walk('');
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

export type Drift = { missing: string[]; changed: string[]; extra: string[] };

/** How the repo's copy differs from the factory's plugin; null when it is the same, or when there is no copy. */
export function skillsDrift(root: string, pluginDir = PLUGIN_DIR): Drift | null {
  const dir = path.join(root, SKILLS_DIR);
  if (!fs.existsSync(dir)) return null;
  const want = expectedFiles(pluginDir);
  const have = readTree(dir);
  const drift: Drift = {
    missing: [...want.keys()].filter((f) => !have.has(f)),
    changed: [...want].filter(([f, b]) => have.has(f) && !b.equals(have.get(f) as Buffer)).map(([f]) => f),
    extra: [...have.keys()].filter((f) => !want.has(f)),
  };
  return drift.missing.length || drift.changed.length || drift.extra.length ? drift : null;
}

/** One line on a drift, naming the files. */
export function driftMessage(d: Drift): string {
  const parts = [
    d.changed.length && `${d.changed.join(', ')} changed`,
    d.missing.length && `${d.missing.join(', ')} missing`,
    d.extra.length && `${d.extra.join(', ')} not in the factory's plugin`,
  ].filter(Boolean);
  return `${SKILLS_DIR} is not the pinned factory's plugin (${parts.join('; ')}): run \`factory skills\` and commit it.`;
}

/**
 * Puts the factory's plugin in the repo, replacing an older copy. Idempotent: an up-to-date copy is left alone.
 * The new copy is written beside the old one and swapped in, so a failure never leaves half a plugin.
 */
export function installSkills(root: string, pluginDir = PLUGIN_DIR): 'installed' | 'updated' | 'unchanged' {
  const dir = path.join(root, SKILLS_DIR);
  const existed = fs.existsSync(dir);
  if (existed && !skillsDrift(root, pluginDir)) return 'unchanged';
  const files = expectedFiles(pluginDir);
  if (!files.has('.claude-plugin/plugin.json')) throw new Error(`${pluginDir} is not a plugin (no .claude-plugin)`);
  const tmp = `${dir}.${String(process.pid)}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [rel, bytes] of files) {
    const file = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    // bin/ holds the commands the skills run; Claude Code puts it on the Bash tool's PATH.
    if (rel.startsWith('bin/')) fs.chmodSync(file, 0o755);
  }
  const old = `${dir}.${String(process.pid)}.old`;
  if (existed) fs.renameSync(dir, old);
  fs.renameSync(tmp, dir);
  fs.rmSync(old, { recursive: true, force: true });
  return existed ? 'updated' : 'installed';
}

const USAGE = `Usage: factory skills [--check]
  Copies the factory's skills into ${SKILLS_DIR}/, so /factory:idea, /factory:status and the rest work in a
  plain Claude Code session in this repo. Run it again after you move the factory pin, then commit the folder.
  --check  only says whether the copy matches this factory's plugin (exit 1 when it does not)`;

/** The command, as a function: the lines it prints and its exit code. */
export function skillsCli(
  argv: string[],
  root: string,
  pluginDir = PLUGIN_DIR,
): { out: string[]; err: string[]; code: number } {
  if (argv.includes('--help') || argv.includes('-h')) return { out: [USAGE], err: [], code: 0 };
  const unknown = argv.filter((a) => a !== '--check');
  if (unknown.length) return { out: [], err: [`factory skills: unknown option ${unknown.join(', ')}`, USAGE], code: 2 };
  if (argv.includes('--check')) {
    if (!fs.existsSync(path.join(root, SKILLS_DIR)))
      return { out: [], err: [`${SKILLS_DIR} is not there: run \`factory skills\`.`], code: 1 };
    const d = skillsDrift(root, pluginDir);
    return d
      ? { out: [], err: [driftMessage(d)], code: 1 }
      : { out: [`${SKILLS_DIR} matches this factory's plugin.`], err: [], code: 0 };
  }
  const done = installSkills(root, pluginDir);
  const lines = {
    installed: `Copied the factory's skills to ${SKILLS_DIR}/: commit it. Claude Code loads it as /factory:… once you trust this folder.`,
    updated: `Updated ${SKILLS_DIR}/ to this factory's skills: commit it.`,
    unchanged: `${SKILLS_DIR}/ already matches this factory's skills.`,
  };
  return { out: [lines[done]], err: [], code: 0 };
}
