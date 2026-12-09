#!/usr/bin/env node
// Software factory: sets a repo up on first run, then serves its board and runs the crew.
// Usage: factory [repo path]   (default: the current folder)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type {
  EffortLevel,
  McpServerConfig,
  PermissionMode,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

// ---------- types ----------
/** factory.json, with the defaults filled in. */
interface Config {
  repo: string;
  base: string;
  setup: string;
  verify: string[];
  devServer: string;
  inboxLabel: string;
  permissionMode: PermissionMode;
  maxFixRounds: number;
  dailyBudgetUsd: number | null;
  highImpact: string;
  port: number;
}
/** An open issue as `gh issue list --json` gives it. */
interface GhIssue {
  number: number;
  title: string;
  url: string;
  labels: { name: string }[];
  body: string | null;
}
/** An issue as the board sees it: its code split off its title, its priority and dependencies read. */
interface Item {
  number: number;
  title: string;
  code: string;
  url: string;
  body?: string;
  labels: string[];
  priority: string;
  waitsFor?: number[];
  dependsOn?: number[];
}
interface Story {
  number: number;
  code: string;
  title: string;
  closed: boolean;
}
interface Epic {
  number: number;
  title: string;
  code: string;
  url: string;
  body: string;
  stories: Story[];
}
interface Question {
  type?: string;
  text: string;
  options?: string[];
  recommended?: number;
}
interface Waiting {
  title: string;
  kind: 'questions' | 'approve';
  from: AgentName | undefined;
  questions: Question[];
  at: string;
}
type Stage = 'plan' | 'build' | 'review' | 'verify' | 'handoff' | 'merge' | 'done';
interface Check {
  name: string;
  status: string;
  url: string;
}
/** One record per card the factory took, saved in .factory/state.json. */
interface Card {
  number: number;
  title: string;
  code: string;
  url: string;
  change: string;
  spec?: string;
  branch: string;
  worktree: string;
  stage: Stage;
  sessions: Partial<Record<AgentName, string>>;
  timeline: { stage: Stage; agent: AgentName; start: number; end: number }[];
  fixRounds: number;
  cost: number;
  queuedFor?: AgentName | null;
  lastAgent?: AgentName;
  waiting?: Waiting | null;
  answer?: string | null;
  approved?: boolean;
  paused?: boolean;
  error?: string | null;
  impact?: string;
  summary?: string;
  pr?: number;
  review?: string;
  verified?: string;
  evidence?: string;
  diff?: { added: number; removed: number; files: number };
  checks?: Check[];
  ci?: 'failing' | 'passing' | 'pending';
  doneAt?: number;
}
interface State {
  cards: Record<number, Card>;
  order: number[];
  spend: Record<string, number>;
  auto?: boolean;
}
/** The structured answer every agent gives at the end of a stage (see ANSWER). */
interface Answer {
  status: string;
  summary: string;
  impact?: 'high' | 'medium' | 'low';
  impactReason?: string;
  pr?: number;
  evidence?: string;
  items?: string[];
  cases?: unknown[];
  found?: string[];
  ran?: string[];
  code?: unknown[];
  questions?: Question[];
}
/** One line of a card's log, .factory/log/<n>.jsonl. */
interface LogEvent {
  at?: number;
  kind: 'start' | 'user' | 'text' | 'tool' | 'progress' | 'result' | 'stop' | 'error';
  text: string;
  agent?: AgentName;
  about?: string;
  detail?: string;
  sub?: boolean;
}
interface AgentDef {
  model: string;
  effort: EffortLevel;
  tools: string[];
  skills: string[];
  mcp: string[];
  prompt: string;
}
interface Inbox extends AsyncIterable<SDKUserMessage> {
  push(text: string): void;
  end(): void;
}
/** A running agent session on a card. */
interface Run {
  agent: AgentName;
  input: Inbox;
  started: number;
  keep: boolean;
  last: string;
  q?: Query;
}
/** A failed `gh` or `git` call carries what the command said on stderr. */
const errText = (e: unknown): string =>
  e instanceof Error ? (e as Error & { stderr?: string }).stderr || e.message : String(e);

const exec = promisify(execFile);
// The package root: agents/, plugin/ and public/ sit beside dist/, where this file is compiled to.
const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// `factory idea [what]` opens the owner's own Claude Code session with the factory's skills, on /factory:idea.
if (process.argv[2] === 'idea') {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(
    'claude',
    ['--plugin-dir', path.join(HERE, 'plugin'), `/factory:idea ${process.argv.slice(3).join(' ')}`.trim()],
    { stdio: 'inherit' },
  );
  process.exit(r.status ?? 1);
}
const ROOT = path.resolve(process.argv[2] || process.cwd());
const PLUGIN = path.join(HERE, 'plugin'); // the factory's own skills, loaded into each agent session
const PLAYWRIGHT = path.join(path.dirname(createRequire(import.meta.url).resolve('@playwright/mcp')), 'cli.js');
const sh = async (cmd: string, args: string[], cwd = ROOT): Promise<string> =>
  (await exec(cmd, args, { cwd, maxBuffer: 64 << 20 })).stdout.trim();
const readJson = <T>(f: string, fallback: T): T =>
  fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as T) : fallback;

