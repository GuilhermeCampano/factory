// Triage: one Planner session sets the priority, size and type of every untriaged Inbox card, the factory adds those
// labels on GitHub, comments the row on each issue and logs the whole table in Activity. Labels the owner already set
// are never changed, and the owner's drag on the board still orders the Inbox (state.order wins over priority).
import { query } from '@anthropic-ai/claude-agent-sdk';
import { ANSWER } from './answer.js';
import { record } from './activity.js';
import { agents } from './crew.js';
import { inbox } from './runner.js';
import { agentEnv, readOnlyHooks } from './limits.js';
import { PLUGIN, ROOT, cfg } from './config.js';
import { commentOnce, gh, issues, repo } from './github.js';
import { PRIORITY, labelsFor, table, triageOf, type Row } from './rating.js';

import { broadcast, overBudget, save, state, today } from './state.js';
import { errText, type Item } from './types.js';

export function prompt(list: Item[]): string {
  const one = (i: Item) => {
    const has = triageOf(i.labels);
    const set = Object.entries(has)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
    return `### #${i.number} ${i.title}${set ? `\nAlready set by the owner: ${set}.` : ''}\n\n${(i.body || '').slice(0, 1500)}`;
  };
  return (
    `Repo ${cfg.repo}. Job: triage. High-impact areas: ${cfg.highImpact}.\n\n` +
    `Rate every issue below in one answer: \`triage\` with one row per issue.\n\n${list.map(one).join('\n\n')}`
  );
}

export let triaging = false;
export let lastTable: { at: number; rows: Row[]; text: string } | null = null;

/** Runs the Planner once over `list` (default: every untriaged Inbox card) and applies its answer. */
export async function triage(list: Item[]): Promise<{ rows: Row[]; error?: string }> {
  if (triaging) return { rows: [], error: 'Triage is already running.' };
  if (!list.length) return { rows: [] };
  if (overBudget()) return { rows: [], error: "Today's budget is spent." };
  triaging = true;
  broadcast({ type: 'board' });
  const a = agents.planner;
  // Marked as tried up front, so a failed run is not retried by Auto on every tick (the button retries).
  state.triaged = [...new Set([...(state.triaged ?? []), ...list.map((i) => i.number)])];
  save();
  record('planner', `Triaging ${String(list.length)} Inbox ${list.length === 1 ? 'card' : 'cards'}.`);
  try {
    let answer: { triage?: Row[] } | null = null;
    const input = inbox();
    input.push(prompt(list));
    const q = query({
      prompt: input,
      options: {
        cwd: ROOT,
        model: a.model,
        effort: a.effort,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: a.prompt },
        settingSources: ['project'],
        settings: { autoMemoryEnabled: false },
        tools: ['Read', 'Grep', 'Glob', 'Bash'],
        plugins: [{ type: 'local', path: PLUGIN }],
        strictMcpConfig: true,
        permissionMode: cfg.permissionMode,
        env: agentEnv('planner'),
        // Triage reads the main checkout: it may look, never change anything.
        disallowedTools: ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'],
        hooks: readOnlyHooks(),
        outputFormat: { type: 'json_schema', schema: ANSWER },
        ...(cfg.dailyBudgetUsd != null
          ? { maxBudgetUsd: Math.max(cfg.dailyBudgetUsd - (state.spend[today()] || 0), 0.01) }
          : {}),
      },
    });
    for await (const m of q)
      if (m.type === 'result') {
        state.spend[today()] = (state.spend[today()] || 0) + (m.total_cost_usd || 0);
        if (m.subtype === 'success' && m.structured_output) answer = m.structured_output;
        input.end();
      }
    const asked = new Set(list.map((i) => i.number));
    const rows = (answer?.triage ?? []).filter((r) => asked.has(r.number));
    const titles = new Map(list.map((i) => [i.number, i.title]));
    for (const r of rows) {
      const i = issues.find((x) => x.number === r.number);
      if (!i) continue;
      const add = labelsFor(r, i.labels);
      if (add.length) {
        await gh('issue', 'edit', String(r.number), ...repo, ...add.flatMap((l) => ['--add-label', l]));
        i.labels = [...i.labels, ...add];
        if (add.some((l) => PRIORITY.test(l))) i.priority = add.find((l) => PRIORITY.test(l)) ?? i.priority;
      }
      await commentOnce(
        r.number,
        'triage',
        `Factory · triage: ${r.priority}, size ${r.size.toUpperCase()}, ${r.type}. ${r.why}\n\nDrag the card on the board, or change the labels, to overrule it.`,
      ).catch(() => {});
    }
    const missed = list.filter((i) => !rows.some((r) => r.number === i.number)).map((i) => `#${String(i.number)}`);
    const text = table(rows, titles);
    lastTable = { at: Date.now(), rows, text };
    save();
    record(
      'planner',
      `Triaged ${String(rows.length)} ${rows.length === 1 ? 'card' : 'cards'}: ${rows.map((r) => `#${String(r.number)} ${r.priority} ${r.size.toUpperCase()} ${r.type}`).join(', ')}.${missed.length ? ` Not rated: ${missed.join(', ')}.` : ''}`,
    );
    return { rows };
  } catch (e) {
    record('planner', `Triage failed: ${errText(e)}`, { kind: 'error' });
    return { rows: [], error: errText(e) };
  } finally {
    triaging = false;
    broadcast({ type: 'board' });
  }
}
