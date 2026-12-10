// Hand-off workflows: GitHub Actions workflows the factory runs on a card's branch before it hands the PR over, such as
// Saolora's "Refresh e2e baselines" when the web app changed (`handoff.workflows` in factory.json). The factory
// dispatches each one that applies, waits for its run, stops the card if it fails, and names the files it committed.
import { cfg, sh } from './config.js';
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
