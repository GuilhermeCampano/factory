// The release watcher (OPS-04): every good deploy to a watched environment is read again at each window in
// factory.json's `watch` (default 1 h, 24 h and 72 h after it ended). Each source is a read-only adapter that answers
// numbers for the window and the same length before the release; a source that can't answer is unchecked, never
// healthy. When one finds a problem the read-only watcher agent ties it to the shipped card that most likely caused
// it. Each shipped card gets one comment per window, and the release's report shows on its log side of the Deploy
// page. Watch never rolls back: the owner does, on the Deploy page. The pure half is src/watch.ts.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { spawn } from 'node:child_process';
import { record } from './activity.js';
import { loadAgent } from './crew.js';
import { PLUGIN, ROOT, cfg, sh } from './config.js';
import { readBuiltin } from './sourcerun.js';
import { short, type Deploy, type Target } from './deploy.js';
import { commentOnce, gh, repo } from './github.js';
import { foundIn, followUp, issueBody, issueTitle, keyOf, overStop } from './findings.js';
import { push } from './push.js';
import { agentEnv, readOnlyHooks } from './limits.js';
import { inbox } from './runner.js';
import { broadcast, overBudget, save, state, today } from './state.js';
import { errText } from './types.js';
import {
  cardComment,
  checkWatch,
  headline,
  hoursLabel,
  parseSourceOut,
  plan,
  resultOf,
  watchPrompt,
  watched,
  type Finding,
  type Source,
  type SourceResult,
  type Watch,
} from './watch.js';

state.watches ??= [];
// A run cut off by a restart reads its window again: the window is fixed, so the numbers are the same.
for (const w of state.watches) if (w.status === 'running') w.status = 'waiting';

export const watchConfig = () => checkWatch(cfg.watch);
const MAX_OUT = 1 << 20;
const pollMs = () => Number(process.env.FACTORY_WATCH_POLL_MS) || 60_000;

/**
 * After a good deploy: the release's watches are planned, and the waiting ones of the release it replaced are
 * skipped (a rollback skips those of the release it undid).
 */
export function scheduleWatches(t: Target, d: Deploy) {
  const c = watchConfig();
  if (!c.on || d.status !== 'ok') return;
  const list = (state.watches ??= []);
  for (const w of list)
    if (w.status === 'waiting' && w.target === d.target && w.env === d.env && w.deployId !== d.id) {
      w.status = 'skipped';
      w.reason = d.rollbackOf ? 'Rolled back before this window closed.' : 'A newer release replaced it.';
    }
  // A rollback, or a newer release, of the environment that stopped the line answers it.
  const ls = state.lineStop;
  if (ls && ls.target === d.target && ls.env === d.env && ls.deployId !== d.id) {
    state.lineStop = null;
    record(
      'factory',
      `The line runs again: ${t.name} ${d.env} ${d.rollbackOf ? 'rolled back' : 'got a new release'}.`,
      {
        kind: 'deploy',
      },
    );
  }
  if (!watched(d, t.envs, c.envs)) return;
  list.unshift(...plan(d, t.name, c.windows));
  state.watches = list.slice(0, 300);
  record('factory', `Watching ${t.name} ${d.env} ${short(d.sha)} at ${c.windows.map(hoursLabel).join(', ')}.`, {
    kind: 'deploy',
  });
  save();
}

/** A deploy's watch runs, shortest window first, for its log side. */
export const watchesOf = (deployId: string) =>
  (state.watches ?? []).filter((w) => w.deployId === deployId).sort((a, b) => a.hours - b.hours);

