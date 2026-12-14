// The crew: each agent's definition from agents/*.md, its MCP servers, and one card per agent at a time.
import fs from 'node:fs';
import path from 'node:path';
import type { EffortLevel, McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { CREW, type AgentDef, type AgentName, type Card } from './types.js';
import { DATA, HERE, PLAYWRIGHT, cfg, readJson } from './config.js';
import { broadcast } from './state.js';
import { AWS_DOCS_ARGS, AWS_DOCS_ENV } from './awsdocs.js';
import { DEFAULT_LIMIT, agentFree } from './concurrency.js';

// ---------- the crew ----------
// Each agent gets only what its frontmatter lists: its tools, its factory skills and its MCP servers.
export const list = (v: string | undefined) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
/** One agent's definition from agents/<name>.md: its frontmatter and the prompt below it. */
export function loadAgent(name: string): AgentDef {
  const file = path.join(HERE, 'agents', `${name}.md`);
  const parts = fs.readFileSync(file, 'utf8').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!parts) throw new Error(`${file} has no frontmatter`);
  const [, head = '', prompt = ''] = parts;
  const meta: Record<string, string | undefined> = {};
  for (const l of head.split('\n')) {
    const m = /^(\w+):\s*(.*)$/.exec(l);
    if (m?.[1]) meta[m[1]] = m[2];
  }
  const skills = list(meta.skills);
  const defaults = { model: meta.model ?? '', effort: meta.effort as EffortLevel, limit: DEFAULT_LIMIT };
  return {
    ...defaults,
    defaults,
    tools: [...list(meta.tools), ...(skills.length ? ['Skill'] : [])],
    skills,
    mcp: list(meta.mcp),
    prompt,
    readOnly: meta.access === 'read-only',
  };
}
export const agents = Object.fromEntries(CREW.map((name): [AgentName, AgentDef] => [name, loadAgent(name)])) as Record<
  AgentName,
  AgentDef
>;
/** Puts factory.json's `crew` choices over each agent's own file; the next session an agent starts uses them. */
export function applyCrew() {
  for (const name of CREW) Object.assign(agents[name], agents[name].defaults, cfg.crew?.[name] ?? {});
}
applyCrew();
/** The agents that may not change the code, git history, the PR or the issue. */
export const readOnlyAgents = () => CREW.filter((n) => agents[n].readOnly);
export const MCP: Record<string, (c: Card) => McpServerConfig> = {
  // A browser for checking screens; screenshots land in the card's evidence folder.
  playwright: (c) => ({
    type: 'stdio',
    command: process.execPath,
    args: [PLAYWRIGHT, '--headless', '--isolated', '--output-dir', evidenceDir(c.number)],
  }),
  // AWS documentation and skills for the Planner and Reviewer: read-only, unsigned, no account (src/awsdocs.ts).
  'aws-docs': () => ({ type: 'stdio', command: 'uvx', args: AWS_DOCS_ARGS, env: AWS_DOCS_ENV }),
};
export const evidenceDir = (n: number) => path.join(DATA, 'evidence', String(n));
export const readEvidence = (n: number) =>
  readJson<Record<string, unknown> | null>(path.join(evidenceDir(n), 'evidence.json'), null);

// Each agent works on up to its limit of cards at once (factory.json `crew.<agent>.limit`, default 1, src/concurrency.ts);
// past it, a card waits its turn for the agent its stage needs.
export const busy = Object.fromEntries(CREW.map((a) => [a, []])) as unknown as Record<AgentName, number[]>; // agent -> card numbers
export const waiting = Object.fromEntries(CREW.map((a) => [a, []])) as unknown as Record<AgentName, (() => void)[]>;
export async function acquire(name: AgentName, c: Card) {
  while (!agentFree(busy[name].length, agents[name].limit)) {
    c.queuedFor = name;
    broadcast({ type: 'board' });
    await new Promise<void>((r) => waiting[name].push(r));
  }
  c.queuedFor = null;
  busy[name].push(c.number);
}
export function release(name: AgentName, c: Card) {
  busy[name] = busy[name].filter((n) => n !== c.number);
  waiting[name].shift()?.();
}
/** A raised limit counts at once: wake as many waiting cards as there are new slots. */
export function wakeWaiting() {
  for (const name of CREW)
    for (let free = agents[name].limit - busy[name].length; free > 0 && waiting[name].length; free--)
      waiting[name].shift()?.();
}
