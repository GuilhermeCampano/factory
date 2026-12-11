// Runs one agent session on a card through the Agent SDK, logging what it does and returning its answer.
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { ANSWER } from './answer.js';
import type { AgentName, Answer, Card, Inbox, LogEvent, Run } from './types.js';
import { MCP, acquire, agents, readOnlyAgents, release } from './crew.js';
import { agentEnv, guardWorktree, readOnlyHooks, setPush, snapshotTree, undoChanges } from './limits.js';
import { PLUGIN, cfg } from './config.js';
import { broadcast, emit, live, overBudget as overDay, room, save, state, today } from './state.js';
import { comment } from './github.js';
import { stop } from './stops.js';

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

type Usage = Record<
  string,
  { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }
>;
/** Every token a session used: input, output and cache, across its models. */
export const tokensOf = (u: Usage | undefined) =>
  Object.values(u ?? {}).reduce(
    (n, m) => n + m.inputTokens + m.outputTokens + m.cacheReadInputTokens + m.cacheCreationInputTokens,
    0,
  );
const usd = (n: number) => `$${n.toFixed(2)}`;
const kTokens = (n: number) => `${n >= 1000 ? `${String(Math.round(n / 1000))}k` : String(n)} tokens`;

/** Stops the card on `budget`: the stop says which cap and how to go on. The agent's session resumes on the answer. */
async function budgetStop(c: Card, name: AgentName, cap: 'card' | 'day', { started = true, left = 0 } = {}) {
  c.running = name; // the answer resumes this session (see "The factory restarted" below)
  const spent =
    cap === 'card'
      ? `This card spent ${usd(c.cost)} of its ${usd(cfg.cardBudgetUsd ?? 0)} cap`
      : `Today's spend reached ${usd(state.spend[today()] || 0)} of ${usd(cfg.dailyBudgetUsd ?? 0)}`;
  const key = cap === 'card' ? 'cardBudgetUsd' : 'dailyBudgetUsd';
  const wait = cap === 'day' ? ' or wait until tomorrow (UTC)' : '';
  await stop(
    c,
    'budget',
    [
      {
        text: `${spent}, so the ${name} ${started ? 'stopped' : `didn't start: ${usd(Math.max(left, 0))} is too little for a session`}. Raise \`${key}\` in factory.json${wait}, then reply "continue" to pick up where it stopped.`,
        options: [],
      },
    ],
    'budget',
  );
}