/** One source, read for the watch's windows. Never throws: a failure is the source's unchecked answer. */
export function readSource(s: Source, w: Watch, files: string[]): Promise<SourceResult> {
  if (s.kind !== 'command') return readBuiltin(s, w, files); // OPS-11: PostHog, AWS, the Anthropic Console
  const iso = (t: number) => new Date(t).toISOString();
  const env = {
    ...process.env,
    FACTORY_WATCH_FROM: iso(w.from),
    FACTORY_WATCH_TO: iso(w.to),
    FACTORY_WATCH_BEFORE_FROM: iso(w.beforeFrom),
    FACTORY_WATCH_HOURS: String(w.hours),
    FACTORY_WATCH_TARGET: w.target,
    FACTORY_WATCH_ENV: w.env,
    FACTORY_WATCH_SHA: w.sha,
    FACTORY_WATCH_PREV_SHA: w.prevSha ?? '',
    FACTORY_WATCH_FILES: files.join('\n'),
  };
  const unchecked = (note: string): SourceResult => ({
    id: s.id,
    name: s.name,
    status: 'unchecked',
    checks: [],
    links: [],
    note,
  });
  return new Promise((done) => {
    let out = '',
      err = '',
      over = false;
    const p = spawn('sh', ['-c', s.run], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      over = true;
      p.kill('SIGKILL');
    }, s.timeout * 1000);
    p.stdout.on('data', (b: Buffer) => {
      if (out.length < MAX_OUT) out += b.toString();
    });
    p.stderr.on('data', (b: Buffer) => {
      err = (err + b.toString()).slice(-2000);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      done(unchecked(`It didn't start: ${errText(e)}`));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (over) return done(unchecked(`It didn't answer in ${String(s.timeout)} s.`));
      if (code !== 0) {
        const last = err.trim().split('\n').at(-1)?.slice(0, 200);
        return done(unchecked(`It exited with ${String(code)}${last ? `: ${last}` : '.'}`));
      }
      done(parseSourceOut(s, out));
    });
  });
}

/** Files a commit range changed, for the sources (routes, screens) and the watcher. Empty when git can't tell. */
async function changed(from: string | null | undefined, to: string): Promise<string[]> {
  try {
    const out = await sh('git', ['diff', '--name-only', from ?? `${to}^1`, to]);
    return out.split('\n').filter(Boolean).slice(0, 500);
  } catch {
    return [];
  }
}

const SCHEMA = {
  type: 'object',
  required: ['summary', 'cards', 'findings'],
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    cards: {
      type: 'array',
      items: {
        type: 'object',
        required: ['number', 'line'],
        additionalProperties: false,
        properties: { number: { type: 'integer' }, line: { type: 'string' } },
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['source', 'check', 'card', 'why'],
        additionalProperties: false,
        properties: {
          source: { type: 'string' },
          check: { type: 'string' },
          card: { type: ['integer', 'null'] },
          why: { type: 'string' },
        },
      },
    },
  },
};
type Answer = { summary: string; cards: { number: number; line: string }[]; findings: Finding[] };

/** The read-only watcher ties a problem to a card. Its failure leaves the numbers to speak for themselves. */
async function ask(w: Watch, cards: Parameters<typeof watchPrompt>[2]): Promise<Answer> {
  const a = loadAgent('watcher');
  const input = inbox();
  input.push(watchPrompt(cfg.repo, w, cards));
  let answer: Answer | null = null;
  const q = query({
    prompt: input,
    options: {
      cwd: ROOT,
      model: a.model,
      effort: a.effort,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: a.prompt },
      settingSources: ['project'],
      settings: { autoMemoryEnabled: false },
      tools: a.tools,
      plugins: [{ type: 'local', path: PLUGIN }],
      strictMcpConfig: true,
      permissionMode: cfg.permissionMode,
      env: agentEnv('watcher'),
      disallowedTools: ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'],
      hooks: readOnlyHooks(),
      outputFormat: { type: 'json_schema', schema: SCHEMA },
      maxBudgetUsd: 1,
    },
  });
  for await (const m of q)
    if (m.type === 'result') {
      state.spend[today()] = (state.spend[today()] || 0) + (m.total_cost_usd || 0);
      w.cost = (w.cost ?? 0) + (m.total_cost_usd || 0);
      if (m.subtype === 'success' && m.structured_output) answer = m.structured_output as Answer;
      input.end();
    }
  if (!answer) throw new Error('The watcher gave no answer.');
  return answer;
}

