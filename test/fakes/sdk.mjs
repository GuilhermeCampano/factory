// A fake Agent SDK that replays scripted answers. FAKE_AGENT_SCRIPT names a JSON file:
// { "planner": [answer, ...], "builder": [...], ... }; each session takes the next answer of its agent.
// An answer is the stage's structured output, { "talk": "text" } for a plain reply, { "hang": true } for a
// session that never answers until it is interrupted (to stop the server mid-stage), or { "overBudget": true } for
// a session the SDK ends at its maxBudgetUsd. Any answer may carry `cost`, the dollars that turn spent (0.01 if not).
// Totals are cumulative per session, as the real SDK reports them, and survive a restart (a resumed session goes on
// from its total). An answer may carry `run`: shell commands the agent runs through its Bash tool before it answers,
// each checked by the session's PreToolUse hooks first, then run in its working directory with its environment; what
// happened is appended to FAKE_AGENT_LOG.ran.jsonl as { agent, command, denied, code, stderr }.
// Every session is appended to FAKE_AGENT_LOG as one JSON line: { agent, prompt, resume, model, maxBudgetUsd }.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { simAnswer } from './sim.mjs';

const agentsDir = path.join(import.meta.dirname, '../../agents');
const bodies = Object.fromEntries(
  fs
    .readdirSync(agentsDir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => [
      f.slice(0, -3),
      fs.readFileSync(path.join(agentsDir, f), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, ''),
    ]),
);
const agentOf = (options) => Object.keys(bodies).find((k) => bodies[k] === options?.systemPrompt?.append) || 'unknown';

let sessions = 0;
const totalsFile = () => `${process.env.FAKE_AGENT_SCRIPT}.totals.json`;
function addCost(session, usd, fresh = false) {
  const totals = fs.existsSync(totalsFile()) ? JSON.parse(fs.readFileSync(totalsFile(), 'utf8')) : {};
  if (fresh) totals[session] = 0; // a new session (ids restart with the process)
  totals[session] = (totals[session] ?? 0) + usd;
  fs.writeFileSync(totalsFile(), JSON.stringify(totals));
  return totals[session];
}
function next(agent) {
  const file = process.env.FAKE_AGENT_SCRIPT;
  const script = JSON.parse(fs.readFileSync(file, 'utf8'));
  const answer = script[agent]?.shift();
  fs.writeFileSync(file, JSON.stringify(script, null, 2));
  if (!answer) throw new Error(`fake SDK: no scripted answer left for the ${agent}`);
  return answer;
}

async function bash(agent, command, options) {
  let denied = null;
  for (const m of options?.hooks?.PreToolUse ?? [])
    if (!m.matcher || new RegExp(`^(?:${m.matcher})$`).test('Bash'))
      for (const hook of m.hooks) {
        const out = await hook(
          { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } },
          'tool-1',
          {
            signal: new AbortController().signal,
          },
        );
        if (out?.hookSpecificOutput?.permissionDecision === 'deny')
          denied = out.hookSpecificOutput.permissionDecisionReason;
      }
  const r = denied
    ? null
    : spawnSync('sh', ['-c', command], { cwd: options?.cwd, env: options?.env, encoding: 'utf8' });
  fs.appendFileSync(
    `${process.env.FAKE_AGENT_LOG}.ran.jsonl`,
    JSON.stringify({ agent, command, denied, code: r?.status ?? null, stderr: r?.stderr ?? '' }) + '\n',
  );
}

function writeSpec(prompt, answer, cwd) {
  const rel = /Spec `([^`]+)`/.exec(prompt)?.[1];
  const n = /Issue #(\d+)/.exec(prompt)?.[1];
  if (!rel || !cwd || fs.existsSync(path.join(cwd, rel))) return;
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  const impact = answer.impact || 'low';
  fs.writeFileSync(
    path.join(cwd, rel),
    [
      '---',
      'format: factory/spec@1',
      `issue: '#${n}'`,
      'title: Fake story',
      `impact: ${impact}`,
      `impact_reason: ${answer.impactReason || 'A fake planner wrote it.'}`,
      'status: planned',
      "baseline: '0000000'",
      'review_round: 0',
      'updated: 2026-12-01',
      '---',
      `# Fake story (#${n})`,
      '',
      '## Why',
      answer.summary || 'A fake planner wrote it.',
      '',
      ...(answer.codeMap ? ['## Code map', ...answer.codeMap.map((p) => `- \`${p}\` – changed`), ''] : []),
      // `design: [lines]` writes a Design references section (#238).
      ...(answer.design ? ['## Design references', ...answer.design.map((l) => `- ${l}`), ''] : []),
      // `tasks: n` writes n tasks, for the Builder's size gate.
      ...(answer.tasks
        ? [
            '## Tasks',
            ...Array.from({ length: answer.tasks }, (_, i) => `- [ ] ${i + 1} \`src/a.js\` – step ${i + 1} – why`),
            '',
          ]
        : []),
      '## QA matrix',
      // e2e by default: a `unit` or `component` row makes the build gate ask for its test (`qaCheck: 'unit'`).
      `- [ ] H1 it works → it works (check: ${answer.qaCheck || 'e2e'})`,
      '',
    ].join('\n'),
  );
  spawnSync('sh', ['-c', `git add -A && git commit -qm "docs: spec" --no-verify`], { cwd, env: fakeGitEnv() });
}
const fakeGitEnv = () => ({
  ...process.env,
  GIT_AUTHOR_NAME: 'Fake',
  GIT_AUTHOR_EMAIL: 'fake@example.com',
  GIT_COMMITTER_NAME: 'Fake',
  GIT_COMMITTER_EMAIL: 'fake@example.com',
});

