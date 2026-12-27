// Deploys (OPS-02): ships merged work to each target factory.json lists, one environment at a time, only when the
// owner presses Deploy and confirms what ships. The pure half is src/deploy.ts.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { record } from './activity.js';
import { explain } from './explain.js';
import { scheduleWatches, watchesOf } from './watcher.js';
import { DATA, cfg, sh } from './config.js';
import {
  DEFAULT_MIGRATIONS,
  canRollBack,
  deployStops,
  versionFrom,
  healthReason,
  keptLine,
  checkTargets,
  envKey,
  migrationsIn,
  parseLog,
  reasonOf,
  releaseNumber,
  short,
  stepsFor,
  sub,
  type Deploy,
  type Shipping,
  type Target,
} from './deploy.js';
import { ROLLED_BACK, commentOnce, gh, repo } from './github.js';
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
let fetching: Promise<unknown> | null = null;
/** Fetches the base branch at most every 30 s; a caller that comes while a fetch runs waits for it, not past it. */
export async function fetchBase(force = false) {
  if (fetching) {
    await fetching;
    return;
  }
  if (!force && Date.now() - fetchedAt < 30_000) return;
  fetchedAt = Date.now();
  fetching = inMainCheckout(() => sh('git', ['fetch', 'origin', cfg.base])).catch(() => '');
  try {
    await fetching;
  } finally {
    fetching = null;
  }
}
export const headSha = async () => (await sh('git', ['rev-parse', `origin/${cfg.base}`]).catch(() => '')).trim();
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

// OPS-09: what an environment says it runs, read from its version URL. Kept 20 s, so a page refresh doesn't hammer it.
const versions = new Map<string, { at: number; v: { sha: string | null; error: string } }>();
async function readVersion(t: Target, env: string): Promise<{ url: string; sha: string | null; error: string } | null> {
  if (!t.version) return null;
  const url = sub(t.version.url, env);
  const hit = versions.get(url);
  const ttl = Number(process.env.FACTORY_VERSION_TTL_MS ?? 20_000);
  if (hit && Date.now() - hit.at < ttl) return { url, ...hit.v };
  let v: { sha: string | null; error: string };
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000), redirect: 'follow' });
    const named = r.ok ? versionFrom(await r.text()) : null;
    // A short sha is made whole from git, so what it lacks can be listed; one git doesn't know stays unlisted.
    const sha = named
      ? (await sh('git', ['rev-parse', '--verify', '--quiet', `${named}^{commit}`]).catch(() => '')).trim()
      : '';
    v = !r.ok
      ? { sha: null, error: `It answered ${String(r.status)}.` }
      : !named
        ? { sha: null, error: 'Its answer names no commit.' }
        : sha
          ? { sha, error: '' }
          : { sha: null, error: `It runs ${named.slice(0, 7)}, a commit ${cfg.base} doesn't have.` };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    v = {
      sha: null,
      error: `It didn't answer (${err.name === 'TimeoutError' ? 'no answer in 4 s' : err.cause?.code === 'ECONNREFUSED' ? 'connection refused' : (err.cause?.code ?? err.message)}).`,
    };
  }
  versions.set(url, { at: Date.now(), v });
  return { url, ...v };
}

