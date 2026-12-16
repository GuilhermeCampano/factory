// The factory's skills in a plain Claude Code session (`factory skills`). The board's agents load the plugin from the
// factory package itself; a person working in the repo gets it from the factory repo, which is a Claude Code plugin
// marketplace (`.claude-plugin/marketplace.json`, the plugin in `plugin/`). `factory skills` wires the repo's
// `.claude/settings.json` to it at the commit the repo pins (`.factory-version`): `extraKnownMarketplaces` names the
// factory repo at that `ref`, `enabledPlugins` turns the plugin on. Claude Code registers the marketplace once the
// folder is trusted and re-fetches it when the ref changes, so a pin bump moves the skills with the factory.
// `factory validate` fails while the two commits disagree. Pure apart from the files it reads and writes under root.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MARKETPLACE = 'software-factory';
export const FACTORY_REPO = 'GuilhermeCampano/factory';
export const PLUGIN_ID = `factory@${MARKETPLACE}`;
export const SETTINGS_FILE = '.claude/settings.json';
export const PIN_FILE = '.factory-version';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const SHA = /^[0-9a-f]{40}$/;

/** The commit the repo pins, from `.factory-version`; null when there is no pin file. */
export function pinnedRef(root: string): string | null {
  const file = path.join(root, PIN_FILE);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
}

/** The settings with the factory's marketplace at `ref` and its plugin on; every other key kept as it was. */
export function wireSettings(settings: Json, ref: string): Json {
  return {
    ...settings,
    extraKnownMarketplaces: {
      ...obj(settings.extraKnownMarketplaces),
      [MARKETPLACE]: { source: { source: 'github', repo: FACTORY_REPO, ref } },
    },
    enabledPlugins: { ...obj(settings.enabledPlugins), [PLUGIN_ID]: true },
  };
}

/** What the settings say about the factory's skills: the ref they pin, and whether the plugin is on. */
export function wiredRef(settings: Json): { ref: string | null; enabled: boolean } | null {
  const entry = obj(obj(settings.extraKnownMarketplaces)[MARKETPLACE]);
  if (!Object.keys(entry).length) return null;
  const source = obj(entry.source);
  return {
    ref:
      source.source === 'github' && source.repo === FACTORY_REPO && typeof source.ref === 'string' ? source.ref : null,
    enabled: obj(settings.enabledPlugins)[PLUGIN_ID] === true,
  };
}

function readSettings(root: string): Json {
  const file = path.join(root, SETTINGS_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    return obj(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    throw new Error(`${SETTINGS_FILE} is not JSON: ${(e as Error).message}`, { cause: e });
  }
}

/** One line on what is wrong with the wiring, for `factory validate` and the board's start; empty when it is right. */
export function skillsProblem(root: string): string {
  const pin = pinnedRef(root);
  const wired = wiredRef(readSettings(root));
  if (!wired) return '';
  const fix = 'run `factory skills` and commit it';
  if (!wired.ref)
    return `${SETTINGS_FILE} lists the "${MARKETPLACE}" marketplace but not as ${FACTORY_REPO} at a commit: ${fix}.`;
  if (!wired.enabled) return `${SETTINGS_FILE} does not turn on ${PLUGIN_ID}: ${fix}.`;
  if (pin && wired.ref !== pin)
    return `${SETTINGS_FILE} loads the factory's skills at ${wired.ref.slice(0, 7)}, but ${PIN_FILE} pins ${pin.slice(0, 7)}: ${fix}.`;
  return '';
}

/** Where Claude Code records the plugins it installed on this machine. */
export function pluginsFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins', 'installed_plugins.json');
}

/**
 * The steps that bring a stale copy up to the pin. plugin.json has no version, so Claude Code versions the plugin by
 * its commit and `claude plugin update` sees a new pin as a new version (#248). A copy installed while plugin.json said
 * 0.1.0 may still answer "already at the latest version": then reinstall it.
 */
export const UPDATE = `claude plugin update ${PLUGIN_ID}, then /reload-plugins (if it says the copy is current: claude plugin uninstall ${PLUGIN_ID} --scope project --keep-data && claude plugin install ${PLUGIN_ID} --scope project, then check ${SETTINGS_FILE} out again, since both rewrite its key order)`;