/** Reads every source for one window, asks the watcher when something is wrong, and tells each shipped card. */
export async function runWatch(w: Watch) {
  const c = watchConfig();
  const d = state.deploys?.find((x) => x.id === w.deployId);
  w.status = 'running';
  save();
  broadcast({ type: 'deploy' });
  try {
    const files = await changed(w.prevSha, w.sha);
    w.sources = await Promise.all(c.sources.map((s) => readSource(s, w, files)));
    w.result = resultOf(w.sources);
    const ships = (d?.ships ?? []).filter((s) => s.n != null);
    if (w.result === 'problem') {
      if (overBudget()) w.agentError = "Today's budget is spent: the watcher didn't read the numbers.";
      else
        try {
          const cards = [];
          for (const s of ships)
            cards.push({
              number: s.n ?? 0,
              code: s.code,
              title: s.title,
              pr: s.pr,
              files: await changed(`${s.sha}^1`, s.sha), // a merge commit: what its PR changed
            });
          const a = await ask(w, cards);
          w.summary = a.summary;
          w.cardLines = Object.fromEntries(a.cards.map((x) => [String(x.number), x.line]));
          w.findings = a.findings;
        } catch (e) {
          w.agentError = errText(e);
        }
    }
    w.status = 'done';
    w.at = Date.now();
    record(
      'factory',
      `Watch, ${hoursLabel(w.hours)} after ${w.targetName} ${w.env} ${short(w.sha)}: ${headline(w)}.${w.summary ? ` ${w.summary}` : ''}`,
      { kind: w.result === 'problem' ? 'error' : 'deploy' },
    );
    save();
    broadcast({ type: 'deploy' });
    for (const s of ships)
      try {
        await commentOnce(s.n ?? 0, `watch:${w.id}`, cardComment(w, s.n ?? 0));
      } catch (e) {
        record('factory', `Couldn't post the watch comment on #${String(s.n)}: ${errText(e)}`, {
          card: s.n,
          kind: 'error',
        });
      }
    await fileFindings(w);
  } catch (e) {
    // Reading failed as a whole (not one source): try again at the next tick.
    w.status = 'waiting';
    record('factory', `The watch of ${w.targetName} ${w.env} couldn't run: ${errText(e)}`, { kind: 'error' });
  } finally {
    save();
    broadcast({ type: 'deploy' });
  }
}

/**
 * OPS-12: each problem becomes one Inbox issue labelled `watch`, or a comment on the open one for the same problem; a
 * finding past `watch.stopAt` stops the line. Marks the run filed only once every finding went somewhere, so a run cut
 * off here is filed at the next tick (the open issue's marker keeps it from filing twice).
 */
