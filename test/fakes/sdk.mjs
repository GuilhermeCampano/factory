// A fake Agent SDK that replays scripted answers. FAKE_AGENT_SCRIPT names a JSON file:
// { "planner": [answer, ...], "builder": [...], ... }; each session takes the next answer of its agent.
// An answer is the stage's structured output, { "talk": "text" } for a plain reply, { "hang": true } for a
// session that never answers until it is interrupted (to stop the server mid-stage), or { "overBudget": true } for
// a session the SDK ends at its maxBudgetUsd. Any answer may carry `cost`, the dollars that turn spent (0.01 if not).
// Totals are cumulative per session, as the real SDK reports them, and survive a restart (a resumed session goes on
// from its total). Every session is appended to FAKE_AGENT_LOG as one JSON line: { agent, prompt, resume, model, maxBudgetUsd }.
import fs from 'node:fs';
import path from 'node:path';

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
      }) + '\n',
    );
    addCost(session, 0, !options?.resume);
    yield { type: 'system', subtype: 'init', session_id: session };
    const answer = next(agent);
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
          ...(answer.talk === undefined ? { structured_output: answer } : {}),
        };
    // The server ends its prompt after a result; drain it so the session closes the way a real one does.
    for (;;) if ((await it.next()).done) return;
  }
  const gen = run();
  gen.interrupt = async () => {
    stopped = true;
    wake();
  };
  return gen;
}