export function query({ prompt, options }) {
  const agent = agentOf(options);
  const session = options?.resume || `fake-${agent}-${++sessions}`;
  let stopped = false;
  let wake = () => {};
  async function* run() {
    const it = prompt[Symbol.asyncIterator]();
    const first = await it.next();
    const text = first.value?.message?.content ?? '';
    fs.appendFileSync(
      process.env.FAKE_AGENT_LOG,
      JSON.stringify({
        agent,
        prompt: text,
        resume: options?.resume || null,
        model: options?.model,
        maxBudgetUsd: options?.maxBudgetUsd ?? null,
        envKeys: Object.keys(options?.env ?? {}).sort(),
        agentEnv: options?.env?.FACTORY_AGENT ?? null,
        disallowedTools: options?.disallowedTools ?? [],
      }) + '\n',
    );
    addCost(session, 0, !options?.resume);
    yield { type: 'system', subtype: 'init', session_id: session };
    // `npm run sim` (FAKE_SIM): the simulator's crew answers from the card, showing each step as a tool call first.
    const answer = process.env.FAKE_SIM ? simAnswer(agent, text) : next(agent);
    for (const s of answer.steps ?? []) {
      if (stopped) break;
      yield {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_use', id: `t${String(Math.random()).slice(2, 8)}`, name: s.name, input: s.input }],
        },
      };
      if (s.run) await bash(agent, s.run, options);
      await new Promise((r) => {
        const t = setTimeout(r, s.ms);
        wake = () => (clearTimeout(t), r());
      });
    }
    for (const command of answer.run ?? []) await bash(agent, command, options);
    // A planner that answers `ready` has written its spec, as the real one does: a valid v1 spec, unless its
    // `run` wrote one already or the answer says `spec: false`.
    if (agent === 'planner' && ((answer.status === 'ready' && answer.spec !== false) || answer.spec === true))
      writeSpec(text, answer, options?.cwd);
    if (answer.hang) await new Promise((r) => (wake = r));
    if (stopped) {
      // An interrupted turn still reports what it spent so far, as the real SDK does.
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        duration_ms: 1000,
        total_cost_usd: addCost(session, 0),
      };
      for (;;) if ((await it.next()).done) return;
    }
    const reply = answer.talk ?? answer.summary ?? 'Done.';
    yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: reply }] } };
    const total = addCost(session, answer.cost ?? 0.01);
    const modelUsage = {
      [options?.model ?? 'fake']: {
        inputTokens: 1200,
        outputTokens: 300,
        cacheReadInputTokens: 500,
        cacheCreationInputTokens: 0,
      },
    };
    yield answer.overBudget
      ? { type: 'result', subtype: 'error_max_budget_usd', duration_ms: 1000, total_cost_usd: total, modelUsage }
      : {
          type: 'result',
          subtype: 'success',
          duration_ms: 1000,
          total_cost_usd: total,
          modelUsage,
          ...(answer.talk === undefined ? { structured_output: { ...answer, steps: undefined } } : {}),
        };
    // The server ends its prompt after a result; drain it so the session closes the way a real one does.
    for (;;) if ((await it.next()).done) break;
    // The real SDK throws once a session that hit maxBudgetUsd exits, after it reported the result.
    if (answer.overBudget)
      throw new Error(
        `Claude Code returned an error result: Reached maximum budget ($${String(options?.maxBudgetUsd)})`,
      );
  }
  const gen = run();
  gen.interrupt = async () => {
    stopped = true;
    wake();
  };
  return gen;
}