export async function fileFindings(w: Watch) {
  if (w.result !== 'problem' || w.filed) return;
  const d = state.deploys?.find((x) => x.id === w.deployId);
  const ships = (d?.ships ?? []).flatMap((s) => (s.n != null ? [s.n] : []));
  const found = foundIn(w, ships);
  let open: { number: number; body?: string }[];
  try {
    open = JSON.parse(
      await gh(
        'issue',
        'list',
        ...repo,
        '--label',
        'watch',
        '--state',
        'open',
        '--json',
        'number,body',
        '--limit',
        '200',
      ),
    ) as { number: number; body?: string }[];
  } catch (e) {
    record('factory', `Couldn't read the open watch issues: ${errText(e)}`, { kind: 'error' });
    return;
  }
  const stopAt = watchConfig().stopAt;
  const stopper = found.find((f) => overStop(f, stopAt));
  const issues = (w.issues ??= {});
  let all = true;
  for (const f of found) {
    if (issues[f.key]) continue;
    const had = open.find((i) => keyOf(i.body ?? '') === f.key);
    try {
      if (had) {
        await commentOnce(had.number, `watch-seen:${w.id}:${f.key}`, followUp(f, w));
        issues[f.key] = had.number;
        record('factory', `Watch saw #${String(had.number)} again: ${f.source} · ${f.check}.`, {
          card: had.number,
          kind: 'deploy',
        });
      } else {
        const url = await gh(
          'issue',
          'create',
          ...repo,
          '--title',
          issueTitle(f, w),
          '--body',
          issueBody(f, w, f === stopper),
          '--label',
          'watch',
          '--label',
          'type:bug',
          ...(cfg.inboxLabel ? ['--label', cfg.inboxLabel] : []),
        );
        const n = Number(/(\d+)\s*$/.exec(url.trim())?.[1]);
        if (!n) throw new Error(`gh issue create gave no issue number: ${url}`);
        issues[f.key] = n;
        record('factory', `Watch filed #${String(n)}: ${f.source} · ${f.check} after ${w.targetName} ${w.env}.`, {
          card: n,
          kind: 'deploy',
        });
      }
      save();
    } catch (e) {
      all = false;
      record('factory', `Couldn't file the watch finding ${f.source} · ${f.check}: ${errText(e)}`, { kind: 'error' });
    }
  }
  if (stopper && !state.lineStop) {
    state.lineStop = {
      at: Date.now(),
      watchId: w.id,
      deployId: w.deployId,
      target: w.target,
      targetName: w.targetName,
      env: w.env,
      sha: w.sha,
      text: `${stopper.source} · ${stopper.check} went from ${String(stopper.before ?? 0)} to ${String(stopper.after)} in the ${hoursLabel(w.hours)} after the release.`,
      issue: issues[stopper.key] ?? null,
    };
    record('factory', `Watch stopped the line: ${state.lineStop.text} Auto takes no new card until you decide.`, {
      kind: 'error',
    });
    void push({
      key: `linestop:${w.id}`,
      title: `${w.targetName} ${w.env}: watch stopped the line`,
      body: `${state.lineStop.text} Roll back or keep it on the Deploy page.`,
      click: state.lineStop.issue
        ? `https://github.com/${cfg.repo}/issues/${String(state.lineStop.issue)}`
        : `https://github.com/${cfg.repo}`,
      tags: ['rotating_light'],
      priority: 'high',
    });
  }
  if (all) w.filed = true;
  save();
  broadcast({ type: 'board' });
}

/** The owner keeps the release that stopped the line: Auto takes cards again. */
export function keepRelease(): boolean {
  const s = state.lineStop;
  if (!s) return false;
  state.lineStop = null;
  record('you', `Kept ${s.targetName} ${s.env} ${short(s.sha)} after the watch stopped the line.`, {
    kind: 'decision',
  });
  save();
  broadcast({ type: 'board' });
  broadcast({ type: 'deploy' });
  return true;
}

/** Your turn: the stopped line, as the Deploy item it is. */
export const turnWatch = () => {
  const s = state.lineStop;
  return s
    ? [
        {
          id: `watch-${s.watchId}`,
          target: s.target,
          targetName: s.targetName,
          env: s.env,
          watch: true,
          issue: s.issue,
          kept: `${s.text} Roll it back, or keep it.`,
        },
      ]
    : [];
};

let busy = false;
/** Runs every watch whose window has closed, one after another. */
export async function watchTick() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const due = (state.watches ?? [])
        .filter((w) => w.status === 'waiting' && w.to <= Date.now())
        .sort((a, b) => a.to - b.to)[0];
      if (!due) {
        // A run cut off before its findings were all filed.
        for (const w of state.watches ?? [])
          if (w.status === 'done' && w.result === 'problem' && !w.filed) await fileFindings(w);
        break;
      }
      await runWatch(due);
      if (due.status === 'waiting') break; // it failed as a whole: the next tick tries again
    }
  } finally {
    busy = false;
  }
}

export function startWatcher() {
  void watchTick();
  setInterval(() => void watchTick(), pollMs()).unref();
}