/** The factory commit Claude Code installed for this repo (its project install, else the user's); null when none. */
export function installedCommit(root: string, file = pluginsFile()): string | null {
  let entries: unknown;
  try {
    entries = obj(obj(JSON.parse(fs.readFileSync(file, 'utf8'))).plugins)[PLUGIN_ID];
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  const all = entries.map(obj);
  const here = path.resolve(root);
  const mine =
    all.find((e) => (e.scope === 'project' || e.scope === 'local') && e.projectPath === here) ??
    all.find((e) => e.scope === 'user');
  return typeof mine?.gitCommitSha === 'string' ? mine.gitCommitSha : null;
}

/** The note for a machine whose installed plugin is not the pinned commit (#248); empty when it is, or when none. */
export function staleNote(root: string, file = pluginsFile()): string {
  const pin = pinnedRef(root);
  const have = installedCommit(root, file);
  if (!pin || !have || have === pin) return '';
  return `Claude Code here runs the factory's skills at ${have.slice(0, 7)}, not the pinned ${pin.slice(0, 7)}. Update it: ${UPDATE}.`;
}

/** The note for a repo that pins the factory but has not wired its skills; empty otherwise. */
export function skillsNote(root: string): string {
  if (!pinnedRef(root) || wiredRef(readSettings(root))) return '';
  return `${SETTINGS_FILE} does not load the factory's skills: run \`factory skills\` and commit it, so /factory:idea and the rest work in Claude Code here.`;
}

/** Wires the settings to `ref`. Idempotent: settings already right are left alone, byte for byte. */
export function installSkills(root: string, ref: string): 'installed' | 'updated' | 'unchanged' {
  if (!SHA.test(ref)) throw new Error(`"${ref}" is not a full commit sha of ${FACTORY_REPO}`);
  const before = readSettings(root);
  const was = wiredRef(before);
  if (was?.ref === ref && was.enabled) return 'unchanged';
  const file = path.join(root, SETTINGS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(wireSettings(before, ref), null, 2) + '\n');
  fs.renameSync(tmp, file);
  return was ? 'updated' : 'installed';
}

const USAGE = `Usage: factory skills [--ref <sha>] [--check]
  Wires ${SETTINGS_FILE} to load the factory's skills (/factory:idea, /factory:status, ...) from ${FACTORY_REPO}
  at the commit this repo pins (${PIN_FILE}), so they work in a plain Claude Code session here. Run it again after
  you move the pin, then commit the file.
  --ref <sha>  the factory commit to load, for a repo without ${PIN_FILE}
  --check      only says whether the settings load the pinned commit (exit 1 when they do not)`;

/** The command, as a function: the lines it prints and its exit code. */
export function skillsCli(argv: string[], root: string): { out: string[]; err: string[]; code: number } {
  if (argv.includes('--help') || argv.includes('-h')) return { out: [USAGE], err: [], code: 0 };
  const i = argv.indexOf('--ref');
  const given = i >= 0 ? argv[i + 1] : undefined;
  const rest = argv.filter((a, k) => a !== '--check' && !(i >= 0 && (k === i || k === i + 1)));
  if (rest.length || (i >= 0 && !given))
    return { out: [], err: [`factory skills: unknown option ${rest.join(', ') || '--ref'}`, USAGE], code: 2 };
  try {
    if (argv.includes('--check')) {
      const problem = skillsProblem(root) || skillsNote(root);
      if (!problem && !wiredRef(readSettings(root)))
        return {
          out: [],
          err: [`${SETTINGS_FILE} does not load the factory's skills: run \`factory skills\`.`],
          code: 1,
        };
      return problem
        ? { out: [], err: [problem], code: 1 }
        : { out: [`${SETTINGS_FILE} loads the factory's skills at the pinned commit.`], err: [], code: 0 };
    }
    const ref = given ?? pinnedRef(root);
    if (!ref)
      return {
        out: [],
        err: [`factory skills: no ${PIN_FILE} here: pin a factory commit in it, or give one with --ref <sha>.`],
        code: 2,
      };
    const done = installSkills(root, ref);
    const at = `${FACTORY_REPO} at ${ref.slice(0, 7)}`;
    const lines = {
      installed: `${SETTINGS_FILE} now loads the factory's skills from ${at}: commit it. In Claude Code, trust the folder, then /reload-plugins once (or start a new session) for /factory:….`,
      updated: `${SETTINGS_FILE} now loads the factory's skills from ${at}: commit it. Claude Code fetches that commit at its next start; then ${UPDATE}.`,
      unchanged: `${SETTINGS_FILE} already loads the factory's skills from ${at}.`,
    };
    return { out: [lines[done]], err: [], code: 0 };
  } catch (e) {
    return { out: [], err: [`factory skills: ${(e as Error).message}`], code: 2 };
  }
}
