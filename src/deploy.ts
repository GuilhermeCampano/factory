// The pure half of deploys (OPS-02, src/deployer.ts runs them): the targets factory.json lists, what each environment
// ships next, and the steps a deploy takes. No config, git or GitHub here, so the tests import it directly.
//
// A target is one thing you ship, like an API or a website. It runs a command, or starts a GitHub Actions workflow,
// once per environment. Environments are an ordered list of names: the first gets the base branch's head, each later
// one what the one before runs. There is no automatic deploy: every environment waits for the owner's click, and a
// target with only `production` asks every time.
import { matches } from './checks.js';

export interface Target {
  /** From the name when unset: lower-case, dashes. */
  id: string;
  name: string;
  kind: 'command' | 'workflow';
  /** One step per line, run in a clean copy of the commit being shipped. {env} and {sha} are filled in. */
  command?: string;
  /** The workflow's file under .github/workflows, started with workflow_dispatch on `ref`. */
  workflow?: string;
  /** The workflow's inputs; {env} and {sha} are filled in. */
  inputs?: Record<string, string>;
  /** Only commits touching these globs count as shipping to this target. Empty: every commit. */
  paths: string[];
  /** In the order they deploy. */
  envs: string[];
  /** A target that ships after another (Saolora: Web after API): the confirm box warns while that one has work waiting. */
  after?: string;
}
export interface DeployConfig {
  targets?: unknown[];
  /** Files that change a database: the confirm box calls them out. Default: DEFAULT_MIGRATIONS. */
  migrations?: string[];
}
export const DEFAULT_MIGRATIONS = ['**/migrations/**', '**/migrate/**', '**/*.sql', '**/schema.prisma'];

export interface Step {
  name: string;
  run?: string;
  status: 'todo' | 'now' | 'ok' | 'no';
  start?: number;
  ms?: number;
}
/** A commit that ships, with the card it came from when its PR is one the factory built. */
export interface Shipping {
  sha: string;
  subject: string;
  at: number;
  pr: number | null;
  n: number | null;
  code: string;
  title: string;
}
export interface Deploy {
  id: string;
  target: string;
  targetName: string;
  env: string;
  sha: string;
  /** What the environment ran before, as far as the factory knows. */
  prevSha: string | null;
  by: 'you';
  at: number;
  end: number | null;
  status: 'running' | 'ok' | 'failed';
  reason: string;
  steps: Step[];
  /** What the confirm box listed: the cards and migrations this deploy ships. */
  ships: Shipping[];
  migrations: string[];
  runUrl?: string;
  jobs?: { name: string; status: Step['status'] }[];
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export const short = (sha: string | null | undefined) => (sha ?? '').slice(0, 7);
export const envKey = (target: string, env: string) => `${target}/${env}`;
/** Fills in {env} and {sha}. */
export const sub = (s: string, env: string, sha = '') => s.replaceAll('{env}', env).replaceAll('{sha}', sha);

/** Checks targets as factory.json writes them. Errors are keyed by field, e.g. `0.command`, for the board's editor. */
export function checkTargets(list: unknown): { errors: Record<string, string>; targets: Target[] } {
  const errors: Record<string, string> = {},
    targets: Target[] = [];
  if (list === undefined) return { errors, targets };
  if (!Array.isArray(list)) return { errors: { '': 'A list of targets.' }, targets };
  const ids = new Set<string>();
  list.forEach((raw: unknown, i) => {
    const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const e = (f: string, m: string) => (errors[`${i}.${f}`] = m);
    const name = str(t.name);
    if (!name) e('name', 'Give the target a name, like API or Web.');
    let id = slug(str(t.id) || name) || `target-${i + 1}`;
    while (ids.has(id)) id += '-2';
    ids.add(id);
    const kind = t.kind === 'workflow' ? 'workflow' : 'command';
    const command = str(t.command),
      workflow = str(t.workflow);
    if (kind === 'command' && !command) e('command', 'Add the command that deploys, or make it a GitHub workflow.');
    if (kind === 'workflow' && !/^[\w./-]+\.ya?ml$/.test(workflow))
      e('workflow', 'The workflow’s file name in .github/workflows, like deploy.yml.');
    const inputs: Record<string, string> = {};
    if (t.inputs && typeof t.inputs === 'object' && !Array.isArray(t.inputs))
      for (const [k, v] of Object.entries(t.inputs)) if (typeof v === 'string') inputs[k] = v;
    const envs = (Array.isArray(t.envs) ? t.envs : []).map(str);
    if (!envs.length) e('envs', 'Add at least one environment, like production.');
    const seen = new Set<string>();
    envs.forEach((x, j) => {
      if (!x) e(`envs.${j}`, 'Name the environment.');
      else if (seen.has(x.toLowerCase())) e(`envs.${j}`, 'Two environments have this name.');
      seen.add(x.toLowerCase());
    });
    // A workflow deploys its ref's head: a later environment must be told which commit the one before runs.
    if (kind === 'workflow' && envs.length > 1 && !Object.values(inputs).some((v) => v.includes('{sha}')))
      e(
        'inputs',
        'With more than one environment, give the workflow an input with {sha}: later ones ship what the one before runs.',
      );
    const paths = (Array.isArray(t.paths) ? t.paths : []).map(str).filter(Boolean);
    const after = str(t.after);
    targets.push({
      id,
      name,
      kind,
      ...(kind === 'command' ? { command } : { workflow, inputs }),
      paths,
      envs,
      ...(after ? { after: slug(after) } : {}),
    });
  });
  targets.forEach((t, i) => {
    if (t.after && (t.after === t.id || !targets.some((x) => x.id === t.after)))
      errors[`${i}.after`] = 'Name another target, by its id.';
  });
  return { errors, targets };
}

/** The steps of a deploy, before it starts. */
export function stepsFor(t: Target, env: string, sha: string): Step[] {
  const steps: Omit<Step, 'status'>[] = [];
  if (t.kind === 'command') {
    steps.push({ name: `Check out ${short(sha)}` });
    for (const line of (t.command ?? '')
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean))
      steps.push({ name: sub(line, env, sha), run: sub(line, env, sha) });
  } else steps.push({ name: `Start ${t.workflow ?? ''}` }, { name: 'Wait for the workflow run' });
  return steps.map((s) => ({ ...s, status: 'todo' }));
}

