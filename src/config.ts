// The repo the factory runs on: first-run setup (factory.json, .gitignore) and the config with its defaults.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { Config } from './types.js';
import { configProblems } from './settings.js';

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

// ---------- first run: factory.json, .gitignore ----------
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
      dailyBudgetUsd: null,
      cardBudgetUsd: null,
    };
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
    console.log(`Wrote factory.json for ${repo}: check its verify commands, then commit it.`);
  }
  const ignore = path.join(ROOT, '.gitignore');
  const text = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (!/^\/?\.factory\/?$/m.test(text))
    fs.appendFileSync(ignore, `${text && !text.endsWith('\n') ? '\n' : ''}.factory/\n`);
}
await setUp();

export const CONFIG_FILE = path.join(ROOT, 'factory.json');
/** What each field is when factory.json leaves it out. */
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
export const cfg: Config = { ...CONFIG_DEFAULTS, ...readJson<Partial<Config>>(CONFIG_FILE, {}) };
// A field the schema refuses is named at start; the board's Settings won't save until it is fixed.
for (const p of configProblems(readJson<unknown>(CONFIG_FILE, {}))) console.warn(p);
/** Writes factory.json whole: a temporary file renamed into place, so a crash never leaves half a file. */
export function writeConfig(file: Record<string, unknown>) {
  const tmp = `${CONFIG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n');
  fs.renameSync(tmp, CONFIG_FILE);
}
/** Reads the budgets again from factory.json, so a raised cap counts without a restart (answering a budget stop). */
export function reloadBudgets() {
  const f = readJson<Partial<Config>>(path.join(ROOT, 'factory.json'), {});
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
