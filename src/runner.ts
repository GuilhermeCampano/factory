// Runs one agent session on a card through the Agent SDK, logging what it does and returning its answer.
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { ANSWER } from './answer.js';
import type { AgentName, Answer, Card, Inbox, LogEvent, Run } from './types.js';
import { MCP, acquire, agents, release } from './crew.js';
import { PLUGIN, cfg } from './config.js';
import { broadcast, emit, live, save, state, today } from './state.js';
import { comment } from './github.js';

// A message queue the SDK reads as its prompt, so the owner can talk to a running agent.
export function inbox(): Inbox {
  const queue: SDKUserMessage[] = [];
  let wake: (() => void) | null = null,
    done = false;
  return {
    push(text: string) {
      queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
      wake?.();
    },
    end() {
      done = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        for (let m = queue.shift(); m; m = queue.shift()) yield m;
        if (done) return;
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    },
  };
}

export type ToolInput = Record<string, unknown>;
export const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
export const brief = (i: ToolInput = {}) =>
  (
    str(i.command) ||
    str(i.file_path) ||
    str(i.pattern) ||
    str(i.skill) ||
    str(i.description) ||
    str(i.url) ||
    JSON.stringify(i)
  ).slice(0, 160);
// The whole of what a tool was given, for the log's expandable step: the command, the code, the helper's brief or report.
export const full = (i: ToolInput = {}) =>
  (
    str(i.command) ??
    str(i.code) ??
    str(i.message) ??
    str(i.summary) ??
    str(i.prompt) ??
    str(i.new_string) ??
    str(i.content) ??
    JSON.stringify(i, null, 2)
  ).slice(0, 4000);

export function toEvents(m: SDKMessage): LogEvent[] {
  if (m.type === 'assistant') {
    return m.message.content.flatMap((b): LogEvent[] =>
      b.type === 'text' && b.text.trim()
        ? [{ kind: 'text', text: b.text, sub: !!m.parent_tool_use_id }]
        : b.type === 'tool_use'
          ? [
              {
                kind: 'tool',
                text: `${b.name} · ${brief(b.input as ToolInput)}`,
                about: (b.input as ToolInput | undefined)?.description as string | undefined,
                detail: full(b.input as ToolInput),
                sub: !!m.parent_tool_use_id,
              },
            ]
          : [],
    );
  }
  if (m.type === 'system' && (m.subtype === 'task_started' || m.subtype === 'task_progress'))
    return [{ kind: 'progress', text: ('summary' in m && m.summary) || m.description, sub: true }];
  if (m.type === 'result')
    return [
      {
        kind: 'result',
        text: `${m.subtype} · ${Math.round(m.duration_ms / 60000)} min · $${(m.total_cost_usd || 0).toFixed(2)}`,
      },
    ];
  return [];
}

// Runs one agent session on a card. Returns its structured answer, or null if stopped.
export async function runAgent(
  c: Card,
  name: AgentName,
  prompt: string,
  { resume, talk = false }: { resume?: string | undefined; talk?: boolean } = {},
): Promise<Answer | null> {
  if (!talk) await acquire(name, c);
  // The factory stopped while this agent was working on the card: carry on in its saved session, not from scratch.
  const saved = c.sessions[name];
  if (!talk && !resume && c.running === name && saved) {
    resume = saved;
    prompt = `The factory restarted while you were working on this, so your last step may not have finished. Carry on from where you stopped and end with your answer, as before.`;
  }
  if (!talk) {
    c.running = name;
    save();
  }
  const a = agents[name];
  const input = inbox();
  input.push(prompt);
  const run: Run = { agent: name, input, started: Date.now(), keep: false, last: '' };
  let answer: Answer | null = null;
  try {
    run.q = query({
      prompt: input,
      options: {
        cwd: c.worktree,
        model: a.model,
        effort: a.effort,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: a.prompt },
        // The repo's own CLAUDE.md and settings, never the owner's personal ones (their skills, plugins, hooks and MCP servers).
        settingSources: ['project'],
        settings: { autoMemoryEnabled: false }, // the spec and the PR are the record, not a memory folder per worktree
        tools: a.tools,
        skills: a.skills,
        plugins: [{ type: 'local', path: PLUGIN }],
        mcpServers: Object.fromEntries(a.mcp.flatMap((k) => (MCP[k] ? [[k, MCP[k](c)]] : []))),
        strictMcpConfig: true,
        permissionMode: cfg.permissionMode,
        // An agent that starts subagents (the Reviewer's four reviewers) must wait for them before it answers.
        ...(a.tools.includes('Agent') ? { env: { ...process.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' } } : {}),
        agentProgressSummaries: true,
        ...(talk ? {} : { outputFormat: { type: 'json_schema', schema: ANSWER } }),
        ...(resume ? { resume } : {}),
      },
    });
    live.set(c.number, run);
    c.lastAgent = name;
    emit(c.number, { kind: 'start', agent: name, text: talk ? 'talk' : c.stage });
    emit(c.number, { kind: 'user', agent: name, text: prompt });
    for await (const m of run.q) {
      if (m.type === 'system' && m.subtype === 'init') {
        c.sessions[name] = m.session_id;
        save();
      }
      for (const e of toEvents(m)) emit(c.number, { agent: name, ...e });
      if (m.type === 'result') {
        c.cost += m.total_cost_usd || 0;
        state.spend[today()] = (state.spend[today()] || 0) + (m.total_cost_usd || 0);
        if (m.subtype === 'success' && m.structured_output) answer = m.structured_output as Answer;
        // After "Interrupt and tell", the owner's message runs as the next turn: keep the session open for it.
        // ponytail: a plain Send in the last instant of a turn may go unanswered; resend it.
        if (run.keep) run.keep = false;
        else input.end();
      }
    }
  } finally {
    live.delete(c.number);
    if (!talk) {
      c.running = null;
      release(name);
      c.timeline.push({ stage: c.stage, agent: name, start: run.started, end: Date.now() });
    }
    save();
    broadcast({ type: 'board' });
  }
  if (!talk && answer) {
    const min = Math.round((Date.now() - run.started) / 60000);
    await comment(
      c.number,
      `Factory · ${c.stage} · ${name} (${a.model} · ${a.effort}) · ${answer.status} · ${min} min · $${c.cost.toFixed(2)} so far`,
    ).catch(() => {});
  }
  return answer;
}