/** One environment as the Deploy page and its confirm box show it. */
async function envView(t: Target, i: number) {
  const name = t.envs[i] ?? '';
  const now = deployed(t, name);
  const source = await sourceOf(t, i);
  const reported = await readVersion(t, name);
  // What it lacks counts from what it says it runs, when it says; else from Factory's own last deploy.
  const pending = await shipping(t, reported?.sha ?? now?.sha, source);
  const last = state.deploys?.find((d) => d.target === t.id && d.env === name) ?? null;
  const out = {
    name,
    reported,
    sha: now?.sha ?? null,
    at: now?.at ?? null,
    source,
    next: short(source),
    pending,
    migrations: await migrations(t, now?.sha, source),
    running: running.get(t.id)?.env === name ? running.get(t.id) : null,
    last,
    // The failure this environment still shows: its last deploy, or the one a rollback just undid.
    failed: deployStops(state.deploys ?? []).find((d) => d.target === t.id && d.env === name) ?? null,
    kept: '',
    rollback: running.has(t.id) ? null : rollbackPlan(t, name),
    // OPS-12: a watch finding on this environment stopped the line.
    lineStop: state.lineStop?.target === t.id && state.lineStop.env === name ? state.lineStop : null,
    // OPS-04: what the watcher read of the release it runs now, and when it reads next.
    watch: now
      ? watchesOf(now.deployId).map((w) => ({
          deployId: w.deployId,
          hours: w.hours,
          status: w.status,
          result: w.result,
          to: w.to,
        }))
      : [],
  };
  out.kept = out.failed ? keptOf(out.failed) : '';
  return out;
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
  // OPS-05: the owner opened a failed deploy: the Deployer explains it, once.
  if (d.status === 'failed')
    explain(
      deployTargets().targets.find((t) => t.id === d.target),
      d,
    );
  const log = fs.existsSync(logFile(id)) ? fs.readFileSync(logFile(id), 'utf8').slice(-200_000) : '';
  return { ...d, log, watches: watchesOf(id) };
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

const children = new Map<string, ChildProcess>(); // deploy id -> the step running now
const runIds = new Map<string, number>(); // deploy id -> its workflow run

/** Starts a deploy the owner confirmed (the caller checked it with refusal() first), or a rollback. */
export function startDeploy(
  t: Target,
  env: string,
  plan: { sha: string; ships: Shipping[]; migrations: string[] },
  opts: { rollbackOf?: string; prevSha?: string | null } = {},
) {
  const prev = opts.prevSha !== undefined ? opts.prevSha : (deployed(t, env)?.sha ?? null);
  const lastOk = state.deploys?.find((x) => x.target === t.id && x.env === env && x.status === 'ok' && x.end);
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
    expectMs: lastOk?.end ? lastOk.end - lastOk.at : null,
    ...(opts.rollbackOf ? { rollbackOf: opts.rollbackOf } : {}),
  };
  running.set(t.id, d);
  state.deploys = [d, ...(state.deploys ?? [])].slice(0, 200);
  save();
  if (opts.rollbackOf) record('factory', `Rolling ${t.name} ${env} back to ${short(d.sha)}.`, { kind: 'deploy' });
  else record('you', `Deploying ${short(d.sha)} to ${t.name} ${env}.`, { kind: 'deploy' });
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
    children.set(d.id, child);
    let tail = '';
    const write = (b: Buffer) => {
      fs.appendFileSync(logFile(d.id), b);
      tail = (tail + String(b)).slice(-4000);
    };
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', fail);
    child.on('close', (code, signal) => {
      children.delete(d.id);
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
  const given = d.rollbackOf && t.rollback ? t.rollback.inputs : (t.inputs ?? {});
  const inputs = Object.entries(given).map(([k, v]) => ['-f', `inputs[${k}]=${sub(v, d.env, d.sha)}`]);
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
  runIds.set(d.id, run.id);
  logLine(d, `Run: ${run.html_url}`);
  if (run.head_sha && run.head_sha !== d.sha && !d.rollbackOf) {
    logLine(d, `The run builds ${short(run.head_sha)}, not ${short(d.sha)}: ${cfg.base} moved after you confirmed.`);
    d.sha = run.head_sha;
  }
  for (;;) {
    if (d.status === 'stopped') throw new Error('stopped');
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
      if (last) {
        await gh('issue', 'edit', String(c.number), ...repo, '--add-label', 'shipped');
        // Shipped again after a rollback: it is live once more.
        if (c.rolledBack) {
          await gh('issue', 'edit', String(c.number), ...repo, '--remove-label', ROLLED_BACK).catch(() => '');
          c.rolledBack = false;
        }
      }
    } catch (e) {
      logLine(d, `Couldn't mark #${String(c.number)} shipped on GitHub: ${errText(e)}`);
    }
  }
  if (cards.length) logLine(d, `Marked shipped: ${cards.map((c) => `#${String(c.number)}`).join(', ')}.`);
}

// Reads a URL with a time limit, for the health check.
async function probe(url: string): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
    return { ok: r.ok, status: r.status, text: '' };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    return {
      ok: false,
      status: 0,
      text: err.name === 'TimeoutError' ? 'no answer in time' : (err.cause?.code ?? err.message),
    };
  }
}
const healthPollMs = () => Number(process.env.FACTORY_HEALTH_POLL_MS) || 5_000;