// ---------- first run: factory.json, .gitignore ----------
async function setUp() {
  const file = path.join(ROOT, 'factory.json');
  if (!fs.existsSync(file)) {
    const repo = await sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']).catch(() => {
      throw new Error(`${ROOT} is not a GitHub repo gh can see: run this inside a clone, after \`gh auth login\``);
    });
    const scripts = readJson<{ scripts?: Record<string, string> }>(path.join(ROOT, 'package.json'), {}).scripts || {};
    const has = (f: string) => fs.existsSync(path.join(ROOT, f));
    const head = await sh('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => 'origin/main');
    const cfg = {
      repo,
      base: head.replace(/^origin\//, ''),
      setup: has('pnpm-lock.yaml')
        ? 'pnpm install --frozen-lockfile'
        : has('yarn.lock')
          ? 'yarn install --frozen-lockfile'
          : has('package-lock.json')
            ? 'npm ci'
            : '',
      verify: ['typecheck', 'lint', 'test']
        .filter((k) => scripts[k])
        .map((k) => (k === 'test' ? 'npm test' : `npm run ${k}`)),
      devServer: scripts.dev ? 'npm run dev' : '',
      dailyBudgetUsd: null,
    };
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
    console.log(`Wrote factory.json for ${repo}: check its verify commands, then commit it.`);
  }
  const ignore = path.join(ROOT, '.gitignore');
  const text = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (!/^\/?\.factory\/?$/m.test(text))
    fs.appendFileSync(ignore, `${text && !text.endsWith('\n') ? '\n' : ''}.factory/\n`);
}
await setUp();

const cfg: Config = {
  repo: '',
  base: 'main',
  setup: '',
  verify: [],
  devServer: '',
  inboxLabel: '',
  permissionMode: 'auto',
  maxFixRounds: 2,
  dailyBudgetUsd: null,
  highImpact: 'data writes, sync, auth, permissions, quotas or limits, money, infra, public API contracts',
  port: 4400,
  ...readJson<Partial<Config>>(path.join(ROOT, 'factory.json'), {}),
};
if (process.env.FACTORY_PORT) cfg.port = Number(process.env.FACTORY_PORT);
const DATA = path.join(ROOT, '.factory');
fs.mkdirSync(path.join(DATA, 'log'), { recursive: true });

// ---------- GitHub ----------
const gh = (...args: string[]) => sh('gh', args);
const repo = ['--repo', cfg.repo];
const comment = (n: number, body: string) => gh('issue', 'comment', String(n), ...repo, '--body', body);
const label = (n: number, add: boolean) =>
  gh('issue', 'edit', String(n), ...repo, add ? '--add-label' : '--remove-label', 'factory:needs-human').catch(
    () => {},
  );
await gh('label', 'create', 'factory:needs-human', ...repo, '--color', 'D93F0B').catch(() => {}); // already there
// factory:idea turns an idea into an epic: a parent issue labelled `epic`, whose sub-issues are the stories.
// The label must exist before the skill creates the parent, or the parent lands unlabelled and Auto builds it as a story.
await gh(
  'label',
  'create',
  'epic',
  ...repo,
  '--color',
  '8B5CF6',
  '--description',
  'A parent issue: its sub-issues are the stories',
).catch(() => {});
// `idea` is the label epics had before; parents that still carry it count as epics.
const isEpic = (i: Item) => i.labels.includes('epic') || i.labels.includes('idea');

// factory:idea gives each epic a short acronym and prefixes its stories "ACRONYM-01: …" (the epic itself just "ACRONYM: …").
// Strip that prefix off here so every other piece of code sees a plain title, and carry the code as its own field for the board's chip.
const CODE = /^([A-Z][A-Z0-9]{1,4}(?:-\d{1,3})?):\s*/;
const splitCode = (title: string | undefined): { code: string; title: string } => {
  const m = CODE.exec(title || '');
  return m ? { code: m[1] ?? '', title: (title ?? '').slice(m[0].length) } : { code: '', title: title || '' };
};

