// Hand-off workflows: GitHub Actions workflows the factory runs on a card's branch before it hands the PR over, such as
// Saolora's "Refresh e2e baselines" when the web app changed (`handoff.workflows` in factory.json). The factory
// dispatches each one that applies, waits for its run, stops the card if it fails, and names the files it committed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA, cfg, sh } from './config.js';
import { expand } from './localci.js';
import { gh } from './github.js';
import type { HandoffWorkflow, WorkflowResult } from './handoffs.js';
import { emit } from './state.js';
import type { Card } from './types.js';

interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

const pollMs = () => Number(process.env.FACTORY_WORKFLOW_POLL_MS) || 15_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The branch's head on origin, or '' when it isn't there. */
async function remoteHead(c: Card): Promise<string> {
  const out = await sh('git', ['ls-remote', 'origin', `refs/heads/${c.branch}`], c.worktree).catch(() => '');
  return out.split(/\s/)[0] ?? '';
}

/** Dispatches the workflow on the card's branch and waits for its run to finish. */
export async function runWorkflow(c: Card, w: HandoffWorkflow): Promise<WorkflowResult> {
  if (cfg.localCi && w.run) return runLocally(c, w, w.run);
  const base = `repos/${cfg.repo}/actions/workflows/${encodeURIComponent(w.workflow)}`;
  const before = await remoteHead(c);
  const list = `${base}/runs?branch=${encodeURIComponent(c.branch)}&event=workflow_dispatch&per_page=10`;
  const runsNow = async () =>
    (JSON.parse((await gh('api', list).catch(() => '')) || '{}') as { workflow_runs?: Run[] }).workflow_runs ?? [];
  // The runs already there are an earlier dispatch's: ours is the newest one that is not among them.
  const known = new Set((await runsNow()).map((r) => r.id));
  await gh(
    'api',
    '--method',
    'POST',
    `${base}/dispatches`,
    '-f',
    `ref=${c.branch}`,
    ...Object.entries(w.inputs ?? {}).flatMap(([k, v]) => ['-f', `inputs[${k}]=${v}`]),
  );
  emit(c.number, { kind: 'progress', text: `hand-off workflow ${w.workflow}: dispatched on ${c.branch}` });
  const deadline = Date.now() + (w.timeoutMin ?? 30) * 60_000;
  let run: Run | undefined;
  for (;;) {
    run = (await runsNow())
      .filter((r) => !known.has(r.id))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (run?.status === 'completed') break;
    if (Date.now() > deadline) {
      const what = run ? `still ${run.status} at ${run.html_url}` : 'never started';
      return { workflow: w.workflow, url: run?.html_url ?? '', conclusion: `timed out: ${what}`, files: [] };
    }
    await wait(pollMs());
  }
  // What the run committed to the branch: the worktree follows it, so later work starts from there.
  const after = await remoteHead(c);
  let files: string[] = [];
  if (after && after !== before) {
    await sh('git', ['fetch', 'origin', c.branch], c.worktree);
    files = (await sh('git', ['diff', '--name-only', before || after, after], c.worktree)).split('\n').filter(Boolean);
    await sh('git', ['merge', '--ff-only', `origin/${c.branch}`], c.worktree);
  }
  emit(c.number, {
    kind: 'progress',
    text: `hand-off workflow ${w.workflow}: ${run.conclusion ?? 'done'}${files.length ? `, changed ${files.join(', ')}` : ''}`,
  });
  return { workflow: w.workflow, url: run.html_url, conclusion: run.conclusion ?? '', files };
}

/**
 * The hand-off's local twin (`run`, while `localCi` is on): runs the command in the card's worktree, commits what it
 * left changed (a command may commit by itself too), pushes the branch, and names the files that changed.
 */
async function runLocally(c: Card, w: HandoffWorkflow, run: string): Promise<WorkflowResult> {
  const before = await sh('git', ['rev-parse', 'HEAD'], c.worktree);
  const log = path.join(DATA, 'log', `handoff-${String(c.number)}.log`);
  const cmd = expand(run, { sha: before, branch: c.branch, pr: c.pr ?? 0 });
  fs.writeFileSync(log, `$ ${cmd}\n`);
  emit(c.number, { kind: 'progress', text: `hand-off ${w.workflow}: running \`${run}\` on this machine` });
  const code = await new Promise<number | null>((ok) => {
    const child = spawn('sh', ['-c', cmd], {
      cwd: c.worktree,
      detached: true,
      env: { ...process.env, FACTORY_SHA: before, FACTORY_BRANCH: c.branch, FACTORY_PR: String(c.pr ?? 0) },
    });
    const timer = setTimeout(
      () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGTERM');
        } catch {
          /* already gone */
        }
      },
      (w.timeoutMin ?? 30) * 60_000,
    );
    const write = (b: Buffer) => fs.appendFileSync(log, b);
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', () => (clearTimeout(timer), ok(null)));
    child.on('close', (n) => (clearTimeout(timer), ok(n)));
  });
  if (code !== 0) {
    const tail = fs.readFileSync(log, 'utf8').trim().split('\n').slice(-3).join(' / ');
    const conclusion = code == null ? 'stopped' : `failure (exit ${String(code)}): ${tail}`;
    emit(c.number, { kind: 'progress', text: `hand-off ${w.workflow}: ${conclusion}` });
    return { workflow: w.workflow, url: '', conclusion, files: [] };
  }
  if ((await sh('git', ['status', '--porcelain'], c.worktree)).trim()) {
    await sh('git', ['add', '-A'], c.worktree);
    await sh('git', ['commit', '-q', '-m', `task: ${w.workflow} (run on this machine)`], c.worktree);
  }
  const after = await sh('git', ['rev-parse', 'HEAD'], c.worktree);
  let files: string[] = [];
  if (after !== before) {
    files = (await sh('git', ['diff', '--name-only', before, after], c.worktree)).split('\n').filter(Boolean);
    await sh('git', ['push', '-q', 'origin', `HEAD:refs/heads/${c.branch}`], c.worktree);
  }
  emit(c.number, {
    kind: 'progress',
    text: `hand-off ${w.workflow}: success on this machine${files.length ? `, changed ${files.join(', ')}` : ''}`,
  });
  return { workflow: w.workflow, url: '', conclusion: 'success', files };
}