/** Probes the target's health URL until it answers 2xx, or throws once its wait is over. */
async function healthCheck(t: Target, d: Deploy) {
  if (!t.health) return;
  const url = sub(t.health.url, d.env),
    until = Date.now() + t.health.wait * 1000;
  for (let tries = 1; ; tries++) {
    const r = await probe(url);
    logLine(d, `GET ${url} -> ${r.status ? String(r.status) : r.text}`);
    if (r.ok) return;
    if (d.status === 'stopped') throw new Error('stopped');
    if (Date.now() + healthPollMs() > until) throw new Error(healthReason(url, t.health.wait, r, tries));
    await wait(healthPollMs());
  }
}

async function runSteps(t: Target, d: Deploy) {
  let at = 0;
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
      if (d.status === 'stopped') throw new Error('stopped');
      step(d, at, 'now');
      await runIn(d, dir, d.steps[at]?.run ?? '');
      step(d, at, 'ok');
    }
  } else {
    await runWorkflowDeploy(t, d, at);
    at += 2;
  }
  if (t.health) {
    step(d, at, 'now');
    await healthCheck(t, d);
    step(d, at, 'ok');
  }
}

async function runDeploy(t: Target, d: Deploy) {
  try {
    await runSteps(t, d);
    d.end = Date.now();
    const shipped = markShipped(t, d); // on the board before the deploy shows as done
    d.release = releaseNumber(state.deploys ?? [], d);
    d.status = 'ok';
    (state.envs ??= {})[envKey(t.id, d.env)] = { sha: d.sha, at: d.end, deployId: d.id };
    const undone = d.rollbackOf ? state.deploys?.find((x) => x.id === d.rollbackOf) : undefined;
    logLine(d, `\n${d.rollbackOf ? 'Rolled back to' : 'Deployed'} ${d.sha} on ${t.name} ${d.env}.`);
    record(
      'factory',
      `${d.rollbackOf ? 'Rolled back' : 'Deployed'} ${short(d.sha)} ${d.rollbackOf ? 'on' : 'to'} ${t.name} ${d.env}.`,
      {
        kind: 'deploy',
      },
    );
    // An owner's rollback of a good deploy takes its cards back; a failed deploy shipped nothing.
    const takenBack = undone?.status === 'ok' ? unship(undone) : [];
    scheduleWatches(t, d); // OPS-04: read the release again at each window
    running.delete(t.id); // done: the next deploy needn't wait for the GitHub writes below
    save();
    broadcast({ type: 'deploy' });
    await shippedOnGitHub(t, d, shipped);
    if (undone) await takenBackOnGitHub(t, undone, takenBack);
  } catch (e) {
    const now = d.steps.findIndex((s) => s.status === 'now');
    if (now >= 0) step(d, now, 'no');
    const stopped = d.status === 'stopped';
    d.end = Date.now();
    if (!stopped) d.status = 'failed';
    d.reason = stopped ? 'You stopped it.' : reasonOf(errText(e));
    logLine(d, `\n${stopped ? 'Stopped' : 'Failed'}: ${d.reason}`);
    if (stopped) record('you', `Stopped the deploy of ${short(d.sha)} to ${t.name} ${d.env}.`, { kind: 'decision' });
    else
      record(
        'factory',
        `The ${d.rollbackOf ? 'rollback' : 'deploy'} of ${short(d.sha)} to ${t.name} ${d.env} failed: ${d.reason}`,
        {
          kind: 'error',
        },
      );
  } finally {
    if (running.get(t.id) === d) running.delete(t.id);
    children.delete(d.id);
    runIds.delete(d.id);
    save();
    broadcast({ type: 'deploy' });
    broadcast({ type: 'board' });
  }
  // A failed deploy goes back to what ran before, unless the target says to stop. Never a rollback of a rollback,
  // and only once something ran past the checkout (a deploy that failed to start changed nothing).
  const started = d.steps.slice(t.kind === 'command' ? 1 : 0).some((x) => x.status !== 'todo');
  if (d.status === 'failed' && !d.rollbackOf && t.onFail === 'rollback' && d.prevSha && canRollBack(t) && started) {
    const back = startDeploy(
      t,
      d.env,
      { sha: d.prevSha, ships: [], migrations: [] },
      { rollbackOf: d.id, prevSha: d.sha },
    );
    d.rollback = back.id;
    save();
  }
}

