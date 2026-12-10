// Deploys (OPS-02): ships merged work to each target factory.json lists, one environment at a time, only when the
// owner presses Deploy and confirms what ships. The pure half is src/deploy.ts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { record } from './activity.js';
import { DATA, cfg, sh } from './config.js';
import {
  DEFAULT_MIGRATIONS,
  checkTargets,
  envKey,
  migrationsIn,
  parseLog,
  reasonOf,
  short,
  stepsFor,
  sub,
  type Deploy,
  type Shipping,
  type Target,
} from './deploy.js';
import { commentOnce, gh, repo } from './github.js';
import { inMainCheckout } from './pipeline.js';
import { broadcast, save, state } from './state.js';
import { errText, type Card } from './types.js';

const LOGS = path.join(DATA, 'deploys');
const logFile = (id: string) => path.join(LOGS, `${id}.log`);
const logLine = (d: Deploy, text: string) => {
  fs.mkdirSync(LOGS, { recursive: true });
  fs.appendFileSync(logFile(d.id), text.endsWith('\n') ? text : `${text}\n`);
};
const pollMs = () => Number(process.env.FACTORY_WORKFLOW_POLL_MS) || 5_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

state.deploys ??= [];
state.envs ??= {};
// A deploy that was running when the board stopped can't be followed any more: say so, once.
for (const d of state.deploys)
  if (d.status === 'running') {
    d.status = 'failed';
    d.end = Date.now();
    d.reason = 'The board stopped while it ran: check the target before deploying again.';
  }

let cache: [string, ReturnType<typeof checkTargets>] = ['', { errors: {}, targets: [] }];
/** The targets as factory.json lists them now, checked. */
export function deployTargets(): ReturnType<typeof checkTargets> {
  const raw = JSON.stringify(cfg.deploy?.targets ?? null);
  if (cache[0] !== raw) cache = [raw, checkTargets(cfg.deploy?.targets)];
  return cache[1];
}
const running = new Map<string, Deploy>(); // target id -> its deploy

let fetchedAt = 0;
async function fetchBase(force = false) {
  if (!force && Date.now() - fetchedAt < 30_000) return;
  fetchedAt = Date.now();
  await inMainCheckout(() => sh('git', ['fetch', 'origin', cfg.base])).catch(() => '');
}
const headSha = async () => (await sh('git', ['rev-parse', `origin/${cfg.base}`]).catch(() => '')).trim();
const deployed = (t: Target, env: string) => state.envs?.[envKey(t.id, env)];

/** What an environment ships next: the base branch's head for the first, what the one before runs for the others. */
async function sourceOf(t: Target, i: number): Promise<string> {
  if (i === 0) return headSha();
  return deployed(t, t.envs[i - 1] ?? '')?.sha ?? '';
}
/** The commits between two versions that touch the target's paths, newest first; null when `from` is unknown. */
async function shipping(t: Target, from: string | undefined, to: string): Promise<Shipping[] | null> {
  if (!from) return null;
  if (!to || from === to) return [];
  const out = await sh('git', [
    'log',
    '--first-parent',
    '--format=%x1e%H%x1f%s%x1f%b%x1f%ct',
    `${from}..${to}`,
    ...(t.paths.length ? ['--', ...t.paths] : []),
  ]).catch(() => '');
  return parseLog(
    out,
    Object.values(state.cards).map((c) => ({ number: c.number, pr: c.pr, code: c.code, title: c.title })),
  );
}
async function migrations(t: Target, from: string | undefined, to: string): Promise<string[]> {
  if (!from || !to || from === to) return [];
  const out = await sh('git', [
    'diff',
    '--name-only',
    `${from}..${to}`,
    ...(t.paths.length ? ['--', ...t.paths] : []),
  ]).catch(() => '');
  return migrationsIn(out.split('\n').filter(Boolean), cfg.deploy?.migrations ?? DEFAULT_MIGRATIONS);
}

/** One environment as the Deploy page and its confirm box show it. */
async function envView(t: Target, i: number) {
  const name = t.envs[i] ?? '';
  const now = deployed(t, name);
  const source = await sourceOf(t, i);
  const pending = await shipping(t, now?.sha, source);
  const last = state.deploys?.find((d) => d.target === t.id && d.env === name) ?? null;
  return {
    name,
    sha: now?.sha ?? null,
    at: now?.at ?? null,
    source,
    next: short(source),
    pending,
    migrations: await migrations(t, now?.sha, source),
    running: running.get(t.id)?.env === name ? running.get(t.id) : null,
    last,
  };
}