/** A `git log --first-parent --format=%H%x1f%s%x1f%b%x1f%ct` record split by %x1e: the commits that ship, matched to cards. */
export function parseLog(
  out: string,
  cards: { number: number; pr?: number; code: string; title: string }[],
): Shipping[] {
  return out
    .split('\x1e')
    .map((r) => r.replace(/^\n+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [sha = '', subject = '', body = '', ct = '0'] = r.split('\x1f');
      // A merge commit says "Merge pull request #12 from …" with the PR's title as its body; a squash ends "(#12)".
      const merge = /^Merge pull request #(\d+)/.exec(subject);
      const squash = /\(#(\d+)\)\s*$/.exec(subject);
      const pr = Number(merge?.[1] ?? squash?.[1]) || null;
      const c = pr ? cards.find((x) => x.pr === pr) : undefined;
      const said = merge ? body.trim().split('\n')[0] || subject : subject.replace(/\s*\(#\d+\)\s*$/, '');
      return {
        sha,
        subject: said,
        at: Number(ct) * 1000,
        pr,
        n: c?.number ?? null,
        code: c?.code ?? '',
        title: c?.title ?? '',
      };
    });
}

/** The changed files that touch a database. */
export const migrationsIn = (files: string[], globs = DEFAULT_MIGRATIONS) =>
  files.filter((f) => globs.some((g) => matches(f, g)));

/** Why a deploy can't start now, or null. `sha` is what the confirm box showed; `next` is what would ship now. */
export function refusal(a: {
  confirm: unknown;
  target?: Target;
  env: string;
  busy: boolean;
  sha: unknown;
  next: string;
}): string | null {
  if (!a.target) return 'No such target in factory.json.';
  if (!a.target.envs.includes(a.env)) return `${a.target.name} has no environment ${a.env}.`;
  if (a.confirm !== true) return 'A deploy needs your confirm: press Deploy on the board.';
  if (a.busy) return `${a.target.name} is already deploying: wait for it to end.`;
  if (!a.next) return 'There is nothing to deploy yet: deploy the environment before it first.';
  if (a.sha !== a.next) return `What ships changed since you looked (now ${short(a.next)}): check the list again.`;
  return null;
}

/** A failed step's output as one short line: the last lines, at most 600 characters. */
export const reasonOf = (text: string) => text.trim().split('\n').slice(-3).join(' ').slice(0, 600);