const PRIORITY = /^(?:priority[\s:/-]*)?p([0-3])$/i;
let issues: Item[] = [];
let epics: Epic[] = [];
async function refreshIssues() {
  const list = JSON.parse(
    await gh('issue', 'list', ...repo, '--state', 'open', '--limit', '500', '--json', 'number,title,url,labels,body'),
  ) as GhIssue[];
  const open = new Set(list.map((i) => i.number));
  issues = list.map((i) => {
    const labels = i.labels.map((l) => l.name);
    const p = labels.map((l) => l.match(PRIORITY)).find(Boolean);
    // "Depends on: #12, #14" lines (factory:idea writes them): the card waits until those issues close.
    const deps = [...(i.body || '').matchAll(/^\s*Depends on:(.*)$/gim)].flatMap((m) =>
      [...(m[1] ?? '').matchAll(/#(\d+)/g)].map((d) => Number(d[1])),
    );
    const { code, title } = splitCode(i.title);
    return {
      number: i.number,
      title,
      code,
      url: i.url,
      body: i.body || '',
      labels,
      priority: p ? `P${p[1]}` : '',
      waitsFor: deps.filter((d) => open.has(d)),
      dependsOn: deps,
    };
  });
  // An epic (factory:idea's parent issue) is not a card: its stories, its sub-issues, are.
  epics = await Promise.all(
    issues.filter(isEpic).map(async (i) => {
      const subs: { number: number; title: string; state: string }[] = await gh(
        'api',
        `repos/${cfg.repo}/issues/${i.number}/sub_issues`,
      )
        .then((s) => JSON.parse(s) as { number: number; title: string; state: string }[])
        .catch(() => []);
      return {
        number: i.number,
        title: i.title,
        code: i.code,
        url: i.url,
        body: i.body ?? '',
        stories: subs.map((x) => ({ number: x.number, ...splitCode(x.title), closed: x.state === 'closed' })),
      };
    }),
  );
  // Cards the factory took keep their place after their issue closes (merged → Done).
  for (const c of Object.values(state.cards))
    if (!issues.some((i) => i.number === c.number))
      issues.push({ number: c.number, title: c.title, code: c.code || '', url: c.url, labels: [], priority: '' });
  broadcast({ type: 'board' });
}

// ---------- state: one record per card the factory took, the Inbox order, spend per day ----------
const STATE = path.join(DATA, 'state.json');
const state: State = { cards: {}, order: [], spend: {}, ...readJson<Partial<State>>(STATE, {}) };
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
const today = () => new Date().toISOString().slice(0, 10);
const overBudget = () => cfg.dailyBudgetUsd != null && (state.spend[today()] || 0) >= cfg.dailyBudgetUsd;
let auto = !!state.auto; // survives a restart of the board

function card(n: number): Card {
  if (!state.cards[n]) {
    const it: Partial<Item> = issues.find((i) => i.number === n) || {};
    const slug = (it.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '');
    const change = `issue-${n}${slug ? '-' + slug : ''}`;
    state.cards[n] = {
      number: n,
      title: it.title ?? '',
      code: it.code || '',
      url: it.url ?? '',
      change,
      spec: `docs/specs/${change}.md`,
      branch: `feature/${change}`,
      worktree: path.join(DATA, 'worktrees', change),
      stage: 'plan',
      sessions: {},
      timeline: [],
      fixRounds: 0,
      cost: 0,
    };
  }
  return state.cards[n];
}

// ---------- live events ----------
const clients = new Set<http.ServerResponse>();
function broadcast(msg: object) {
  const line = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(line);
}
function emit(n: number, ev: LogEvent) {
  const e = { at: Date.now(), ...ev };
  fs.appendFileSync(path.join(DATA, 'log', `${n}.jsonl`), JSON.stringify(e) + '\n');
  const run = live.get(n);
  if (run && ['text', 'tool', 'progress'].includes(e.kind)) run.last = (e.about || e.text).split('\n')[0] ?? ''; // a command's own description reads better than the command
  broadcast({ type: 'event', n, e });
}
function readLog(n: number): LogEvent[] {
  const f = path.join(DATA, 'log', `${n}.jsonl`);
  return fs.existsSync(f)
    ? fs
        .readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .slice(-800)
        .map((l) => JSON.parse(l) as LogEvent)
    : [];
}

// ---------- the crew ----------
// Each agent gets only what its frontmatter lists: its tools, its factory skills and its MCP servers.
const CREW = ['planner', 'builder', 'reviewer', 'verifier'] as const;
type AgentName = (typeof CREW)[number];
const isAgent = (x: unknown): x is AgentName => CREW.includes(x as AgentName);
const list = (v: string | undefined) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const agents = Object.fromEntries(
  CREW.map((name): [AgentName, AgentDef] => {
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
    return [
      name,
      {
        model: meta.model ?? '',
        effort: meta.effort as EffortLevel,
        tools: [...list(meta.tools), ...(skills.length ? ['Skill'] : [])],
        skills,
        mcp: list(meta.mcp),
        prompt,
      },
    ];
  }),
) as Record<AgentName, AgentDef>;
const MCP: Record<string, (c: Card) => McpServerConfig> = {
  // A browser for checking screens; screenshots land in the card's evidence folder.
  playwright: (c) => ({
    type: 'stdio',
    command: process.execPath,
    args: [PLAYWRIGHT, '--headless', '--isolated', '--output-dir', evidenceDir(c.number)],
  }),
};
const evidenceDir = (n: number) => path.join(DATA, 'evidence', String(n));
const readEvidence = (n: number) =>
  readJson<Record<string, unknown> | null>(path.join(evidenceDir(n), 'evidence.json'), null);

// One card per agent at a time: a card waits its turn for the agent its stage needs.
const busy: Partial<Record<AgentName, number>> = {}; // agent -> card number
const waiting = Object.fromEntries(CREW.map((a) => [a, []])) as unknown as Record<AgentName, (() => void)[]>;
async function acquire(name: AgentName, c: Card) {
  while (busy[name] !== undefined) {
    c.queuedFor = name;
    broadcast({ type: 'board' });
    await new Promise<void>((r) => waiting[name].push(r));
  }
  c.queuedFor = null;
  busy[name] = c.number;
}
function release(name: AgentName) {
  busy[name] = undefined;
  waiting[name].shift()?.();
}

const ANSWER = {
  type: 'object',
  required: ['status', 'summary'],
  properties: {
    status: {
      type: 'string',
      enum: ['ready', 'questions', 'blocked', 'built', 'fixed', 'question', 'clean', 'blockers', 'pass', 'fail'],
    },
    summary: { type: 'string' },
    impact: { type: 'string', enum: ['high', 'medium', 'low'] },
    impactReason: { type: 'string' },
    pr: { type: 'integer' },
    evidence: { type: 'string' },
    items: { type: 'array', items: { type: 'string' } },
    // The verifier's cases, saved for the card's evidence page.
    cases: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'text', 'result'],
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: ['happy', 'bad', 'edge'] },
          text: { type: 'string' },
          check: { type: 'string' },
          result: { type: 'string', enum: ['pass', 'fail', 'manual'] },
          proof: { type: 'string' },
          shots: { type: 'array', items: { type: 'string' } },
          wire: { type: 'string' }, // the requests and answers that prove it
          data: { type: 'string' }, // what the store held before and after: rows, keys or files, only what changed
        },
      },
    },
    found: { type: 'array', items: { type: 'string' } },
    // What the run used (commands, dev server, widths, stack), and the code that decides the outcomes.
    ran: { type: 'array', items: { type: 'string' } },
    code: {
      type: 'array',
      items: {
        type: 'object',
        required: ['file', 'snippet'],
        properties: { file: { type: 'string' }, why: { type: 'string' }, snippet: { type: 'string' } },
      },
    },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['text', 'options'],
        properties: {
          type: { type: 'string' },
          text: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          recommended: { type: 'integer' },
        },
      },
    },
  },
};

