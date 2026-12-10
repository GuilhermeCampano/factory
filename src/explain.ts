// OPS-05: the Deployer explains a failed deploy. A read-only session over the main checkout reads the steps, the
// reason and the end of the log, and answers what failed, why, and the owner's next step. It runs once per failed
// deploy, when the owner first opens it, and never acts on the deploy.
import { query } from '@anthropic-ai/claude-agent-sdk';
import fs from 'node:fs';
import path from 'node:path';
import { record } from './activity.js';
import { loadAgent } from './crew.js';
import { inbox } from './runner.js';
import { DATA, PLUGIN, ROOT, cfg } from './config.js';
import { agentEnv, readOnlyHooks } from './limits.js';
import { broadcast, overBudget, save, state, today } from './state.js';
import { short, type Deploy, type Explain, type Target } from './deploy.js';
import { errText } from './types.js';

const SCHEMA = {
  type: 'object',
  required: ['failed', 'cause', 'next', 'retry'],
  additionalProperties: false,
  properties: {
    failed: { type: 'string' },
    cause: { type: 'string' },
    next: { type: 'string' },
    retry: { type: 'boolean' },
  },
};
/** Cut so one session stays cheap: the end of a log is where a failure is. */
const LOG_TAIL = 12_000;

/** The Deployer's message: what the deploy was, and how it ended. Pure, for the tests. */
export function explainPrompt(t: Target, d: Deploy, log: string): string {
  const how =
    t.kind === 'workflow'
      ? `It starts the workflow ${t.workflow ?? ''} on ${cfg.base}${d.runUrl ? `; the run is ${d.runUrl}` : ''}.`
      : `It runs this command in a clean copy of the commit:\n\n\`\`\`\n${t.command ?? ''}\n\`\`\``;
  const steps = d.steps.map(
    (s) => `- ${s.status === 'ok' ? 'done' : s.status === 'no' ? 'FAILED' : s.status}: ${s.name}`,
  );
  const jobs = (d.jobs ?? []).map(
    (j) => `- job ${j.status === 'ok' ? 'done' : j.status === 'no' ? 'FAILED' : j.status}: ${j.name}`,
  );
  return [
    `Repo ${cfg.repo}. Job: explain a failed deploy.`,
    `Target ${t.name}, environment ${d.env}, commit ${d.sha} (${short(d.prevSha)} ran before). ${how}`,
    `Steps:\n${[...steps, ...jobs].join('\n')}`,
    `Factory's reason: ${d.reason || 'none given'}`,
    `The end of the log:\n\n\`\`\`\n${log.slice(-LOG_TAIL)}\n\`\`\``,
  ].join('\n\n');
}

const logFile = (id: string) => path.join(DATA, 'deploys', `${id}.log`);

/** Starts the Deployer on a failed deploy once; later calls return what it has. */
export function explain(t: Target | undefined, d: Deploy): Explain | null {
  if (d.status !== 'failed') return null;
  const known = d.explain;
  if (known || !t) return known ?? null;
  const e: Explain = overBudget()
    ? { status: 'failed', error: "Today's budget is spent: the Deployer didn't run.", at: Date.now() }
    : { status: 'running', at: Date.now() };
  d.explain = e;
  save();
  if (e.status === 'running') void run(t, d, e);
  return e;
}

async function run(t: Target, d: Deploy, e: Explain) {
  const a = loadAgent('deployer');
  const log = fs.existsSync(logFile(d.id)) ? fs.readFileSync(logFile(d.id), 'utf8') : '';
  try {
    let answer: { failed: string; cause: string; next: string; retry: boolean } | null = null;
    const input = inbox();
    input.push(explainPrompt(t, d, log));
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
        env: agentEnv('deployer'),
        disallowedTools: ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'],
        hooks: readOnlyHooks(),
        outputFormat: { type: 'json_schema', schema: SCHEMA },
        maxBudgetUsd: 1,
      },
    });
    for await (const m of q)
      if (m.type === 'result') {
        state.spend[today()] = (state.spend[today()] || 0) + (m.total_cost_usd || 0);
        e.cost = m.total_cost_usd || 0;
        if (m.subtype === 'success' && m.structured_output)
          answer = m.structured_output as { failed: string; cause: string; next: string; retry: boolean };
        input.end();
      }
    if (!answer) throw new Error('The Deployer gave no answer.');
    Object.assign(e, { status: 'done', ...answer, at: Date.now() });
    record('factory', `The Deployer explained the failed deploy to ${t.name} ${d.env}: ${answer.failed}`, {
      kind: 'deploy',
    });
  } catch (err) {
    Object.assign(e, { status: 'failed', error: errText(err), at: Date.now() });
  } finally {
    save();
    broadcast({ type: 'deploy' });
  }
}