// Runs one agent session on a card. Returns its structured answer, or null if stopped.
export async function runAgent(
  c: Card,
  name: AgentName,
  prompt: string,
  {
    resume,
    talk = false,
    capUsd,
  }: {
    resume?: string | undefined;
    talk?: boolean;
    /** A cap for this one session (a live run's `maxUsd`): reaching it ends the run, with no budget stop to resume. */
    capUsd?: number;
  } = {},
): Promise<Answer | null> {
  if (!talk) await acquire(name, c);
  // The factory stopped while this agent was working on the card: carry on in its saved session, not from scratch.
  const saved = c.sessions[name];
  if (!talk && !resume && c.running === name && saved) {
    resume = saved;
    prompt = `The factory restarted while you were working on this, so your last step may not have finished. Carry on from where you stopped and end with your answer, as before.`;
  }
  // Too little room left under a cap: stop before starting a session that could only be cut off (a session started
  // with a cent left spends more than that on its first call, then ends the card on an error).
  const capped = room(c);
  const left: { usd: number; cap: 'card' | 'day' | 'live'; floor?: number } | undefined =
    capUsd !== undefined && (!capped || capUsd < capped.usd) ? { usd: capUsd, cap: 'live' } : capped;
  if (!talk && left && left.cap !== 'live' && left.usd < (left.floor ?? 0) + 1e-9) {
    release(name, c);
    await budgetStop(c, name, left.cap, { started: false, left: left.usd });
    return null;
  }
  if (!talk) {
    c.running = name;
    save();
  }
  const a = agents[name];
  // Limits (src/limits.ts): the worktree's hooks, and a push URL that works only for an agent that may push.
  if (!talk) {
    await guardWorktree(c, readOnlyAgents());
    await setPush(c, !a.readOnly);
  }
  const before = a.readOnly ? await snapshotTree(c).catch(() => '') : '';
  const input = inbox();
  input.push(prompt);
  const run: Run = { agent: name, input, started: Date.now(), keep: false, last: '', cost: 0, tokens: 0 };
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
        // Only the allowlisted environment, never the rest of the owner's shell. An agent that starts subagents
        // (the Reviewer's four reviewers) must wait for them before it answers.
        env: agentEnv(name, a.tools.includes('Agent') ? { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' } : {}),
        ...(a.readOnly
          ? { disallowedTools: ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'], hooks: readOnlyHooks() }
          : {}),
        agentProgressSummaries: true,
        ...(talk ? {} : { outputFormat: { type: 'json_schema', schema: ANSWER } }),
        ...(resume ? { resume } : {}),
        // The SDK ends the session with error_max_budget_usd once it has spent this much.
        ...(left ? { maxBudgetUsd: Math.max(left.usd, 0.01) } : {}),
      },
    });
    live.set(c.number, run);
    c.lastAgent = name;
    emit(c.number, { kind: 'start', agent: name, text: talk ? 'talk' : c.stage });
    emit(c.number, { kind: 'user', agent: name, text: prompt });
    try {
      for await (const m of run.q) {
        if (m.type === 'system' && m.subtype === 'init') {
          c.sessions[name] = m.session_id;
          save();
        }
        for (const e of toEvents(m)) emit(c.number, { agent: name, ...e });
        if (m.type === 'result') {
          // The SDK's total is cumulative for the session (and a resumed session may carry its earlier turns):
          // count only what is new since the last total this session reported.
          const sid = c.sessions[name] ?? '';
          const seen = (c.costSeen ??= {});
          const total = m.total_cost_usd || 0;
          const before = seen[sid] ?? 0;
          const spent = total >= before ? total - before : total;
          seen[sid] = total;
          run.cost += spent;
          run.tokens = tokensOf(m.modelUsage);
          c.cost += spent;
          state.spend[today()] = (state.spend[today()] || 0) + spent;
          if (m.subtype === 'error_max_budget_usd') run.budget = left?.cap ?? 'card';
          // The day's cap crossed: every other session still running stops too.
          if (overDay())
            for (const other of live.values())
              if (other !== run && !other.budget) {
                other.budget = 'day';
                void other.q?.interrupt();
              }
          if (m.subtype === 'success' && m.structured_output) answer = m.structured_output as Answer;
          // After "Interrupt and tell", the owner's message runs as the next turn: keep the session open for it.
          // ponytail: a plain Send in the last instant of a turn may go unanswered; resend it.
          if (run.keep) run.keep = false;
          else input.end();
        }
      }
    } catch (e) {
      // A session that reached maxBudgetUsd reports its error_max_budget_usd result, then the SDK throws "Claude Code
      // returned an error result" as the process exits. That is the budget stop below, not an error on the card.
      if (!run.budget) throw e;
    }
  } finally {
    live.delete(c.number);
    // A read-only agent that changed the worktree anyway (a commit, an edited file): undo it and say so.
    if (before) {
      const after = await snapshotTree(c).catch(() => before);
      if (after !== before) {
        await undoChanges(c, before.split('\n')[0] ?? 'HEAD').catch(() => '');
        emit(c.number, {
          kind: 'progress',
          agent: name,
          text: `the ${name} is read-only but changed the worktree: its changes were undone`,
        });
      }
    }
    if (!talk) {
      c.running = null;
      release(name, c);
      c.timeline.push({
        stage: c.stage,
        agent: name,
        start: run.started,
        end: Date.now(),
        cost: run.cost,
        tokens: run.tokens,
        model: a.model,
        effort: a.effort,
      });
    }
    save();
    broadcast({ type: 'board' });
  }
  const min = Math.round((Date.now() - run.started) / 60000);
  const usage = `${String(min)} min · ${kTokens(run.tokens)} · ${usd(run.cost)} (${usd(c.cost)} so far)`;
  const hit = talk ? undefined : run.budget;
  if (hit === 'live') {
    emit(c.number, { kind: 'result', agent: name, text: `stopped at the live run's cap · ${usage}` });
    return null;
  }
  if (hit) {
    const which = hit === 'card' ? "card's" : "day's";
    emit(c.number, { kind: 'result', agent: name, text: `stopped by the ${which} budget · ${usage}` });
    await budgetStop(c, name, hit);
    return null;
  }
  if (!talk && answer)
    await comment(
      c.number,
      `Factory · ${c.stage} · ${name} (${a.model} · ${a.effort}) · ${answer.status} · ${usage}`,
    ).catch(() => {});
  return answer;
}