// A message queue the SDK reads as its prompt, so the owner can talk to a running agent.
function inbox(): Inbox {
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

const live = new Map<number, Run>(); // card number -> its running session
type ToolInput = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const brief = (i: ToolInput = {}) =>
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
const full = (i: ToolInput = {}) =>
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

function toEvents(m: SDKMessage): LogEvent[] {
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
async function runAgent(
  c: Card,
  name: AgentName,
  prompt: string,
  { resume, talk = false }: { resume?: string | undefined; talk?: boolean } = {},
): Promise<Answer | null> {
  if (!talk) await acquire(name, c);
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

// ---------- stops: what lands on the owner's desk ----------
async function stop(c: Card, title: string, questions: Question[] = [], kind: Waiting['kind'] = 'questions') {
  // Agents sometimes letter their own options ("(a) …"); the board and the comment add the letters.
  questions = questions.map((q) => ({
    ...q,
    options: (q.options ?? []).map((o: string) => o.replace(/^\s*\(?[a-z]\)\s+/i, '')),
  }));
  const lines = questions.map(
    (q, i) =>
      `${i + 1}. ${q.type ? `[${q.type}] ` : ''}${q.text}\n${(q.options || []).map((o, j) => `   ${String.fromCharCode(97 + j)}) ${o}${j === q.recommended ? ' (recommended)' : ''}`).join('\n')}`,
  );
  c.waiting = { title, kind, from: c.lastAgent, questions, at: new Date().toISOString() };
  save();
  await comment(
    c.number,
    `Factory · needs you · ${title}\n\n${lines.join('\n\n')}\n\nReply on the board or in a comment, e.g. \`1b 2a\`, \`all recommended\` or \`approve\`.`,
  );
  await label(c.number, true);
  emit(c.number, { kind: 'stop', text: title });
}

async function answerStop(c: Card, text: string, { post = true } = {}) {
  if (!c.waiting) return;
  if (post) await comment(c.number, text);
  await label(c.number, false);
  if (c.waiting.kind === 'approve' && /^\s*(1?a\b|approve)/i.test(text)) {
    c.approved = true;
    c.stage = 'build';
  } else c.answer = text;
  c.waiting = null;
  save();
  emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
  void drive(c.number);
}

// ---------- the pipeline ----------
const ctx = (c: Card) =>
  `Repo ${cfg.repo}. Issue #${c.number}. Change \`${c.change}\`. Spec \`${specPath(c)}\`. Base branch ${cfg.base}.`;
const specPath = (c: Card) => c.spec || `docs/specs/${c.change}.md`;

let gitChain: Promise<unknown> = Promise.resolve(); // worktree changes in the main checkout, one at a time
function inMainCheckout<T>(fn: () => Promise<T>): Promise<T> {
  const next = gitChain.catch(() => {}).then(fn);
  gitChain = next;
  return next;
}
function ensureWorktree(c: Card) {
  return inMainCheckout(async () => {
    if (fs.existsSync(c.worktree)) return;
    await sh('git', ['fetch', 'origin', cfg.base]);
    const exists = await sh('git', ['branch', '--list', c.branch]);
    await sh('git', [
      'worktree',
      'add',
      ...(exists ? [c.worktree, c.branch] : ['-b', c.branch, c.worktree, `origin/${cfg.base}`]),
    ]);
    if (cfg.setup) await sh('sh', ['-c', cfg.setup], c.worktree);
  });
}

// The owner's answer to a review, verify or stuck stop goes to the builder as a fix, with one more round allowed.
function ownerFix(c: Card) {
  const a = c.answer;
  c.answer = null;
  c.fixRounds = Math.min(c.fixRounds, cfg.maxFixRounds - 1);
  return fix(c, [`The owner decided: ${a}`]);
}

async function fix(c: Card, items: string[]): Promise<void> {
  if (c.fixRounds >= cfg.maxFixRounds)
    return stop(c, `stuck after ${c.fixRounds} fix rounds`, [
      {
        text: `Still failing:\n${items.join('\n')}\n\nReply with what the builder should do, or fix it on the branch yourself and reply "fixed".`,
        options: [],
      },
    ]);
  c.fixRounds++;
  const r = await runAgent(
    c,
    'builder',
    `${ctx(c)} PR #${c.pr}. Job: fix.\n\n${items.map((x) => `- ${x}`).join('\n')}\n\nVerify commands:\n${cfg.verify.join('\n')}`,
    { resume: c.sessions.builder },
  );
  if (!r) return;
  if (r.status === 'fixed' || r.status === 'built') c.stage = 'review';
  else await stop(c, `fix ${r.status}`, r.questions || []);
}

const STAGES: Partial<Record<Stage, (c: Card) => Promise<void>>> = {
  async plan(c) {
    await ensureWorktree(c);
    const prompt = c.answer
      ? `${ctx(c)} Job: replan. The owner answered:\n\n${c.answer}`
      : `${ctx(c)} Job: plan. High-impact areas: ${cfg.highImpact}.`;
    const r = await runAgent(c, 'planner', prompt, { resume: c.answer ? c.sessions.planner : undefined });
    c.answer = null;
    if (!r) return;
    c.impact = r.impact;
    c.summary = r.summary;
    if (r.status !== 'ready') return stop(c, r.status === 'blocked' ? 'blocked' : 'plan questions', r.questions || []);
    if (r.impact === 'high' && !c.approved) {
      return stop(
        c,
        'approve the plan',
        [
          {
            text: `${r.summary}\n\nHigh impact: ${r.impactReason || ''}`,
            options: ['approve', 'replan with my notes'],
            recommended: 0,
          },
        ],
        'approve',
      );
    }
    c.stage = 'build';
  },
  async build(c) {
    const r = c.answer
      ? await runAgent(c, 'builder', `${ctx(c)} Job: answer. The owner answered:\n\n${c.answer}`, {
          resume: c.sessions.builder,
        })
      : await runAgent(c, 'builder', `${ctx(c)} Job: build.\n\nVerify commands:\n${cfg.verify.join('\n')}`);
    c.answer = null;
    if (!r) return;
    if (r.pr) c.pr = r.pr;
    if (r.status !== 'built' && r.status !== 'fixed') return stop(c, `build ${r.status}`, r.questions || []);
    c.stage = 'review';
  },
  async review(c) {
    if (c.answer) return ownerFix(c);
    const r = await runAgent(c, 'reviewer', `${ctx(c)} PR #${c.pr}. Impact: ${c.impact || 'not set'}.`);
    if (!r) return;
    c.review = r.summary;
    if (r.status === 'clean') c.stage = 'verify';
    else if (r.status === 'blockers') await fix(c, r.items || []);
    else await stop(c, 'review questions', r.questions || []);
  },
  async verify(c) {
    if (c.answer) return ownerFix(c);
    let r = await runAgent(
      c,
      'verifier',
      `${ctx(c)} PR #${c.pr}.\n\nVerify commands:\n${cfg.verify.join('\n')}\n\nDev server: ${cfg.devServer || 'none'}\n\nEvidence folder: ${evidenceDir(c.number)}`,
    );
    // A verdict with no cases leaves the evidence page empty (seen on a real run): ask once more in the same session.
    if (r && !r.cases?.length)
      r =
        (await runAgent(
          c,
          'verifier',
          'Your answer had no `cases`. Send the same answer again with every case you ran in `cases`, and what the run used in `ran`.',
          { resume: c.sessions.verifier },
        )) || r;
    if (!r) return;
    c.verified = r.summary;
    fs.mkdirSync(evidenceDir(c.number), { recursive: true });
    fs.writeFileSync(
      path.join(evidenceDir(c.number), 'evidence.json'),
      JSON.stringify(
        {
          number: c.number,
          title: c.title,
          pr: c.pr,
          spec: specPath(c),
          at: new Date().toISOString(),
          round: c.fixRounds,
          status: r.status,
          summary: r.summary,
          cases: r.cases || [],
          found: r.found || [],
          ran: r.ran || [],
          code: r.code || [],
        },
        null,
        2,
      ),
    );
    if (r.status !== 'pass') return fix(c, r.items || []);
    c.evidence = r.evidence;
    c.stage = 'handoff';
  },
  async handoff(c) {
    const pr = String(c.pr);
    const body = (await gh('pr', 'view', pr, ...repo, '--json', 'body', '-q', '.body')).replace(
      /\n## Evidence[\s\S]*$/,
      '',
    );
    await gh(
      'pr',
      'edit',
      pr,
      ...repo,
      '--body',
      `${body}\n\n## Evidence\n\n${c.evidence || ''}\n\nScreenshots and every case's proof: the evidence page on the factory board (\`/evidence?n=${c.number}\`).`,
    );
    await gh('pr', 'ready', pr, ...repo);
    await comment(
      c.number,
      `Factory · ready for you · PR #${pr}\n\nReviewed and verified (${c.fixRounds} fix rounds, $${c.cost.toFixed(2)}). Read the walkthrough on the PR and merge when CI is green.`,
    );
    emit(c.number, { kind: 'stop', text: `ready to merge · PR #${pr}` });
    c.stage = 'merge';
  },
};

const driving = new Set<number>();
async function drive(n: number) {
  if (driving.has(n) || live.has(n)) return;
  driving.add(n);
  const c = card(n);
  c.paused = false;
  c.error = null;
  try {
    // A stage can stop the card (waiting) or the owner can pause it while the stage runs: check after each one.
    const held = () => !!c.waiting || !!c.paused;
    for (let step = STAGES[c.stage]; step && !held(); step = STAGES[c.stage]) {
      await step(c);
      save();
      broadcast({ type: 'board' });
    }
  } catch (e) {
    c.error = errText(e).slice(0, 2000);
    emit(n, { kind: 'error', text: c.error });
    c.paused = true;
    save();
  } finally {
    driving.delete(n);
    broadcast({ type: 'board' });
    if (auto) setTimeout(() => void tick(), 1000);
  }
}

// ---------- the loop ----------
function inboxCards() {
  const rank = (i: Item) => {
    const k = state.order.indexOf(i.number);
    return k < 0 ? 1e6 : k;
  };
  return issues
    .filter((i) => !state.cards[i.number] && !isEpic(i) && (!cfg.inboxLabel || i.labels.includes(cfg.inboxLabel)))
    .sort((a, b) => rank(a) - rank(b) || (a.priority || 'P9').localeCompare(b.priority || 'P9') || a.number - b.number);
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await refreshIssues();
    for (const c of Object.values(state.cards)) {
      // An owner reply posted on GitHub releases a stop.
      if (c.waiting) {
        const { comments } = JSON.parse(await gh('issue', 'view', String(c.number), ...repo, '--json', 'comments')) as {
          comments: { body: string; createdAt: string }[];
        };
        const since = c.waiting.at;
        const reply = comments.findLast((m) => m.createdAt > since && !m.body.startsWith('Factory ·'));
        if (reply) await answerStop(c, reply.body, { post: false });
      }
      // A draft or ready PR: follow its quality gates (lint, unit, e2e, ...) from Build onward, and move the card to Done once merged.
      if (c.pr && c.stage !== 'done') {
        const pr = JSON.parse(
          await gh(
            'pr',
            'view',
            String(c.pr),
            ...repo,
            '--json',
            'state,statusCheckRollup,additions,deletions,changedFiles',
          ),
        ) as {
          state: string;
          additions?: number;
          deletions?: number;
          changedFiles?: number;
          statusCheckRollup?: {
            name?: string;
            context?: string;
            conclusion?: string;
            state?: string;
            detailsUrl?: string;
            targetUrl?: string;
          }[];
        };
        c.diff = { added: pr.additions || 0, removed: pr.deletions || 0, files: pr.changedFiles || 0 };
        c.checks = (pr.statusCheckRollup || []).map((k) => ({
          name: k.name || k.context || 'check',
          status: (k.conclusion || k.state || '').toLowerCase() || 'pending',
          url: k.detailsUrl || k.targetUrl || '',
        }));
        const statuses = (c.checks ?? []).map((k) => k.status.toUpperCase());
        c.ci = statuses.some((k) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT'].includes(k))
          ? 'failing'
          : statuses.every((k) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(k))
            ? 'passing'
            : 'pending';
        if (pr.state === 'MERGED') {
          c.stage = 'done';
          c.doneAt = Date.now();
          await inMainCheckout(() => sh('git', ['worktree', 'remove', '--force', c.worktree]).catch(() => ''));
          emit(c.number, { kind: 'stop', text: `merged · PR #${c.pr}` });
        }
        save();
      }
    }
    broadcast({ type: 'board' });
    if (!auto) return;
    // Carry on every card that is mid-way; the agent queues keep it to one card per agent.
    for (const c of Object.values(state.cards))
      if (STAGES[c.stage] && !c.waiting && !c.paused && !driving.has(c.number)) void drive(c.number);
    // Take a new card when the planner is free and no card waits for it.
    const plannerFree =
      busy.planner === undefined &&
      !Object.values(state.cards).some((c) => c.stage === 'plan' && driving.has(c.number));
    if (plannerFree && !overBudget()) {
      const next = inboxCards().find((i) => !i.waitsFor?.length);
      if (next) void drive(next.number);
    }
  } catch (e) {
    console.error('tick:', errText(e));
  } finally {
    ticking = false;
  }
}

// ---------- what the page reads ----------
const COLUMNS = ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];
const COLUMN: Record<Stage, string> = {
  plan: 'Plan',
  build: 'Build',
  review: 'Review',
  verify: 'Verify',
  handoff: 'Merge',
  merge: 'Merge',
  done: 'Done',
};

// The planner's spec: "## Tasks" and "## QA matrix" are checklists; "## Why" is the summary.
// The spec on the card's branch; once merged and its worktree is gone, the copy kept in the repo.
function readSpec(c: Card): string {
  const f = [path.join(c.worktree, specPath(c)), path.join(ROOT, specPath(c))].find((x) => fs.existsSync(x));
  return f ? fs.readFileSync(f, 'utf8') : '';
}

interface Task {
  text: string;
  done: boolean;
}
interface QaCase {
  id: string;
  text: string;
  check: string;
  done: boolean;
}
function readTasks(c: Card): { tasks: Task[]; qa: QaCase[] } {
  const out: { tasks: Task[]; qa: QaCase[] } = { tasks: [], qa: [] };
  let section = '';
  for (const line of readSpec(c).split('\n')) {
    if (/^#+\s/.test(line)) section = /^#+\s*QA matrix/i.test(line) ? 'qa' : /^#+\s*Tasks/i.test(line) ? 'tasks' : '';
    const m = section && line.match(/^\s*- \[([ xX])\]\s+(.*)$/);
    if (!m) continue;
    const done = m[1] !== ' ';
    if (section === 'tasks') {
      out.tasks.push({ text: m[2] ?? '', done });
      continue;
    }
    const q = (m[2] ?? '').match(/^([A-Z]\d+)\s+(.*?)(?:\s*\(check:\s*([^)]+)\))?$/);
    out.qa.push({ id: q?.[1] ?? '', text: q ? (q[2] ?? '') : (m[2] ?? ''), check: q?.[3] || '', done });
  }
  return out;
}

function readProposal(c: Card): string {
  const why = readSpec(c).match(/^##\s*Why\s*\n+([\s\S]*?)(?:\n##\s|$)/m);
  return why ? (why[1]?.trim().split('\n\n')[0] ?? '') : '';
}

function summary(i: Item) {
  const c = state.cards[i.number];
  const run = live.get(i.number);
  const t = c && ['build', 'review', 'verify'].includes(c.stage) ? readTasks(c) : null;
  return {
    number: i.number,
    title: i.title,
    code: i.code || '',
    url: i.url,
    priority: i.priority,
    waitsFor: c ? [] : i.waitsFor || [],
    column: c ? COLUMN[c.stage] || 'Plan' : 'Inbox',
    stage: c?.stage || null,
    agent: run?.agent || c?.queuedFor || null,
    working: !!run,
    queued: !run && !!c?.queuedFor,
    last: run?.last || '',
    waiting: c?.waiting || null,
    paused: !!c?.paused,
    error: c?.error || null,
    progress: t && t.tasks.length ? { done: t.tasks.filter((x) => x.done).length, total: t.tasks.length } : null,
    pr: c?.pr || null,
    ci: c?.ci || null,
    checks: c?.checks || [],
    impact: c?.impact || null,
    cost: c?.cost || 0,
    fixRounds: c?.fixRounds || 0,
    doneAt: c?.doneAt || 0,
    reviews: c?.timeline.filter((x) => x.agent === 'reviewer').length || 0,
  };
}

function boardView() {
  const cards = [...inboxCards(), ...issues.filter((i) => state.cards[i.number])].map(summary);
  const oldDone = cards
    .filter((c) => c.column === 'Done')
    .sort((a, b) => b.doneAt - a.doneAt)
    .slice(10);
  return {
    repo: cfg.repo,
    auto,
    spentToday: state.spend[today()] || 0,
    budget: cfg.dailyBudgetUsd,
    columns: COLUMNS,
    crew: CREW.map((name) => {
      const n = busy[name];
      return {
        name,
        model: agents[name].model,
        effort: agents[name].effort,
        card: n ?? null,
        title: n != null ? state.cards[n]?.title : null,
        doing: n != null ? live.get(n)?.last || '' : '',
        queue: waiting[name].length,
      };
    }),
    cards: cards.filter((c) => !oldDone.includes(c)),
    epics: epics.map((d) => ({
      ...d,
      body: undefined,
      stories: d.stories.map((x) => {
        const card = cards.find((k) => k.number === x.number);
        return {
          ...x,
          column: card?.column || (x.closed ? 'Closed' : 'Inbox'),
          waitsFor: card?.waitsFor || [],
          dependsOn: issues.find((i) => i.number === x.number)?.dependsOn || [],
        };
      }),
    })),
  };
}

function cardView(n: number) {
  const i: Item = issues.find((x) => x.number === n) || {
    number: n,
    title: '',
    code: '',
    url: '',
    labels: [],
    priority: '',
  };
  const c = state.cards[n];
  const epic = epics.find((d) => d.stories.some((x) => x.number === n));
  const about = {
    body: i.body || '',
    epic: epic ? { number: epic.number, title: epic.title, code: epic.code } : null,
    waitsForTitles: Object.fromEntries(
      (i.waitsFor || []).map((d) => [d, issues.find((x) => x.number === d)?.title || '']),
    ),
  };
  if (!c) return { ...summary(i), ...about, tasks: [], qa: [], timeline: [] };
  const session = c.lastAgent && c.sessions[c.lastAgent];
  return {
    ...summary(i),
    ...readTasks(c),
    change: c.change,
    spec: specPath(c),
    branch: c.branch,
    proposal: readProposal(c) || c.summary || '',
    timeline: c.timeline,
    evidence: c.evidence || '',
    evidencePage: !!readEvidence(n),
    review: c.review || '',
    verified: c.verified || '',
    lastAgent: c.lastAgent || null,
    ...about,
    specText: readSpec(c),
    diff: c.diff || null,
    resume: session ? `cd "${c.worktree}" && claude --resume ${session}` : null,
  };
}

// ---------- HTTP ----------
await refreshIssues();
setInterval(() => void tick(), 60_000);

const HOSTS = new Set([`localhost:${cfg.port}`, `127.0.0.1:${cfg.port}`]);
const json = (res: http.ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
// The page posts small JSON bodies; each route reads only the fields it needs.
const readBody = (req: http.IncomingMessage) =>
  new Promise<Record<string, unknown>>((ok) => {
    let s = '';
    req.on('data', (d: Buffer) => (s += String(d)));
    req.on('end', () => ok(s ? (JSON.parse(s) as Record<string, unknown>) : {}));
  });
const STATIC: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/evidence': ['evidence.html', 'text/html'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/sw.js': ['sw.js', 'text/javascript'],
};

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, n: number, url: URL) => unknown;
const routes: Record<string, Handler> = {
  'GET /api/board': (req, res) => json(res, 200, boardView()),
  // What factory.json and agents/*.md set, for the board's settings panel. Read-only: the files are the source.
  'GET /api/settings': (req, res) =>
    json(res, 200, {
      ...cfg,
      crew: CREW.map((name) => ({
        name,
        model: agents[name].model,
        effort: agents[name].effort,
        tools: agents[name].tools,
        skills: agents[name].skills,
        mcp: agents[name].mcp,
      })),
    }),
  'GET /api/card': (req, res, n) => json(res, 200, cardView(n)),
  'GET /api/log': (req, res, n) => json(res, 200, readLog(n)),
  // What an agent follows: its prompt and everything it can use, for the board's agent panel.
  'GET /api/agent': (req, res, n, url) => {
    const name = url.searchParams.get('name');
    if (!isAgent(name)) return json(res, 404, { error: 'No such agent.' });
    const { model, effort, tools, skills, mcp, prompt } = agents[name];
    json(res, 200, { name, model, effort, tools, skills, mcp, prompt });
  },
  // An epic's page: its stories, and the brief factory:idea wrote (docs/epics/<slug>.md, linked from the parent issue;
  // docs/ideas/ for older epics). The brief is read from the base checkout once its PR is merged, from the epic's branch before that.
  'GET /api/epic': async (req, res, n) => {
    const d = epics.find((x) => x.number === n);
    if (!d) return json(res, 404, { error: 'No such epic.' });
    const file = d.body.match(/docs\/(?:epics|ideas)\/[\w.-]+\.md/)?.[0];
    let brief = '',
      ref = cfg.base || 'main';
    if (file && fs.existsSync(path.join(ROOT, file))) brief = fs.readFileSync(path.join(ROOT, file), 'utf8');
    else if (file)
      for (const r of ['epic', 'idea'].flatMap((k) => [
        `origin/${k}/${path.basename(file, '.md')}`,
        `${k}/${path.basename(file, '.md')}`,
      ])) {
        brief = await sh('git', ['show', `${r}:${file}`]).catch(() => '');
        if (brief) {
          ref = r.replace(/^origin\//, '');
          break;
        }
      }
    const blob = `https://github.com/${cfg.repo}/blob/${ref}/`;
    json(res, 200, { ...d, brief, file: file || null, blob, briefUrl: file && brief ? blob + file : null });
  },
  'GET /api/evidence': (req, res, n) => {
    const e = readEvidence(n);
    if (e) json(res, 200, e);
    else json(res, 404, { error: 'No evidence yet: the verifier writes it.' });
  },
  // A screenshot from the card's evidence folder: a bare image file name only, never a path.
  'GET /api/shot': (req, res, n, url) => {
    const f = url.searchParams.get('f') || '';
    const type = (
      { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' } as Record<string, string>
    )[(f.split('.').pop() ?? '').toLowerCase()];
    const file = path.join(evidenceDir(n), f);
    if (!type || f !== path.basename(f) || !fs.existsSync(file)) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  },
  'POST /api/auto': async (req, res) => {
    state.auto = auto = !!(await readBody(req)).on;
    save();
    json(res, 200, { auto });
    broadcast({ type: 'board' });
    if (auto) void tick();
  },
  'POST /api/order': async (req, res) => {
    const { order } = await readBody(req);
    state.order = (Array.isArray(order) ? order : []).map(Number);
    save();
    broadcast({ type: 'board' });
    json(res, 200, { ok: true });
  },
  'POST /api/run': (req, res, n) => {
    if (live.has(n)) return json(res, 409, { error: 'An agent is talking on this card: wait for it to finish.' });
    if (state.cards[n]?.waiting) return json(res, 409, { error: 'This card waits for your answer.' });
    void drive(n);
    json(res, 200, { ok: true });
  },
  'POST /api/stop': async (req, res, n) => {
    const c = card(n);
    c.paused = true;
    save();
    const run = live.get(n);
    if (run) {
      run.keep = false;
      run.input.end();
      await run.q?.interrupt().catch(() => {});
    }
    emit(n, { kind: 'stop', text: 'paused by you' });
    json(res, 200, { ok: true });
  },
  'POST /api/answer': async (req, res, n) => {
    const { text } = await readBody(req);
    await answerStop(card(n), typeof text === 'string' ? text : '');
    json(res, 200, { ok: true });
  },
  'POST /api/message': async (req, res, n) => {
    const body = await readBody(req);
    const text = typeof body.text === 'string' ? body.text : '';
    const interrupt = !!body.interrupt;
    if (!text.trim()) return json(res, 400, { error: 'Empty message.' });
    const c = state.cards[n];
    const run = live.get(n);
    if (run) {
      emit(n, { kind: 'user', agent: run.agent, text: interrupt ? `(interrupted) ${text}` : text });
      if (interrupt) run.keep = true;
      run.input.push(text);
      if (interrupt) await run.q?.interrupt().catch(() => {});
    } else if (c?.lastAgent && c.sessions[c.lastAgent] && !driving.has(n)) {
      runAgent(c, c.lastAgent, text, { resume: c.sessions[c.lastAgent], talk: true }).catch((e: unknown) =>
        emit(n, { kind: 'error', text: errText(e) }),
      );
    } else {
      return json(res, 409, {
        error: driving.has(n)
          ? 'The card is waiting for its agent: try again once it starts.'
          : 'No agent has worked on this card yet. Press Run first.',
      });
    }
    json(res, 200, { ok: true });
  },
};

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  // Local only: refuse other hosts (DNS rebinding) and cross-site requests (CSRF), since a message here runs an agent.
  if (!HOSTS.has(req.headers.host ?? '')) return json(res, 403, { error: 'bad host' });
  if (
    req.method !== 'GET' &&
    (req.headers['content-type'] !== 'application/json' ||
      (req.headers.origin && !HOSTS.has(req.headers.origin.replace(/^https?:\/\//, ''))))
  )
    return json(res, 403, { error: 'bad origin' });
  const url = new URL(req.url ?? '/', 'http://x');
  const asset = STATIC[url.pathname];
  if (asset) {
    const [file, type] = asset;
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }); // a factory update shows on the next load
    return res.end(fs.readFileSync(path.join(HERE, 'public', file)));
  }
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(': hi\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) return json(res, 404, { error: 'not found' });
  const n = Number(url.searchParams.get('n'));
  try {
    await handler(req, res, n, url);
  } catch (e) {
    json(res, 500, { error: errText(e) });
  }
}

http
  .createServer((req, res) => void handle(req, res))
  .listen(cfg.port, '127.0.0.1', () => console.log(`Factory board for ${cfg.repo}: http://localhost:${cfg.port}`));