/** The Deploy page: each target, its environments in order, and the recent deploys. */
export async function deployView() {
  const { errors, targets } = deployTargets();
  if (targets.length) await fetchBase(); // waits behind worktree changes: skip it when there is nothing to show
  const views: (Omit<Target, 'envs'> & { envs: Awaited<ReturnType<typeof envView>>[]; busy: boolean })[] = [];
  for (const t of targets) {
    const envs = [];
    for (let i = 0; i < t.envs.length; i++) envs.push(await envView(t, i));
    views.push({ ...t, envs, busy: running.has(t.id) });
  }
  // A target that ships after another: what that one still has waiting, so the box can say "deploy API first".
  const withAfter = views.map((v) => {
    const first = v.after ? views.find((x) => x.id === v.after) : undefined;
    const waits = first?.envs.at(-1)?.pending?.length ?? 0;
    const why =
      first &&
      (first.busy ? `${first.name} is deploying now` : waits ? `${first.name} has ${String(waits)} waiting` : '');
    return { ...v, afterNote: why ? `${v.name} ships after ${first.name}: ${why}. Deploy ${first.name} first.` : '' };
  });
  return { base: cfg.base, errors, targets: withAfter, recent: (state.deploys ?? []).slice(0, 30) };
}

/** The deploy and its log, for the board's log panel. */
export function deployLog(id: string) {
  const d = state.deploys?.find((x) => x.id === id);
  if (!d) return null;
  const log = fs.existsSync(logFile(id)) ? fs.readFileSync(logFile(id), 'utf8').slice(-200_000) : '';
  return { ...d, log };
}

/** What would ship to this environment if the owner pressed Deploy now. */
export async function nextFor(t: Target, env: string) {
  await fetchBase(true);
  return envView(t, t.envs.indexOf(env));
}
export const isDeploying = (target: string) => running.has(target);

function step(d: Deploy, i: number, status: Deploy['steps'][number]['status']) {
  const s = d.steps[i];
  if (!s) return;
  if (status === 'now') s.start = Date.now();
  else if (s.start) s.ms = Date.now() - s.start;
  s.status = status;
  save();
  broadcast({ type: 'deploy' });
}

/** Starts a deploy the owner confirmed. The caller checked it with refusal() first. */
export function startDeploy(t: Target, env: string, plan: { sha: string; ships: Shipping[]; migrations: string[] }) {
  const prev = deployed(t, env)?.sha ?? null;
  const d: Deploy = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    target: t.id,
    targetName: t.name,
    env,
    sha: plan.sha,
    prevSha: prev,
    by: 'you',
    at: Date.now(),
    end: null,
    status: 'running',
    reason: '',
    steps: stepsFor(t, env, plan.sha),
    ships: plan.ships,
    migrations: plan.migrations,
  };
  running.set(t.id, d);
  state.deploys = [d, ...(state.deploys ?? [])].slice(0, 200);
  save();
  record('you', `Deploying ${short(d.sha)} to ${t.name} ${env}.`, { kind: 'deploy' });
  broadcast({ type: 'deploy' });
  void runDeploy(t, d);
  return d;
}

