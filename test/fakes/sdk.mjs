// A fake Agent SDK that replays scripted answers. FAKE_AGENT_SCRIPT names a JSON file:
// { "planner": [answer, ...], "builder": [...], ... }; each session takes the next answer of its agent.
// An answer is the stage's structured output, { "talk": "text" } for a plain reply, or { "hang": true } for a
// session that never answers (to stop the server mid-stage).
// Every session is appended to FAKE_AGENT_LOG as one JSON line: { agent, prompt, resume, model }.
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
  async function* run() {
    const it = prompt[Symbol.asyncIterator]();
    const first = await it.next();
    const text = first.value?.message?.content ?? '';
    fs.appendFileSync(
      process.env.FAKE_AGENT_LOG,
      JSON.stringify({ agent, prompt: text, resume: options?.resume || null, model: options?.model }) + '\n',
    );
    yield { type: 'system', subtype: 'init', session_id: session };
    const answer = next(agent);
    if (answer.hang) await new Promise(() => {});
    if (stopped) return;
    const reply = answer.talk ?? answer.summary ?? 'Done.';
    yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: reply }] } };
    yield {
      type: 'result',
      subtype: 'success',
      duration_ms: 1000,
      total_cost_usd: 0.01,
      ...(answer.talk === undefined ? { structured_output: answer } : {}),
    };
    // The server ends its prompt after a result; drain it so the session closes the way a real one does.
    for (;;) if ((await it.next()).done) return;
  }
  const gen = run();
  gen.interrupt = async () => {
    stopped = true;
  };
  return gen;
}
