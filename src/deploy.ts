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
  /** Checked after the deploy (OPS-08): `url` ({env} filled in) must answer 2xx within `wait` seconds. */
  health?: { url: string; wait: number };
  /** OPS-09: where an environment says what it runs ({env} filled in): JSON with sha, commit or version, or text holding a sha. */
  version?: { url: string };
  /** What a failed deploy does: go back to what ran before (default), or stop and tell the owner. */
  onFail: 'rollback' | 'stop';
  /** A workflow target's way back: the same workflow with these inputs, {sha} being the release to restore
   * (Saolora's Deploy Web: `release: "{sha}"`). A command target rolls back by running its command at that commit. */
  rollback?: { inputs: Record<string, string> };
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
/** OPS-05: what the Deployer said about a failed deploy. */
export interface Explain {
  status: 'running' | 'done' | 'failed';
  failed?: string;
  cause?: string;
  next?: string;
  retry?: boolean;
  error?: string;
  at: number;
  cost?: number;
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
  status: 'running' | 'ok' | 'failed' | 'stopped';
  /** A rollback: the deploy it undoes (a failed one, or a live one the owner took back). */
  rollbackOf?: string;
  /** The rollback a failed deploy started, by id. */
  rollback?: string;
  /** The owner read a failed deploy and set it aside: it leaves Your turn. */
  handled?: boolean;
  /** How long the last good deploy of this environment took, for the live bar. */
  expectMs?: number | null;
  reason: string;
  steps: Step[];
  /** What the confirm box listed: the cards and migrations this deploy ships. */
  ships: Shipping[];
  migrations: string[];
  runUrl?: string;
  jobs?: { name: string; status: Step['status'] }[];
  /** OPS-05: the Deployer's explanation of a failure, once the owner opened it. */
  explain?: Explain;
  /**
   * The target's release number (r1, r2, …), set when the deploy ends well: a commit that already shipped to the
   * target keeps its number (staging to production, a rollback), a new one takes the next.
   */
  release?: number;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
const urlOk = (u: string) => /^https:\/\/\S+$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/.test(u);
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
    const hraw = (t.health && typeof t.health === 'object' ? t.health : {}) as Record<string, unknown>;
    const health = { url: str(hraw.url), wait: hraw.wait === undefined ? 60 : Number(hraw.wait) };
    if (health.url && !urlOk(health.url)) e('health.url', 'Start the URL with https:// (http:// only for localhost).');
    if (!Number.isInteger(health.wait) || health.wait < 5 || health.wait > 900)
      e('health.wait', 'From 5 to 900 seconds.');
    const vraw = (t.version && typeof t.version === 'object' ? t.version : {}) as Record<string, unknown>;
    const version = str(vraw.url);
    if (version && !urlOk(version)) e('version.url', 'Start the URL with https:// (http:// only for localhost).');
    const onFail = t.onFail === 'stop' ? 'stop' : 'rollback';
    const rraw = (t.rollback && typeof t.rollback === 'object' ? t.rollback : null) as Record<string, unknown> | null;
    const rinputs: Record<string, string> = {};
    if (rraw?.inputs && typeof rraw.inputs === 'object')
      for (const [k, v] of Object.entries(rraw.inputs as Record<string, unknown>))
        if (typeof v === 'string') rinputs[k] = v;
    if (rraw && !Object.values(rinputs).some((v) => v.includes('{sha}')))
      e('rollback', 'Give the rollback an input with {sha}: the release to go back to.');
    targets.push({
      id,
      name,
      kind,
      ...(kind === 'command' ? { command } : { workflow, inputs }),
      paths,
      envs,
      ...(after ? { after: slug(after) } : {}),
      ...(health.url ? { health } : {}),
      ...(version ? { version: { url: version } } : {}),
      onFail,
      ...(kind === 'workflow' && rraw ? { rollback: { inputs: rinputs } } : {}),
    });
  });
  targets.forEach((t, i) => {
    if (t.after && (t.after === t.id || !targets.some((x) => x.id === t.after)))
      errors[`${i}.after`] = 'Name another target, by its id.';
  });
  return { errors, targets };
}

/** Whether the factory can take this target back to an earlier release: a command reruns there, a workflow needs `rollback`. */
export const canRollBack = (t: Target) => t.kind === 'command' || !!t.rollback;

/** The steps of a deploy, before it starts. A rollback of a workflow target runs its `rollback` inputs. */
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
  if (t.health) steps.push({ name: `Health check ${sub(t.health.url, env)}` });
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