/** The owner's rollback of the release an environment runs now, to the one before it. Null when there is none. */
export function rollbackPlan(t: Target, env: string) {
  const now = deployed(t, env);
  const live = now ? state.deploys?.find((x) => x.id === now.deployId) : undefined;
  if (!live || live.rollbackOf || !live.prevSha || !canRollBack(t)) return null;
  return { live: live.id, from: live.sha, to: live.prevSha, takesBack: live.ships.filter((x) => x.n != null) };
}
export function startRollback(t: Target, env: string, live: string) {
  const d = state.deploys?.find((x) => x.id === live);
  if (!d?.prevSha) throw new Error('Nothing to roll back to.');
  record('you', `Rolled ${t.name} ${env} back from ${short(d.sha)} to ${short(d.prevSha)}.`, { kind: 'decision' });
  return startDeploy(t, env, { sha: d.prevSha, ships: [], migrations: [] }, { rollbackOf: d.id, prevSha: d.sha });
}

/** Removes a deploy's shipped marks from its cards; returns them. */
function unship(undone: Deploy): Card[] {
  const out: Card[] = [];
  for (const c of Object.values(state.cards)) {
    const before = c.shipped?.length ?? 0;
    c.shipped = c.shipped?.filter((x) => x.deployId !== undone.id);
    if ((c.shipped?.length ?? 0) < before) {
      out.push(c);
      record('factory', `Taken back from ${undone.targetName} ${undone.env}.`, { card: c.number, kind: 'deploy' });
    }
  }
  return out;
}
async function takenBackOnGitHub(t: Target, undone: Deploy, cards: Card[]) {
  for (const c of cards)
    try {
      await commentOnce(
        c.number,
        `unshipped:${undone.id}`,
        `**Factory · taken back from ${t.name} ${undone.env}**\n\n${t.name} ${undone.env} went back to \`${short(undone.prevSha)}\`, which doesn't have this change.`,
      );
      if (!c.shipped?.some((x) => x.last)) {
        await gh('issue', 'edit', String(c.number), ...repo, '--remove-label', 'shipped');
        // The issue stays closed (the code is merged) but is no longer live: the label says so on GitHub.
        await gh('issue', 'edit', String(c.number), ...repo, '--add-label', ROLLED_BACK);
        c.rolledBack = true;
      }
    } catch (e) {
      logLine(undone, `Couldn't mark #${String(c.number)} taken back on GitHub: ${errText(e)}`);
    }
}

/** Stops a running deploy: the step's process group, or the workflow run. What already ran stays done. */
export function stopDeploy(id: string): boolean {
  const d = [...running.values()].find((x) => x.id === id);
  if (!d) return false;
  d.status = 'stopped';
  d.reason = 'You stopped it.'; // set now: the deploy reads as stopped at once, before its step ends
  const child = children.get(id);
  if (child?.pid)
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  const runId = runIds.get(id);
  if (runId)
    void gh('api', '--method', 'POST', `repos/${cfg.repo}/actions/runs/${String(runId)}/cancel`).catch(() => '');
  save();
  broadcast({ type: 'deploy' });
  return true;
}
/** The owner read a failed deploy: it leaves Your turn. */
export function handled(id: string): boolean {
  const d = state.deploys?.find((x) => x.id === id);
  if (!d || d.status !== 'failed') return false;
  d.handled = true;
  record('you', `Set aside the failed deploy of ${short(d.sha)} to ${d.targetName} ${d.env}.`, { kind: 'decision' });
  save();
  broadcast({ type: 'board' });
  return true;
}
/** What users kept after a failed deploy: the line under it on the Deploy page and on Your turn. */
function keptOf(d: Deploy): string {
  const t = deployTargets().targets.find((x) => x.id === d.target);
  const back = d.rollback ? state.deploys?.find((x) => x.id === d.rollback) : undefined;
  return keptLine({
    env: d.env,
    prevSha: d.prevSha,
    rollback: back?.status,
    canRollBack: !!t && canRollBack(t),
    onFail: t?.onFail ?? 'rollback',
  });
}
/** The failed deploys on Your turn, each with what users kept. */
export function turnDeploys() {
  return deployStops(state.deploys ?? []).map((d) => ({ ...d, kept: keptOf(d) }));
}