// Runs one step of a command target in the deploy's clean copy, its output into the log. Rejects on a non-zero exit.
function runIn(d: Deploy, cwd: string, cmd: string) {
  return new Promise<void>((ok, fail) => {
    logLine(d, `$ ${cmd}`);
    const child = spawn('sh', ['-c', cmd], {
      cwd,
      detached: true,
      env: { ...process.env, FACTORY_ENV: d.env, FACTORY_SHA: d.sha },
    });
    let tail = '';
    const write = (b: Buffer) => {
      fs.appendFileSync(logFile(d.id), b);
      tail = (tail + String(b)).slice(-4000);
    };
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', fail);
    child.on('close', (code, signal) => {
      if (code === 0) ok();
      else
        fail(
          new Error(`${reasonOf(tail) || `\`${cmd}\``} (${signal ? `stopped by ${signal}` : `exit ${String(code)}`})`),
        );
    });
  });
}

interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
  head_sha: string;
}
async function runWorkflowDeploy(t: Target, d: Deploy, at: number) {
  const wf = t.workflow ?? '';
  const base = `repos/${cfg.repo}/actions/workflows/${encodeURIComponent(wf)}`;
  const list = `${base}/runs?branch=${encodeURIComponent(cfg.base)}&event=workflow_dispatch&per_page=10`;
  const runsNow = async () =>
    (JSON.parse((await gh('api', list).catch(() => '')) || '{}') as { workflow_runs?: Run[] }).workflow_runs ?? [];
  step(d, at, 'now');
  const known = new Set((await runsNow()).map((r) => r.id));
  const inputs = Object.entries(t.inputs ?? {}).map(([k, v]) => ['-f', `inputs[${k}]=${sub(v, d.env, d.sha)}`]);
  await gh('api', '--method', 'POST', `${base}/dispatches`, '-f', `ref=${cfg.base}`, ...inputs.flat());
  logLine(d, `Started ${wf} on ${cfg.base}${inputs.length ? ` with ${inputs.map((x) => x[1]).join(', ')}` : ''}.`);
  step(d, at, 'ok');
  step(d, at + 1, 'now');
  const deadline = Date.now() + 2 * 60_000;
  let run: Run | undefined;
  while (!run) {
    run = (await runsNow())
      .filter((r) => !known.has(r.id))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (run) break;
    if (Date.now() > deadline) throw new Error(`GitHub didn’t start a run of ${wf} within 2 minutes.`);
    await wait(pollMs());
  }
  d.runUrl = run.html_url;
  logLine(d, `Run: ${run.html_url}`);
  if (run.head_sha && run.head_sha !== d.sha) {
    logLine(d, `The run builds ${short(run.head_sha)}, not ${short(d.sha)}: ${cfg.base} moved after you confirmed.`);
    d.sha = run.head_sha;
  }
  for (;;) {
    const r = JSON.parse(await gh('api', `repos/${cfg.repo}/actions/runs/${String(run.id)}`)) as Run;
    const jobs = JSON.parse(
      (await gh('api', `repos/${cfg.repo}/actions/runs/${String(run.id)}/jobs`).catch(() => '')) || '{}',
    ) as { jobs?: { name: string; status: string; conclusion: string | null }[] };
    d.jobs = (jobs.jobs ?? []).map((j) => ({
      name: j.name,
      status:
        j.status === 'completed'
          ? ['success', 'skipped'].includes(j.conclusion ?? '')
            ? 'ok'
            : 'no'
          : j.status === 'in_progress'
            ? 'now'
            : 'todo',
    }));
    broadcast({ type: 'deploy' });
    if (r.status === 'completed') {
      logLine(d, `The run ended: ${r.conclusion ?? 'unknown'}.`);
      if (r.conclusion !== 'success') throw new Error(`The workflow run ended: ${r.conclusion ?? 'unknown'}.`);
      break;
    }
    await wait(pollMs());
  }
  step(d, at + 1, 'ok');
}

/** OPS-03: every card the deploy took is marked shipped there, on the board and on its issue, with the run's link. */
function markShipped(t: Target, d: Deploy): Card[] {
  const last = t.envs.at(-1) === d.env;
  const cards = d.ships.flatMap((s) => {
    const c = s.n != null ? state.cards[s.n] : undefined;
    return c ? [c] : [];
  });
  for (const c of cards) {
    (c.shipped ??= []).push({
      target: t.id,
      targetName: t.name,
      env: d.env,
      last,
      sha: d.sha,
      at: d.end ?? Date.now(),
      deployId: d.id,
      ...(d.runUrl ? { runUrl: d.runUrl } : {}),
    });
    record('factory', `Shipped to ${t.name} ${d.env}.`, { card: c.number, kind: 'deploy' });
  }
  return cards;
}
/** The same on GitHub: a comment per card, and the `shipped` label once it reached the target's last environment. */
async function shippedOnGitHub(t: Target, d: Deploy, cards: Card[]) {
  const last = t.envs.at(-1) === d.env;
  for (const c of cards) {
    const how = d.runUrl ? ` by [this run](${d.runUrl})` : '';
    try {
      await commentOnce(
        c.number,
        `shipped:${d.id}`,
        `**Factory · shipped to ${t.name} ${d.env}**\n\nIn \`${short(d.sha)}\`${how}.`,
      );
      if (last) await gh('issue', 'edit', String(c.number), ...repo, '--add-label', 'shipped');
    } catch (e) {
      logLine(d, `Couldn't mark #${String(c.number)} shipped on GitHub: ${errText(e)}`);
    }
  }
  if (cards.length) logLine(d, `Marked shipped: ${cards.map((c) => `#${String(c.number)}`).join(', ')}.`);
}

async function runDeploy(t: Target, d: Deploy) {
  let at = 0;
  try {
    if (t.kind === 'command') {
      const dir = path.join(DATA, 'deploy', t.id);
      step(d, at, 'now');
      await inMainCheckout(async () => {
        if (!fs.existsSync(dir)) await sh('git', ['worktree', 'add', '--detach', dir, d.sha]);
        else await sh('git', ['checkout', '--detach', '--force', d.sha], dir);
      });
      logLine(d, `Checked out ${d.sha} in ${dir}`);
      step(d, at++, 'ok');
      for (; d.steps[at]?.run; at++) {
        step(d, at, 'now');
        await runIn(d, dir, d.steps[at]?.run ?? '');
        step(d, at, 'ok');
      }
    } else await runWorkflowDeploy(t, d, at);
    d.end = Date.now();
    const shipped = markShipped(t, d); // on the board before the deploy shows as done
    d.status = 'ok';
    (state.envs ??= {})[envKey(t.id, d.env)] = { sha: d.sha, at: d.end, deployId: d.id };
    logLine(d, `\nDeployed ${d.sha} to ${t.name} ${d.env}.`);
    record('factory', `Deployed ${short(d.sha)} to ${t.name} ${d.env}.`, { kind: 'deploy' });
    running.delete(t.id); // done: the next deploy needn't wait for the GitHub writes below
    save();
    broadcast({ type: 'deploy' });
    await shippedOnGitHub(t, d, shipped);
  } catch (e) {
    const now = d.steps.findIndex((s) => s.status === 'now');
    if (now >= 0) step(d, now, 'no');
    d.status = 'failed';
    d.end = Date.now();
    d.reason = reasonOf(errText(e));
    logLine(d, `\nFailed: ${d.reason}`);
    record('factory', `The deploy of ${short(d.sha)} to ${t.name} ${d.env} failed: ${d.reason}`, { kind: 'error' });
  } finally {
    if (running.get(t.id) === d) running.delete(t.id);
    save();
    broadcast({ type: 'deploy' });
    broadcast({ type: 'board' });
  }
}