/** What a failed deploy's message adds about what users got: the rollback's outcome, or that nothing went back. */
export function keptLine(a: {
  env: string;
  prevSha: string | null;
  rollback?: Deploy['status'];
  canRollBack: boolean;
  onFail: string;
}): string {
  const Env = a.env.charAt(0).toUpperCase() + a.env.slice(1);
  if (!a.prevSha) return `${Env} had no earlier release from Factory to go back to.`;
  if (a.rollback === 'ok') return `${Env} went back to ${short(a.prevSha)}, so users kept the version they had.`;
  if (a.rollback === 'failed') return `The rollback to ${short(a.prevSha)} failed too: check ${a.env} now.`;
  if (a.rollback === 'running') return `Rolling ${a.env} back to ${short(a.prevSha)}.`;
  if (a.onFail === 'stop')
    return `The target stops on a failure: ${a.env} may run the new release. Roll back from here if it should not.`;
  if (!a.canRollBack) return `Factory can't roll this target back: its workflow has no rollback inputs.`;
  return '';
}

/** The release number a good deploy of `d.sha` gets on its target: the one that commit already has, or the next. */
export function releaseNumber(deploys: Deploy[], d: Pick<Deploy, 'id' | 'target' | 'sha'>): number {
  const mine = deploys.filter((x) => x.target === d.target && x.id !== d.id && x.release != null);
  const same = mine.find((x) => x.sha === d.sha);
  return same?.release ?? Math.max(0, ...mine.map((x) => x.release ?? 0)) + 1;
}

/** The failed deploys that wait for the owner: per environment, the newest deploy, when it failed and isn't handled. */
export function deployStops(deploys: Deploy[]): Deploy[] {
  const seen = new Set<string>(),
    out: Deploy[] = [];
  for (const d of deploys) {
    const key = envKey(d.target, d.env);
    if (seen.has(key)) continue;
    // A rollback that worked settles the failure it undid: the newest one that matters is the failure itself.
    if (d.rollbackOf && d.status === 'ok') {
      const undone = deploys.find((x) => x.id === d.rollbackOf);
      if (undone?.status === 'failed' && !undone.handled) out.push(undone);
      seen.add(key);
      continue;
    }
    seen.add(key);
    if (d.status === 'failed' && !d.handled) out.push(d);
  }
  return out;
}

/** The health check's verdict from its probes: passed, or the reason it failed. */
export function healthReason(url: string, wait: number, last: { status: number; text: string }, tries: number): string {
  const said = last.status ? `answered ${String(last.status)}` : `didn’t answer (${last.text})`;
  return `The health check failed: ${url} ${said} ${tries === 1 ? 'once' : `${String(tries)} times`} in ${String(wait)} seconds.`;
}

/**
 * OPS-07: the board's target editor saves one target. `id` names the target it replaces (null: a new one). Returns the
 * list to write and the edited target's errors, keyed by field (`name`, `health.url`, ...), or `next: null`.
 */
export function putTarget(
  list: unknown[],
  id: string | null,
  draft: Record<string, unknown>,
): { errors: Record<string, string>; next: unknown[] | null } {
  const now = checkTargets(list).targets;
  const at = id == null ? -1 : now.findIndex((t) => t.id === id);
  if (id != null && at < 0)
    return { errors: { '': 'That target is gone from factory.json: reload the page.' }, next: null };
  // A target keeps its id through a rename, so its deploys and environments stay its own.
  const clean = Object.fromEntries(
    Object.entries({ ...draft, id: id ?? undefined }).filter(([, v]) => v !== undefined && v !== ''),
  );
  const next = at < 0 ? [...list, clean] : list.map((t, i) => (i === at ? clean : t));
  const i = at < 0 ? next.length - 1 : at;
  const errors: Record<string, string> = {};
  for (const [k, m] of Object.entries(checkTargets(next).errors))
    if (k.startsWith(`${String(i)}.`)) errors[k.slice(String(i).length + 1)] = m;
  if (id == null) {
    const mine = slug(str(draft.name));
    if (mine && now.some((t) => t.id === mine)) errors.name = 'Another target has this name.';
  }
  return Object.keys(errors).length ? { errors, next: null } : { errors, next };
}

/** OPS-09: the commit a version URL's answer names: JSON `sha`, `commit`, `git_sha` or `version`, or the first hex run of
 * 7 to 40 characters in plain text. Null when it names none. */
export function versionFrom(body: string): string | null {
  const hex = (v: unknown) =>
    typeof v === 'string' && /^[0-9a-f]{7,40}$/i.test(v.trim()) ? v.trim().toLowerCase() : null;
  try {
    const j = JSON.parse(body) as unknown;
    if (j && typeof j === 'object') {
      const o = j as Record<string, unknown>;
      for (const k of ['sha', 'commit', 'git_sha', 'gitSha', 'revision', 'version']) {
        const v = hex(o[k]);
        if (v) return v;
      }
      return null;
    }
    return hex(j);
  } catch {
    return /\b([0-9a-f]{7,40})\b/i.exec(body)?.[1]?.toLowerCase() ?? null;
  }
}
