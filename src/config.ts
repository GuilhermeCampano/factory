// The repo the factory runs on: first-run setup (factory.json, .gitignore) and the config with its defaults:
// factory.json for the project, factory.local.json (gitignored) over it for this machine (src/localconfig.ts).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { Config } from './types.js';
import { configProblems } from './settings.js';
import { LOCAL_FILE, localKeysWarning, localProblems, mergeConfig } from './localconfig.js';
import { SKILLS_DIR, driftMessage, installSkills, skillsDrift } from './skills.js';

export const exec = promisify(execFile);
// The package root: agents/, plugin/ and public/ sit beside dist/, where this file is compiled to.
export const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = path.resolve(process.argv[2] || process.cwd());
export const PLUGIN = path.join(HERE, 'plugin'); // the factory's own skills, loaded into each agent session
export const PLAYWRIGHT = path.join(path.dirname(createRequire(import.meta.url).resolve('@playwright/mcp')), 'cli.js');
export const sh = async (cmd: string, args: string[], cwd = ROOT): Promise<string> =>
  (await exec(cmd, args, { cwd, maxBuffer: 64 << 20 })).stdout.trim();
export const readJson = <T>(f: string, fallback: T): T =>
  fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as T) : fallback;

// ---------- first run: factory.json, .gitignore, the skills ----------
export async function setUp() {
  const file = path.join(ROOT, 'factory.json');
  if (!fs.existsSync(file)) {
    const repo = await sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']).catch(() => {
      throw new Error(`${ROOT} is not a GitHub repo gh can see: run this inside a clone, after \`gh auth login\``);
    });
    const scripts = readJson<{ scripts?: Record<string, string> }>(path.join(ROOT, 'package.json'), {}).scripts || {};
    const has = (f: string) => fs.existsSync(path.join(ROOT, f));
    const head = await sh('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => 'origin/main');
    const cfg = {
      repo,
      base: head.replace(/^origin\//, ''),
      setup: has('pnpm-lock.yaml')
        ? 'pnpm install --frozen-lockfile'
        : has('yarn.lock')
          ? 'yarn install --frozen-lockfile'
          : has('package-lock.json')
            ? 'npm ci'
            : '',
      verify: ['typecheck', 'lint', 'test']
        .filter((k) => scripts[k])
        .map((k) => (k === 'test' ? 'npm test' : `npm run ${k}`)),
      devServer: scripts.dev ? 'npm run dev' : '',
    };
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
    console.log(`Wrote factory.json for ${repo}: check its verify commands, then commit it.`);
  }
  // The factory's state and this machine's settings never reach the repo.
  const ignore = path.join(ROOT, '.gitignore');
  let text = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  for (const [re, line] of [
    [/^\/?\.factory\/?$/m, '.factory/'],
    [/^\/?factory\.local\.json$/m, LOCAL_FILE],
  ] as const)
    if (!re.test(text)) {
      const add = `${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
      fs.appendFileSync(ignore, add);
      text += add;
    }
  // The factory's skills for a person's own Claude Code session: copied on the first run, never rewritten behind the
  // owner's back after that (a pin bump updates them with `factory skills`, and `factory validate` says when).
  if (!fs.existsSync(path.join(ROOT, SKILLS_DIR))) {
    installSkills(ROOT);
    console.log(`Copied the factory's skills to ${SKILLS_DIR}/ (/factory:idea, /factory:status, ...): commit it.`);
  } else {
    const drift = skillsDrift(ROOT);
    if (drift) console.warn(driftMessage(drift));
  }
}
await setUp();

export const CONFIG_FILE = path.join(ROOT, 'factory.json');
export const LOCAL_CONFIG_FILE = path.join(ROOT, LOCAL_FILE);
/** factory.json and factory.local.json as they are on disk; a missing file reads as empty. */
export const readConfigFiles = () => ({
  project: readJson<Record<string, unknown>>(CONFIG_FILE, {}),
  local: readJson<Record<string, unknown>>(LOCAL_CONFIG_FILE, {}),
});
/** What the factory runs on: factory.local.json over factory.json. */
const readMerged = () => {
  const { project, local } = readConfigFiles();
  return mergeConfig(project, local) as Partial<Config>;
};
/** What each field is when neither file sets it. */
export const CONFIG_DEFAULTS: Config = {
  repo: '',
  base: 'main',
  setup: '',
  verify: [],
  devServer: '',
  inboxLabel: '',
  permissionMode: 'auto',
  maxFixRounds: 2,
  dailyBudgetUsd: null,
  cardBudgetUsd: null,
  maxInFlight: null,
  highImpact: 'data writes, sync, auth, permissions, quotas or limits, money, infra, public API contracts',
  port: 4400,
  agentEnv: [],
  owners: [],
};
export const cfg: Config = { ...CONFIG_DEFAULTS, ...readMerged() };
// A field the schema refuses is named at start; the board's Settings won't save until it is fixed. So is a machine
// setting factory.json still holds: it works, but belongs in factory.local.json.
{
  const { project, local } = readConfigFiles();
  for (const p of [...configProblems(project), ...localProblems(local), localKeysWarning(project)].filter(Boolean))
    console.warn(p);
}
/** Writes factory.json (or factory.local.json) whole: a temporary file renamed into place, so a crash never leaves half a file. */
export function writeConfig(file: Record<string, unknown>, to = CONFIG_FILE) {
  const tmp = `${to}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n');
  fs.renameSync(tmp, to);
}
/** Reads the budgets again from both files, so a raised cap counts without a restart (answering a budget stop). */
export function reloadBudgets() {
  const f = readMerged();
  cfg.dailyBudgetUsd = f.dailyBudgetUsd ?? null;
  cfg.cardBudgetUsd = f.cardBudgetUsd ?? null;
}
/** Reads `handoff` again from factory.json, so `handoff.ci` added while a card waits counts on "retry". */
export function reloadHandoff() {
  const f = readJson<Partial<Config>>(path.join(ROOT, 'factory.json'), {});
  cfg.handoff = f.handoff;
}
// Only these people can answer a stop from GitHub; anyone can comment on a public issue.
if (!cfg.owners.length) cfg.owners = [cfg.repo.split('/')[0] ?? ''].filter(Boolean);
if (process.env.FACTORY_PORT) cfg.port = Number(process.env.FACTORY_PORT);
export const DATA = path.join(ROOT, '.factory');
fs.mkdirSync(path.join(DATA, 'log'), { recursive: true });
