#!/usr/bin/env node
// Software factory: sets a repo up on first run, then serves its board and runs the crew.
// Usage: factory [repo path]   (default: the current folder)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { query } from '@anthropic-ai/claude-agent-sdk';

const exec = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
// `factory idea [what]` opens the owner's own Claude Code session with the factory's skills, on /factory:idea.
if (process.argv[2] === 'idea') {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync('claude', ['--plugin-dir', path.join(HERE, 'plugin'), `/factory:idea ${process.argv.slice(3).join(' ')}`.trim()], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const ROOT = path.resolve(process.argv[2] || process.cwd());
const PLUGIN = path.join(HERE, 'plugin'); // the factory's own skills, loaded into each agent session
const PLAYWRIGHT = path.join(path.dirname(createRequire(import.meta.url).resolve('@playwright/mcp')), 'cli.js');
const sh = async (cmd, args, cwd = ROOT) => (await exec(cmd, args, { cwd, maxBuffer: 64 << 20 })).stdout.trim();
const readJson = (f, fallback) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : fallback);

// ---------- first run: factory.json, .gitignore ----------
async function setUp() {
  const file = path.join(ROOT, 'factory.json');
  if (!fs.existsSync(file)) {
    const repo = await sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'])
      .catch(() => { throw new Error(`${ROOT} is not a GitHub repo gh can see: run this inside a clone, after \`gh auth login\``); });
    const scripts = readJson(path.join(ROOT, 'package.json'), {}).scripts || {};
    const has = (f) => fs.existsSync(path.join(ROOT, f));
    const head = await sh('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => 'origin/main');
    const cfg = {
      repo,
      base: head.replace(/^origin\//, ''),
      setup: has('pnpm-lock.yaml') ? 'pnpm install --frozen-lockfile' : has('yarn.lock') ? 'yarn install --frozen-lockfile' : has('package-lock.json') ? 'npm ci' : '',
      verify: ['typecheck', 'lint', 'test'].filter((k) => scripts[k]).map((k) => (k === 'test' ? 'npm test' : `npm run ${k}`)),
      devServer: scripts.dev ? 'npm run dev' : '',
      dailyBudgetUsd: null,
    };
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
    console.log(`Wrote factory.json for ${repo}: check its verify commands, then commit it.`);
  }
  const ignore = path.join(ROOT, '.gitignore');
  const text = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (!/^\/?\.factory\/?$/m.test(text)) fs.appendFileSync(ignore, `${text && !text.endsWith('\n') ? '\n' : ''}.factory/\n`);
}
await setUp();

const cfg = {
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
  ...readJson(path.join(ROOT, 'factory.json')),
};
if (process.env.FACTORY_PORT) cfg.port = Number(process.env.FACTORY_PORT);
const DATA = path.join(ROOT, '.factory');
fs.mkdirSync(path.join(DATA, 'log'), { recursive: true });

// ---------- GitHub ----------
const gh = (...args) => sh('gh', args);
const repo = ['--repo', cfg.repo];
const comment = (n, body) => gh('issue', 'comment', String(n), ...repo, '--body', body);
const label = (n, add) => gh('issue', 'edit', String(n), ...repo, add ? '--add-label' : '--remove-label', 'factory:needs-human').catch(() => {});
await gh('label', 'create', 'factory:needs-human', ...repo, '--color', 'D93F0B').catch(() => {}); // already there
// factory:idea turns an idea into an epic: a parent issue labelled `epic`, whose sub-issues are the stories.
// The label must exist before the skill creates the parent, or the parent lands unlabelled and Auto builds it as a story.
await gh('label', 'create', 'epic', ...repo, '--color', '8B5CF6', '--description', 'A parent issue: its sub-issues are the stories').catch(() => {});
// `idea` is the label epics had before; parents that still carry it count as epics.
const isEpic = (i) => i.labels.includes('epic') || i.labels.includes('idea');

// factory:idea gives each epic a short acronym and prefixes its stories "ACRONYM-01: …" (the epic itself just "ACRONYM: …").
// Strip that prefix off here so every other piece of code sees a plain title, and carry the code as its own field for the board's chip.
const CODE = /^([A-Z][A-Z0-9]{1,4}(?:-\d{1,3})?):\s*/;
const splitCode = (title) => { const m = CODE.exec(title || ''); return m ? { code: m[1], title: title.slice(m[0].length) } : { code: '', title: title || '' }; };

const PRIORITY = /^(?:priority[\s:/-]*)?p([0-3])$/i;
let issues = [];
let epics = [];
// When gh can't read the repo (signed out, no network), the board says so and the crew waits; the next tick tries again.
let loadError = null;
async function refreshIssues() {
  try {
    await readIssues();
    if (loadError) { loadError = null; broadcast({ type: 'board' }); }
  } catch (e) {
    const text = String(e.stderr || e.message).trim();
    loadError = { text: text.slice(0, 2000), at: Date.now(), auth: /auth login|not logged|authenticat|token|401|credentials/i.test(text) };
    broadcast({ type: 'board' });
    throw e;
  }
}
async function readIssues() {
  const list = JSON.parse(await gh('issue', 'list', ...repo, '--state', 'open', '--limit', '500', '--json', 'number,title,url,labels,body'));
  const open = new Set(list.map((i) => i.number));
  issues = list.map((i) => {
    const labels = i.labels.map((l) => l.name);
    const p = labels.map((l) => l.match(PRIORITY)).find(Boolean);
    // "Depends on: #12, #14" lines (factory:idea writes them): the card waits until those issues close.
    const deps = [...(i.body || '').matchAll(/^\s*Depends on:(.*)$/gim)].flatMap((m) => [...m[1].matchAll(/#(\d+)/g)].map((d) => Number(d[1])));
    const { code, title } = splitCode(i.title);
    return { number: i.number, title, code, url: i.url, body: i.body || '', labels, priority: p ? `P${p[1]}` : '', waitsFor: deps.filter((d) => open.has(d)), dependsOn: deps };
  });
  // An epic (factory:idea's parent issue) is not a card: its stories, its sub-issues, are.
  epics = await Promise.all(issues.filter(isEpic).map(async (i) => {
    const subs = await gh('api', `repos/${cfg.repo}/issues/${i.number}/sub_issues`).then(JSON.parse).catch(() => []);
    return { number: i.number, title: i.title, code: i.code, url: i.url, body: i.body, stories: subs.map((x) => ({ number: x.number, ...splitCode(x.title), closed: x.state === 'closed' })) };
  }));
  // Cards the factory took keep their place after their issue closes (merged → Done).
  for (const c of Object.values(state.cards)) if (!issues.some((i) => i.number === c.number)) issues.push({ number: c.number, title: c.title, code: c.code || '', url: c.url, labels: [], priority: '' });
  broadcast({ type: 'board' });
}

// ---------- state: one record per card the factory took, the Inbox order, spend per day ----------
const STATE = path.join(DATA, 'state.json');
const state = { cards: {}, order: [], spend: {}, ...readJson(STATE, {}) };
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
const today = () => new Date().toISOString().slice(0, 10);
const overBudget = () => cfg.dailyBudgetUsd != null && (state.spend[today()] || 0) >= cfg.dailyBudgetUsd;
let auto = !!state.auto; // survives a restart of the board

function card(n) {
  if (!state.cards[n]) {
    const it = issues.find((i) => i.number === n) || {};
    const slug = (it.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
    const change = `issue-${n}${slug ? '-' + slug : ''}`;
    state.cards[n] = { number: n, title: it.title, code: it.code || '', url: it.url, change, spec: `docs/specs/${change}.md`, branch: `feature/${change}`, worktree: path.join(DATA, 'worktrees', change), stage: 'plan', sessions: {}, timeline: [], fixRounds: 0, cost: 0 };
  }
  return state.cards[n];
}

// ---------- live events ----------
const clients = new Set();
function broadcast(msg) {
  const line = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(line);
}
function emit(n, e) {
  e = { at: Date.now(), ...e };
  fs.appendFileSync(path.join(DATA, 'log', `${n}.jsonl`), JSON.stringify(e) + '\n');
  const run = live.get(n);
  if (run && ['text', 'tool', 'progress'].includes(e.kind)) run.last = (e.about || e.text).split('\n')[0]; // a command's own description reads better than the command
  broadcast({ type: 'event', n, e });
}
function readLog(n) {
  const f = path.join(DATA, 'log', `${n}.jsonl`);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').slice(-800).map((l) => JSON.parse(l)) : [];
}

// ---------- activity: one line per thing the crew or you did, newest last ----------
const ACTIVITY = path.join(DATA, 'activity.jsonl');
// who: an agent's name, 'you' or 'factory'. kind: 'decision' (yours), 'deploy', 'error', or '' for the crew's work.
function activity(who, text, { ref = null, kind = '' } = {}) {
  fs.appendFileSync(ACTIVITY, JSON.stringify({ at: Date.now(), who, text, ref, kind }) + '\n');
  broadcast({ type: 'activity' });
}
function readActivity(limit = 400) {
  if (!fs.existsSync(ACTIVITY)) return [];
  return fs.readFileSync(ACTIVITY, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).map((l) => JSON.parse(l)).reverse();
}

// ---------- the crew ----------
// Each agent gets only what its frontmatter lists: its tools, its factory skills and its MCP servers.
const CREW = ['planner', 'builder', 'reviewer', 'verifier']; // the pipeline, one station each
const ALL = [...CREW, 'deployer']; // the Deployer ships merged work; it has no station on the board
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
const agents = Object.fromEntries(ALL.map((name) => {
  const [, head, prompt] = fs.readFileSync(path.join(HERE, 'agents', `${name}.md`), 'utf8').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const meta = Object.fromEntries(head.split('\n').map((l) => l.match(/^(\w+):\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  const skills = list(meta.skills);
  return [name, { model: meta.model, effort: meta.effort, tools: [...list(meta.tools), ...(skills.length ? ['Skill'] : [])], skills, mcp: list(meta.mcp), prompt, defaults: { model: meta.model, effort: meta.effort } }];
}));
// factory.json's `crew` overrides an agent's model and effort, so the board's Settings can change them for the whole team.
function applyCrew() {
  for (const name of ALL) Object.assign(agents[name], agents[name].defaults, cfg.crew?.[name] || {});
}
applyCrew();
const MCP = {
  // A browser for checking screens; screenshots land in the card's evidence folder.
  playwright: (c) => ({ type: 'stdio', command: process.execPath, args: [PLAYWRIGHT, '--headless', '--isolated', '--output-dir', evidenceDir(c.number)] }),
};
const evidenceDir = (n) => path.join(DATA, 'evidence', String(n));
const readEvidence = (n) => readJson(path.join(evidenceDir(n), 'evidence.json'), null);

// One card per agent at a time: a card waits its turn for the agent its stage needs.
const busy = {}; // agent -> card number
const waiting = Object.fromEntries(CREW.map((a) => [a, []]));
async function acquire(name, c) {
  while (busy[name] !== undefined) {
    c.queuedFor = name;
    broadcast({ type: 'board' });
    await new Promise((r) => waiting[name].push(r));
  }
  c.queuedFor = null;
  busy[name] = c.number;
}
function release(name) {
  delete busy[name];
  waiting[name].shift()?.();
}

const ANSWER = {
  type: 'object',
  required: ['status', 'summary'],
  properties: {
    status: { type: 'string', enum: ['ready', 'questions', 'blocked', 'built', 'fixed', 'question', 'clean', 'blockers', 'pass', 'fail'] },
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
          id: { type: 'string' }, kind: { type: 'string', enum: ['happy', 'bad', 'edge'] }, text: { type: 'string' }, check: { type: 'string' },
          result: { type: 'string', enum: ['pass', 'fail', 'manual'] }, proof: { type: 'string' }, shots: { type: 'array', items: { type: 'string' } },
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
      items: { type: 'object', required: ['file', 'snippet'], properties: { file: { type: 'string' }, why: { type: 'string' }, snippet: { type: 'string' } } },
    },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['text', 'options'],
        properties: { type: { type: 'string' }, text: { type: 'string' }, options: { type: 'array', items: { type: 'string' } }, recommended: { type: 'integer' } },
      },
    },
  },
};

// A message queue the SDK reads as its prompt, so the owner can talk to a running agent.
function inbox() {
  const queue = [];
  let wake, done = false;
  return {
    push(text) { queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }); wake?.(); },
    end() { done = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (queue.length) yield queue.shift();
        if (done) return;
        await new Promise((r) => (wake = r));
        wake = null;
      }
    },
  };
}

const live = new Map(); // card number -> { agent, q, input, last, started, keep }
const brief = (i = {}) => String(i.command || i.file_path || i.pattern || i.skill || i.description || i.url || JSON.stringify(i)).slice(0, 160);
// The whole of what a tool was given, for the log's expandable step: the command, the code, the helper's brief or report.
const full = (i = {}) => String(i.command ?? i.code ?? i.message ?? i.summary ?? i.prompt ?? i.new_string ?? i.content ?? JSON.stringify(i, null, 2)).slice(0, 4000);

function toEvents(m) {
  if (m.type === 'assistant') {
    return m.message.content.flatMap((b) =>
      b.type === 'text' && b.text.trim() ? [{ kind: 'text', text: b.text, sub: !!m.parent_tool_use_id }]
      : b.type === 'tool_use' ? [{ kind: 'tool', text: `${b.name} · ${brief(b.input)}`, about: b.input?.description, detail: full(b.input), sub: !!m.parent_tool_use_id }]
      : []);
  }
  if (m.type === 'system' && ['task_started', 'task_progress'].includes(m.subtype)) return [{ kind: 'progress', text: m.summary || m.description, sub: true }];
  if (m.type === 'result') return [{ kind: 'result', text: `${m.subtype} · ${Math.round(m.duration_ms / 60000)} min · $${(m.total_cost_usd || 0).toFixed(2)}` }];
  return [];
}

// Runs one agent session on a card. Returns its structured answer, or null if stopped.
async function runAgent(c, name, prompt, { resume, talk = false } = {}) {
  if (!talk) await acquire(name, c);
  const a = agents[name];
  const input = inbox();
  input.push(prompt);
  const run = { agent: name, input, started: Date.now(), keep: false, last: '' };
  let answer = null;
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
        mcpServers: Object.fromEntries(a.mcp.map((k) => [k, MCP[k](c)])),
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
      if (m.type === 'system' && m.subtype === 'init') { c.sessions[name] = m.session_id; save(); }
      for (const e of toEvents(m)) emit(c.number, { agent: name, ...e });
      if (m.type === 'result') {
        c.cost += m.total_cost_usd || 0;
        state.spend[today()] = (state.spend[today()] || 0) + (m.total_cost_usd || 0);
        if (m.structured_output) answer = m.structured_output;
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
    await comment(c.number, `Factory · ${c.stage} · ${name} (${a.model} · ${a.effort}) · ${answer.status} · ${min} min · $${c.cost.toFixed(2)} so far`).catch(() => {});
  }
  return answer;
}

// ---------- stops: what lands on the owner's desk ----------
async function stop(c, title, questions = [], kind = 'questions') {
  // Agents sometimes letter their own options ("(a) …"); the board and the comment add the letters.
  questions = questions.map((q) => ({ ...q, options: (q.options || []).map((o) => o.replace(/^\s*\(?[a-z]\)\s+/i, '')) }));
  const lines = questions.map((q, i) =>
    `${i + 1}. ${q.type ? `[${q.type}] ` : ''}${q.text}\n${(q.options || []).map((o, j) => `   ${String.fromCharCode(97 + j)}) ${o}${j === q.recommended ? ' (recommended)' : ''}`).join('\n')}`);
  c.waiting = { title, kind, from: c.lastAgent, questions, at: new Date().toISOString() };
  save();
  await comment(c.number, `Factory · needs you · ${title}\n\n${lines.join('\n\n')}\n\nReply on the board or in a comment, e.g. \`1b 2a\`, \`all recommended\` or \`approve\`.`);
  await label(c.number, true);
  emit(c.number, { kind: 'stop', text: title });
  activity(c.lastAgent || 'factory', kind === 'approve' ? 'Asked you to approve the plan.' : `Stopped and asked you: ${title}.`, { ref: c.number });
}

async function answerStop(c, text, { post = true } = {}) {
  if (!c.waiting) return;
  if (post) await comment(c.number, text);
  await label(c.number, false);
  if (c.waiting.kind === 'approve' && /^\s*(1?a\b|approve)/i.test(text)) { c.approved = true; c.stage = 'build'; }
  else c.answer = text;
  c.waiting = null;
  save();
  emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
  activity('you', c.approved && c.stage === 'build' && /^\s*(1?a\b|approve)/i.test(text) ? 'You approved the plan.' : `You answered: ${text.split('\n')[0].slice(0, 140)}`, { ref: c.number, kind: 'decision' });
  drive(c.number);
}

// ---------- the pipeline ----------
const ctx = (c) => `Repo ${cfg.repo}. Issue #${c.number}. Change \`${c.change}\`. Spec \`${specPath(c)}\`. Base branch ${cfg.base}.`;
const specPath = (c) => c.spec || `docs/specs/${c.change}.md`;

let gitChain = Promise.resolve(); // worktree changes in the main checkout, one at a time
function inMainCheckout(fn) {
  return (gitChain = gitChain.catch(() => {}).then(fn));
}
function ensureWorktree(c) {
  return inMainCheckout(async () => {
    if (fs.existsSync(c.worktree)) return;
    await sh('git', ['fetch', 'origin', cfg.base]);
    const exists = await sh('git', ['branch', '--list', c.branch]);
    await sh('git', ['worktree', 'add', ...(exists ? [c.worktree, c.branch] : ['-b', c.branch, c.worktree, `origin/${cfg.base}`])]);
    if (cfg.setup) await sh('sh', ['-c', cfg.setup], c.worktree);
  });
}

// The owner's answer to a review, verify or stuck stop goes to the builder as a fix, with one more round allowed.
function ownerFix(c) {
  const a = c.answer;
  c.answer = null;
  c.fixRounds = Math.min(c.fixRounds, cfg.maxFixRounds - 1);
  return fix(c, [`The owner decided: ${a}`]);
}

async function fix(c, items) {
  activity(c.stage === 'verify' ? 'verifier' : c.stage === 'review' ? 'reviewer' : 'factory', `Sent it back with ${items.length} thing${items.length === 1 ? '' : 's'} to fix.`, { ref: c.number });
  if (c.fixRounds >= cfg.maxFixRounds) return stop(c, `stuck after ${c.fixRounds} fix rounds`, [{ text: `Still failing:\n${items.join('\n')}\n\nReply with what the builder should do, or fix it on the branch yourself and reply "fixed".`, options: [] }]);
  c.fixRounds++;
  const r = await runAgent(c, 'builder', `${ctx(c)} PR #${c.pr}. Job: fix.\n\n${items.map((x) => `- ${x}`).join('\n')}\n\nVerify commands:\n${cfg.verify.join('\n')}`, { resume: c.sessions.builder });
  if (!r) return;
  if (r.status === 'fixed' || r.status === 'built') c.stage = 'review';
  else await stop(c, `fix ${r.status}`, r.questions || []);
}

const STAGES = {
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
      return stop(c, 'approve the plan', [{ text: `${r.summary}\n\nHigh impact: ${r.impactReason || ''}`, options: ['approve', 'replan with my notes'], recommended: 0 }], 'approve');
    }
    c.stage = 'build';
  },
  async build(c) {
    const r = c.answer
      ? await runAgent(c, 'builder', `${ctx(c)} Job: answer. The owner answered:\n\n${c.answer}`, { resume: c.sessions.builder })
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
    let r = await runAgent(c, 'verifier', `${ctx(c)} PR #${c.pr}.\n\nVerify commands:\n${cfg.verify.join('\n')}\n\nDev server: ${cfg.devServer || 'none'}\n\nEvidence folder: ${evidenceDir(c.number)}`);
    // A verdict with no cases leaves the evidence page empty (seen on a real run): ask once more in the same session.
    if (r && !r.cases?.length) r = (await runAgent(c, 'verifier', 'Your answer had no `cases`. Send the same answer again with every case you ran in `cases`, and what the run used in `ran`.', { resume: c.sessions.verifier })) || r;
    if (!r) return;
    c.verified = r.summary;
    fs.mkdirSync(evidenceDir(c.number), { recursive: true });
    fs.writeFileSync(path.join(evidenceDir(c.number), 'evidence.json'), JSON.stringify({
      number: c.number, title: c.title, pr: c.pr, spec: specPath(c), at: new Date().toISOString(), round: c.fixRounds, status: r.status, summary: r.summary, cases: r.cases || [], found: r.found || [], ran: r.ran || [], code: r.code || [],
    }, null, 2));
    if (r.status !== 'pass') return fix(c, r.items || []);
    c.evidence = r.evidence;
    c.stage = 'handoff';
  },
  async handoff(c) {
    const pr = String(c.pr);
    const body = (await gh('pr', 'view', pr, ...repo, '--json', 'body', '-q', '.body')).replace(/\n## Evidence[\s\S]*$/, '');
    await gh('pr', 'edit', pr, ...repo, '--body', `${body}\n\n## Evidence\n\n${c.evidence || ''}\n\nScreenshots and every case's proof: the evidence page on the factory board (\`/evidence?n=${c.number}\`).`);
    await gh('pr', 'ready', pr, ...repo);
    await comment(c.number, `Factory · ready for you · PR #${pr}\n\nReviewed and verified (${c.fixRounds} fix rounds, $${c.cost.toFixed(2)}). Read the walkthrough on the PR and merge when CI is green.`);
    emit(c.number, { kind: 'stop', text: `ready to merge · PR #${pr}` });
    c.stage = 'merge';
  },
};

// What finishing a station means, in the words the Activity page uses.
function stageActivity(c, was) {
  const say = {
    plan: ['planner', `Wrote the spec${c.impact ? `, ${c.impact} impact` : ''}.`],
    build: ['builder', c.pr ? `Built it and opened PR #${c.pr}.` : 'Built it.'],
    review: ['reviewer', c.stage === 'verify' ? 'Found no blockers.' : null],
    verify: ['verifier', c.stage === 'handoff' ? 'Proved every case.' : null],
    handoff: ['factory', `PR #${c.pr} is ready for you to merge.`],
  }[was];
  if (say?.[1]) activity(say[0], say[1], { ref: c.number });
}

const driving = new Set();
async function drive(n) {
  if (driving.has(n) || live.has(n)) return;
  driving.add(n);
  const c = card(n);
  c.paused = false;
  c.error = null;
  try {
    while (!c.waiting && !c.paused && STAGES[c.stage]) {
      const was = c.stage;
      await STAGES[c.stage](c);
      if (c.stage !== was) stageActivity(c, was);
      save();
      broadcast({ type: 'board' });
    }
  } catch (e) {
    c.error = String(e.stderr || e.message).slice(0, 2000);
    emit(n, { kind: 'error', text: c.error });
    activity(c.lastAgent || 'factory', `Stopped on an error: ${c.error.split('\n')[0].slice(0, 160)}`, { ref: n, kind: 'error' });
    c.paused = true;
    save();
  } finally {
    driving.delete(n);
    broadcast({ type: 'board' });
    if (auto) setTimeout(tick, 1000);
  }
}

// ---------- the loop ----------
function inboxCards() {
  const rank = (i) => { const k = state.order.indexOf(i.number); return k < 0 ? 1e6 : k; };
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
        const { comments } = JSON.parse(await gh('issue', 'view', String(c.number), ...repo, '--json', 'comments'));
        const reply = comments.findLast((m) => m.createdAt > c.waiting.at && !m.body.startsWith('Factory ·'));
        if (reply) await answerStop(c, reply.body, { post: false });
      }
      // A draft or ready PR: follow its quality gates (lint, unit, e2e, ...) from Build onward, and move the card to Done once merged.
      if (c.pr && c.stage !== 'done') {
        const pr = JSON.parse(await gh('pr', 'view', String(c.pr), ...repo, '--json', 'state,statusCheckRollup,additions,deletions,changedFiles'));
        c.diff = { added: pr.additions || 0, removed: pr.deletions || 0, files: pr.changedFiles || 0 };
        c.checks = (pr.statusCheckRollup || []).map((k) => ({ name: k.name || k.context || 'check', status: (k.conclusion || k.state || '').toLowerCase() || 'pending', url: k.detailsUrl || k.targetUrl || '' }));
        const statuses = c.checks.map((k) => k.status.toUpperCase());
        c.ci = statuses.some((k) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT'].includes(k)) ? 'failing'
          : statuses.every((k) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(k)) ? 'passing' : 'pending';
        if (pr.state === 'MERGED') {
          c.stage = 'done';
          c.doneAt = Date.now();
          await inMainCheckout(() => sh('git', ['worktree', 'remove', '--force', c.worktree]).catch(() => {}));
          emit(c.number, { kind: 'stop', text: `merged · PR #${c.pr}` });
          activity('you', `Merged PR #${c.pr}.`, { ref: c.number, kind: 'decision' });
        }
        save();
      }
    }
    broadcast({ type: 'board' });
    await autoDeploy().catch((e) => console.error('auto deploy:', e.message));
    if (targets().length) await deployView().catch(() => {}); // keeps the header's Deploy count fresh
    if (!auto) return;
    // Carry on every card that is mid-way; the agent queues keep it to one card per agent.
    for (const c of Object.values(state.cards)) if (STAGES[c.stage] && !c.waiting && !c.paused && !driving.has(c.number)) drive(c.number);
    // Take a new card when the planner is free and no card waits for it.
    const plannerFree = busy.planner === undefined && !Object.values(state.cards).some((c) => c.stage === 'plan' && driving.has(c.number));
    if (plannerFree && !overBudget()) {
      const next = inboxCards().find((i) => !i.waitsFor?.length);
      if (next) drive(next.number);
    }
  } catch (e) {
    console.error('tick:', e.stderr || e.message);
  } finally {
    ticking = false;
  }
}

// ---------- what the page reads ----------
const COLUMNS = ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];
const COLUMN = { plan: 'Plan', build: 'Build', review: 'Review', verify: 'Verify', handoff: 'Merge', merge: 'Merge', done: 'Done' };

// The planner's spec: "## Tasks" and "## QA matrix" are checklists; "## Why" is the summary.
// The spec on the card's branch; once merged and its worktree is gone, the copy kept in the repo.
function readSpec(c) {
  const f = [path.join(c.worktree, specPath(c)), path.join(ROOT, specPath(c))].find((x) => fs.existsSync(x));
  return f ? fs.readFileSync(f, 'utf8') : '';
}

function readTasks(c) {
  const out = { tasks: [], qa: [] };
  let section = '';
  for (const line of readSpec(c).split('\n')) {
    if (/^#+\s/.test(line)) section = /^#+\s*QA matrix/i.test(line) ? 'qa' : /^#+\s*Tasks/i.test(line) ? 'tasks' : '';
    const m = section && line.match(/^\s*- \[([ xX])\]\s+(.*)$/);
    if (!m) continue;
    const done = m[1] !== ' ';
    if (section === 'tasks') { out.tasks.push({ text: m[2], done }); continue; }
    const q = m[2].match(/^([A-Z]\d+)\s+(.*?)(?:\s*\(check:\s*([^)]+)\))?$/);
    out.qa.push({ id: q ? q[1] : '', text: q ? q[2] : m[2], check: q?.[3] || '', done });
  }
  return out;
}

function readProposal(c) {
  const why = readSpec(c).match(/^##\s*Why\s*\n+([\s\S]*?)(?:\n##\s|$)/m);
  return why ? why[1].trim().split('\n\n')[0] : '';
}

function summary(i) {
  const c = state.cards[i.number];
  const run = live.get(i.number);
  const t = c && ['build', 'review', 'verify'].includes(c.stage) ? readTasks(c) : null;
  return {
    number: i.number, title: i.title, code: i.code || '', url: i.url, priority: i.priority, waitsFor: c ? [] : i.waitsFor || [],
    column: c ? COLUMN[c.stage] || 'Plan' : 'Inbox',
    stage: c?.stage || null,
    agent: run?.agent || c?.queuedFor || null, working: !!run, queued: !run && !!c?.queuedFor, last: run?.last || '',
    waiting: c?.waiting || null, paused: !!c?.paused, error: c?.error || null,
    progress: t?.tasks.length ? { done: t.tasks.filter((x) => x.done).length, total: t.tasks.length } : null,
    pr: c?.pr || null, ci: c?.ci || null, checks: c?.checks || [], impact: c?.impact || null, cost: c?.cost || 0, fixRounds: c?.fixRounds || 0, doneAt: c?.doneAt || 0,
    reviews: c?.timeline.filter((x) => x.agent === 'reviewer').length || 0,
  };
}

function boardView() {
  const cards = [...inboxCards(), ...issues.filter((i) => state.cards[i.number])].map(summary);
  const oldDone = cards.filter((c) => c.column === 'Done').sort((a, b) => b.doneAt - a.doneAt).slice(10);
  return {
    repo: cfg.repo,
    loadError,
    auto,
    spentToday: state.spend[today()] || 0,
    budget: cfg.dailyBudgetUsd,
    columns: COLUMNS,
    crew: [...CREW.map((name) => {
      const n = busy[name];
      return { name, model: agents[name].model, effort: agents[name].effort, card: n ?? null, title: n != null ? state.cards[n]?.title : null, doing: n != null ? live.get(n)?.last || '' : '', queue: waiting[name].length };
    }), (() => {
      // The Deployer has no cards: it is busy while a deploy runs or while it looks into a failure.
      const r = [...running.values()].find((x) => x.d)?.d;
      const job = r ? { text: `${r.rollbackOf ? 'Rolling back' : 'Deploying'} ${short(r.sha)} to ${r.targetName} ${r.env}`, ref: r.target } : deployer;
      return { name: 'deployer', model: agents.deployer.model, effort: agents.deployer.effort, card: null, title: null, job: job || null, doing: job?.text || '', queue: 0 };
    })()],
    deploy: { targets: targets().length, stops: deployStops(), running: [...running.values()].filter((x) => x.d).length, waiting: shipWaiting },
    cards: cards.filter((c) => !oldDone.includes(c)),
    epics: epics.map((d) => ({ ...d, body: undefined, stories: d.stories.map((x) => {
      const card = cards.find((k) => k.number === x.number);
      return { ...x, column: card?.column || (x.closed ? 'Closed' : 'Inbox'), waitsFor: card?.waitsFor || [], dependsOn: issues.find((i) => i.number === x.number)?.dependsOn || [] };
    }) })),
  };
}

function cardView(n) {
  const i = issues.find((x) => x.number === n) || { number: n };
  const c = state.cards[n];
  const epic = epics.find((d) => d.stories.some((x) => x.number === n));
  const about = { body: i.body || '', epic: epic ? { number: epic.number, title: epic.title, code: epic.code } : null, waitsForTitles: Object.fromEntries((i.waitsFor || []).map((d) => [d, issues.find((x) => x.number === d)?.title || ''])) };
  if (!c) return { ...summary(i), ...about, tasks: [], qa: [], timeline: [] };
  const session = c.sessions[c.lastAgent];
  return {
    ...summary(i), ...readTasks(c),
    change: c.change, spec: specPath(c), branch: c.branch, proposal: readProposal(c) || c.summary || '',
    timeline: c.timeline, evidence: c.evidence || '', evidencePage: !!readEvidence(n), review: c.review || '', verified: c.verified || '',
    lastAgent: c.lastAgent || null, ...about, specText: readSpec(c), diff: c.diff || null,
    resume: session ? `cd "${c.worktree}" && claude --resume ${session}` : null,
  };
}

// ---------- deploy: ships merged work to each target's environments, in order ----------
// factory.json `deploy.targets`: each target runs a command or starts a GitHub workflow, once per environment.
// The first environment can deploy by itself after every merge; the others promote what the one before runs,
// and each of them asks you first. Production can never deploy by itself.
state.deploys ||= []; // newest first
state.envs ||= {}; // "target/env" -> { sha, at, deployId }
// Targets written by hand in factory.json get the same defaults as those saved from the board.
let targetsCache = [null, []];
const targets = () => {
  const raw = JSON.stringify(cfg.deploy?.targets || []);
  if (targetsCache[0] !== raw) targetsCache = [raw, checkTargets(cfg.deploy?.targets || []).targets];
  return targetsCache[1];
};
const short = (sha) => (sha || '').slice(0, 7);
const isProd = (name) => /^prod/i.test(name || '');
const envKey = (t, e) => `${t.id}/${e}`;
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
const urlOk = (u) => !u || /^https:\/\/\S+$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/.test(u);
const MIGRATION = /(^|\/)(migrations?|migrate)\/|\.sql$|(^|\/)schema\.prisma$/i;

// Checks the targets the board's editor sends. Errors are keyed by field, e.g. "0.command".
function checkTargets(list) {
  const errors = {}, out = [];
  if (!Array.isArray(list)) return { errors: { '': 'A list of targets.' }, targets: [] };
  const ids = new Set();
  list.forEach((t, i) => {
    const e = (f, m) => (errors[`${i}.${f}`] = m);
    const name = String(t.name || '').trim();
    if (!name) e('name', 'Give the target a name, like API or Web.');
    let id = slug(t.id || name) || `target-${i + 1}`;
    while (ids.has(id)) id += '-2';
    ids.add(id);
    const kind = t.kind === 'workflow' ? 'workflow' : 'command';
    const command = String(t.command || '').trim(), workflow = String(t.workflow || '').trim();
    if (kind === 'command' && !command) e('command', 'Add the command that deploys, or switch to a GitHub workflow.');
    if (kind === 'workflow' && !/^[\w./-]+\.ya?ml$/.test(workflow)) e('workflow', 'The workflow’s file name in .github/workflows, like deploy.yml.');
    const envs = (Array.isArray(t.envs) ? t.envs : []).map((x) => ({ name: String(x.name || '').trim(), auto: !!x.auto }));
    if (!envs.length) e('envs', 'Add at least one environment.');
    const names = new Set();
    envs.forEach((x, j) => {
      if (!x.name) e(`envs.${j}`, 'Name the environment.');
      else if (names.has(x.name.toLowerCase())) e(`envs.${j}`, 'Two environments have this name.');
      names.add(x.name.toLowerCase());
      if (j > 0 || isProd(x.name)) x.auto = false; // only the first can deploy by itself, and never production
    });
    const health = { url: String(t.health?.url || '').trim(), wait: Number(t.health?.wait ?? 60) };
    if (!urlOk(health.url)) e('health.url', 'Start the URL with https://');
    if (!Number.isInteger(health.wait) || health.wait < 5 || health.wait > 900) e('health.wait', 'From 5 to 900 seconds.');
    const versionUrl = String(t.versionUrl || '').trim();
    if (!urlOk(versionUrl)) e('versionUrl', 'Start the URL with https://');
    const paths = (Array.isArray(t.paths) ? t.paths : []).map((p) => String(p).trim()).filter(Boolean);
    out.push({ id, name, kind, ...(kind === 'command' ? { command } : { workflow }), paths, envs, health, versionUrl, onFail: t.onFail === 'stop' ? 'stop' : 'rollback' });
  });
  return { errors, targets: out };
}

const running = new Map(); // "target/env" -> { d, child, runId }
let deployer = null; // { text, ref } while the Deployer looks into a failure
const deployLog = (d) => path.join(DATA, 'deploys', `${d.id}.log`);
const deployDir = (t) => path.join(DATA, 'deploy', t.id);
const logLine = (d, text) => fs.appendFileSync(deployLog(d), text.endsWith('\n') ? text : text + '\n');

let fetchedAt = 0;
async function fetchBase(force = false) {
  if (!force && Date.now() - fetchedAt < 30_000) return;
  fetchedAt = Date.now();
  await inMainCheckout(() => sh('git', ['fetch', 'origin', cfg.base])).catch(() => {});
}
const headSha = () => sh('git', ['rev-parse', `origin/${cfg.base}`]).catch(() => '');

// What an environment ships next: the first one gets the base branch's head, each later one what the one before runs.
async function sourceSha(t, i) {
  if (i === 0) return headSha();
  return state.envs[envKey(t, t.envs[i - 1].name)]?.sha || '';
}

// The commits between two versions that touch the target's paths. Squash merges say "(#PR)": map them to their cards.
async function commitsBetween(t, from, to) {
  if (!to || from === to) return [];
  const range = from ? `${from}..${to}` : to;
  const out = await sh('git', ['log', '--format=%H%x1f%s%x1f%ct', ...(from ? [] : ['-n', '20']), range, ...(t.paths.length ? ['--', ...t.paths] : [])]).catch(() => '');
  return out.split('\n').filter(Boolean).map((l) => {
    const [sha, subject, ct] = l.split('\x1f');
    const pr = Number(subject.match(/\(#(\d+)\)\s*$/)?.[1]) || null;
    const c = pr ? Object.values(state.cards).find((x) => x.pr === pr) : null;
    return { sha, subject: subject.replace(/\s*\(#\d+\)\s*$/, ''), at: Number(ct) * 1000, pr, n: c?.number || null, code: c?.code || '', title: c?.title || '' };
  });
}
async function migrationsBetween(from, to) {
  if (!from || !to || from === to) return [];
  return (await sh('git', ['diff', '--name-only', `${from}..${to}`]).catch(() => '')).split('\n').filter((f) => MIGRATION.test(f));
}

// Reads a URL with a time limit. Used for health checks and the version an environment reports.
async function probe(url, ms = 8000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: 'follow' });
    return { ok: r.ok, status: r.status, text: (await r.text()).slice(0, 2000) };
  } catch (e) {
    return { ok: false, status: 0, text: e.name === 'TimeoutError' ? 'no answer in time' : e.cause?.code || e.message };
  }
}
const probes = new Map(); // url -> { at, r }
async function cachedProbe(url) {
  const hit = probes.get(url);
  if (hit && Date.now() - hit.at < 30_000) return hit.r;
  const r = await probe(url, 5000);
  probes.set(url, { at: Date.now(), r });
  return r;
}
const sub = (s, env, sha = '') => String(s).replaceAll('{env}', env).replaceAll('{sha}', sha);

function step(d, i, status) {
  const s = d.steps[i];
  if (status === 'now') s.start = Date.now();
  else if (s.start) s.ms = Date.now() - s.start;
  s.status = status;
  save();
  broadcast({ type: 'deploy' });
}

// Runs a shell command in the target's clean copy, its output into the deploy's log. Rejects on a non-zero exit.
function runIn(d, cwd, cmd, env) {
  return new Promise((ok, fail) => {
    logLine(d, `$ ${cmd}`);
    const child = spawn('sh', ['-c', cmd], { cwd, detached: true, env: { ...process.env, FACTORY_ENV: env, FACTORY_SHA: d.sha } });
    const r = running.get(d.key);
    if (r) r.child = child;
    const out = fs.openSync(deployLog(d), 'a');
    const write = (b) => fs.writeSync(out, b);
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', (e) => { fs.closeSync(out); fail(e); });
    child.on('close', (code, signal) => {
      fs.closeSync(out);
      if (r) r.child = null;
      code === 0 ? ok() : fail(new Error(signal ? `stopped (${signal})` : `\`${cmd}\` exited with ${code}`));
    });
  });
}

async function startDeploy(t, envName, { by = 'you', sha = null, rollbackOf = null } = {}) {
  const i = t.envs.findIndex((e) => e.name === envName);
  if (i < 0) throw new Error(`${t.name} has no environment ${envName}.`);
  const key = envKey(t, envName);
  if (running.has(key)) throw new Error(`${t.name} ${envName} is already deploying.`);
  running.set(key, { d: null }); // claim it before the first await
  try {
    await fetchBase(true);
    sha ||= await sourceSha(t, i);
    if (!sha) throw new Error(i ? `${t.envs[i - 1].name} hasn’t been deployed by Factory yet: deploy it first.` : `Couldn’t read origin/${cfg.base}.`);
  } catch (e) { running.delete(key); throw e; }
  const prev = state.envs[key]?.sha || null;
  const lastOk = state.deploys.find((x) => x.key === key && x.status === 'ok' && x.end);
  const steps = [{ name: `Check out ${short(sha)}` }];
  if (t.kind === 'command') {
    if (cfg.setup) steps.push({ name: 'Install', run: cfg.setup });
    for (const line of t.command.split('\n').map((x) => x.trim()).filter(Boolean)) steps.push({ name: sub(line, envName, sha), run: sub(line, envName, sha) });
  } else steps.push({ name: `Start ${t.workflow}` }, { name: 'Wait for the workflow run' });
  if (t.health.url) steps.push({ name: `Health check ${sub(t.health.url, envName)}` });
  const d = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, key, target: t.id, targetName: t.name, env: envName, sha, prevSha: prev,
    by, rollbackOf, at: Date.now(), end: null, status: 'running', reason: '', handled: false,
    expectMs: lastOk ? lastOk.end - lastOk.at : null, steps: steps.map((s) => ({ ...s, status: 'todo' })),
  };
  running.get(key).d = d;
  if (!rollbackOf) (state.autoSeen ||= {})[key] = sha; // a change already tried, by hand or by itself, isn't retried by auto
  fs.mkdirSync(path.dirname(deployLog(d)), { recursive: true });
  state.deploys.unshift(d);
  state.deploys = state.deploys.slice(0, 200);
  save();
  activity('deployer', rollbackOf ? `Rolling ${t.name} ${envName} back to ${short(sha)}.` : `Started deploying ${short(sha)} to ${t.name} ${envName}${by === 'auto' ? ', after a merge' : ''}.`, { ref: t.id, kind: 'deploy' });
  broadcast({ type: 'deploy' });
  runDeploy(t, d).catch((e) => console.error('deploy:', e.message));
  return d;
}

async function runDeploy(t, d) {
  const dir = deployDir(t);
  let at = 0;
  try {
    step(d, at, 'now');
    await inMainCheckout(async () => {
      if (!fs.existsSync(dir)) await sh('git', ['worktree', 'add', '--detach', dir, d.sha]);
      else await sh('git', ['checkout', '--detach', '--force', d.sha], dir);
    });
    step(d, at++, 'ok');
    if (t.kind === 'command') {
      for (; d.steps[at]?.run; at++) {
        step(d, at, 'now');
        await runIn(d, dir, d.steps[at].run, d.env);
        step(d, at, 'ok');
      }
    } else {
      step(d, at, 'now');
      const since = new Date(Date.now() - 5000).toISOString();
      await gh('workflow', 'run', t.workflow, ...repo, '--ref', cfg.base, '-f', `environment=${d.env}`, '-f', `sha=${d.sha}`);
      logLine(d, `Started ${t.workflow} for ${d.env} at ${short(d.sha)}`);
      step(d, at++, 'ok');
      step(d, at, 'now');
      let runId = null;
      for (let k = 0; k < 24 && !runId; k++) {
        await new Promise((r) => setTimeout(r, 5000));
        const runs = JSON.parse(await gh('run', 'list', ...repo, '--workflow', t.workflow, '--event', 'workflow_dispatch', '--json', 'databaseId,createdAt', '-L', '5'));
        runId = runs.find((x) => x.createdAt >= since)?.databaseId || null;
      }
      if (!runId) throw new Error(`GitHub didn’t start a run of ${t.workflow} within 2 minutes.`);
      running.get(d.key).runId = runId;
      d.runUrl = `https://github.com/${cfg.repo}/actions/runs/${runId}`;
      logLine(d, `Run: ${d.runUrl}`);
      for (;;) {
        if (d.status === 'stopped') throw new Error('stopped');
        const r = JSON.parse(await gh('run', 'view', String(runId), ...repo, '--json', 'status,conclusion,jobs'));
        d.jobs = (r.jobs || []).map((j) => ({ name: j.name, status: j.status === 'completed' ? (j.conclusion === 'success' || j.conclusion === 'skipped' ? 'ok' : 'no') : j.status === 'in_progress' ? 'now' : 'todo' }));
        broadcast({ type: 'deploy' });
        if (r.status === 'completed') {
          if (r.conclusion !== 'success') throw new Error(`The workflow run ended: ${r.conclusion}.`);
          break;
        }
        await new Promise((r2) => setTimeout(r2, 5000));
      }
      step(d, at++, 'ok');
    }
    if (t.health.url) {
      step(d, at, 'now');
      const url = sub(t.health.url, d.env), until = Date.now() + t.health.wait * 1000;
      let r, fails = 0;
      for (;;) {
        r = await probe(url);
        logLine(d, `GET ${url} → ${r.status || r.text}`);
        if (r.ok) break;
        fails++;
        if (Date.now() + 5000 > until || d.status === 'stopped') {
          const said = r.status ? `answered ${r.status}` : `didn’t answer (${r.text})`;
          throw new Error(`The health check failed: ${url} ${said} ${fails === 1 ? 'once' : `${fails} times`} in ${t.health.wait} seconds.`);
        }
        await new Promise((x) => setTimeout(x, 5000));
      }
      step(d, at++, 'ok');
    }
    d.status = 'ok';
    d.end = Date.now();
    state.envs[d.key] = { sha: d.sha, at: d.end, deployId: d.id };
    for (const x of state.deploys) if (x.key === d.key && x.status !== 'ok') x.handled = true; // a good deploy settles earlier failures
    activity('deployer', `Deployed ${short(d.sha)} to ${t.name} ${d.env}${t.health.url ? '. Health check passed' : ''}.`, { ref: t.id, kind: 'deploy' });
  } catch (e) {
    if (d.steps[at]?.status === 'now') step(d, at, 'no');
    d.end = Date.now();
    if (d.status !== 'stopped') d.status = 'failed';
    d.reason = d.status === 'stopped' ? 'You stopped it.' : String(e.stderr || e.message).trim().split('\n').slice(-3).join(' ').slice(0, 600);
    logLine(d, `\n${d.status === 'stopped' ? 'Stopped' : 'Failed'}: ${d.reason}`);
    if (d.status === 'stopped') { d.handled = true; activity('you', `Stopped the deploy of ${short(d.sha)} to ${t.name} ${d.env}.`, { ref: t.id, kind: 'decision' }); }
    else activity('deployer', `The deploy of ${short(d.sha)} to ${t.name} ${d.env} failed: ${d.reason}`, { ref: t.id, kind: 'error' });
  } finally {
    running.delete(d.key);
    save();
    broadcast({ type: 'deploy' });
    broadcast({ type: 'board' });
  }
  // A failed deploy goes back to what ran before, unless the target says to stop and tell you.
  if (d.status === 'failed' && !d.rollbackOf && t.onFail === 'rollback' && d.prevSha && d.steps.slice(1).some((s) => s.status !== 'todo')) {
    const back = await startDeploy(t, d.env, { by: 'rollback', sha: d.prevSha, rollbackOf: d.id }).catch((e) => { logLine(d, `Couldn’t roll back: ${e.message}`); return null; });
    if (back) { d.rollback = back.id; save(); }
  }
}

function stopDeploy(id) {
  const r = [...running.values()].find((x) => x.d?.id === id);
  if (!r) return false;
  r.d.status = 'stopped';
  if (r.child) try { process.kill(-r.child.pid, 'SIGTERM'); } catch {}
  if (r.runId) gh('run', 'cancel', String(r.runId), ...repo).catch(() => {});
  return true;
}

// The Deployer reads the log and the diff, and says what failed and what to do next. It changes nothing.
async function investigate(d) {
  const t = targets().find((x) => x.id === d.target);
  if (deployer) throw new Error('The Deployer is already looking into a deploy.');
  const a = agents.deployer;
  deployer = { text: `Looking into ${t?.name || d.target} ${d.env}`, ref: d.target };
  d.cause = { status: 'running', text: '', at: Date.now() };
  save();
  broadcast({ type: 'deploy' });
  broadcast({ type: 'board' });
  const cwd = t && fs.existsSync(deployDir(t)) ? deployDir(t) : ROOT;
  try {
    const q = query({
      prompt: `Target ${d.targetName}, environment ${d.env}. Repo ${cfg.repo}. The deploy of ${d.sha}${d.prevSha ? ` (replacing ${d.prevSha})` : ''} failed${d.steps.find((s) => s.status === 'no') ? ` at the step “${d.steps.find((s) => s.status === 'no').name}”` : ''}: ${d.reason}\n\nThe deploy's log: ${deployLog(d)}${d.runUrl ? `\nThe workflow run: ${d.runUrl}` : ''}`,
      options: {
        cwd, model: a.model, effort: a.effort,
        systemPrompt: { type: 'preset', preset: 'claude_code', append: a.prompt },
        settingSources: ['project'], settings: { autoMemoryEnabled: false },
        tools: a.tools, permissionMode: cfg.permissionMode, strictMcpConfig: true, mcpServers: {},
      },
    });
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') d.cause.session = m.session_id;
      if (m.type === 'assistant') {
        const tool = m.message.content.find((b) => b.type === 'tool_use');
        if (tool) { deployer.text = `Reading ${brief(tool.input)}`.slice(0, 120); broadcast({ type: 'board' }); }
      }
      if (m.type === 'result') {
        d.cause.text = (m.result || '').trim() || 'The Deployer finished without an answer.';
        state.spend[today()] = (state.spend[today()] || 0) + (m.total_cost_usd || 0);
      }
    }
    d.cause.status = 'done';
    d.cause.cwd = cwd;
    activity('deployer', `Looked into the failed deploy of ${t?.name || d.target} ${d.env}: ${d.cause.text.split('\n')[0].slice(0, 160)}`, { ref: d.target, kind: 'deploy' });
  } catch (e) {
    d.cause.status = 'error';
    d.cause.text = String(e.message).slice(0, 600);
  } finally {
    deployer = null;
    save();
    broadcast({ type: 'deploy' });
    broadcast({ type: 'board' });
  }
}

// After a merge: an environment set to deploy by itself gets the new head, once, if the merge touched the target's paths.
// It never makes the first deploy of an environment: that one is yours.
state.autoSeen ||= {};
async function autoDeploy() {
  if (!targets().some((t) => t.envs[0]?.auto)) return;
  await fetchBase();
  const head = await headSha();
  for (const t of targets()) {
    const e = t.envs[0];
    if (!e?.auto) continue;
    const key = envKey(t, e.name), now = state.envs[key];
    if (!head || !now || now.sha === head || state.autoSeen[key] === head || running.has(key)) continue;
    state.autoSeen[key] = head;
    save();
    if (t.paths.length && !(await commitsBetween(t, now.sha, head)).length) continue;
    await startDeploy(t, e.name, { by: 'auto' }).catch((x) => console.error('auto deploy:', x.message));
  }
}

const deployStops = () => state.deploys.filter((d) => d.status === 'failed' && !d.handled && !d.rollbackOf).map((d) => ({
  id: d.id, target: d.target, targetName: d.targetName, env: d.env, sha: d.sha, reason: d.reason, at: d.end,
  rolledBack: d.rollback ? state.deploys.find((x) => x.id === d.rollback)?.status : null,
}));

let shipWaiting = 0; // changes waiting for each target's last environment, for the Deploy count in the header
async function deployView() {
  await fetchBase();
  const recent = state.deploys.slice(0, 30);
  const view = {
    repo: cfg.repo, base: cfg.base,
    deployer: deployer ? { ...deployer } : null,
    targets: await Promise.all(targets().map(async (t) => {
      let versionError = null;
      const envs = [];
      for (const [i, e] of t.envs.entries()) {
        const key = envKey(t, e.name), now = state.envs[key] || null;
        const source = await sourceSha(t, i);
        const pending = now ? await commitsBetween(t, now.sha, source) : null;
        let version = null, health = null;
        if (t.versionUrl) {
          const r = await cachedProbe(sub(t.versionUrl, e.name));
          if (r.ok) { try { const j = JSON.parse(r.text); version = String(j.version || j.sha || j.commit || '').slice(0, 24) || null; } catch { version = r.text.trim().split('\n')[0].slice(0, 24); } }
          else versionError ||= { url: sub(t.versionUrl, e.name), said: r.status ? `answered ${r.status}` : `didn’t answer (${r.text})`, at: Date.now() };
        }
        if (t.health.url && now) health = (await cachedProbe(sub(t.health.url, e.name))).ok;
        envs.push({
          name: e.name, auto: e.auto, asks: !e.auto, prod: isProd(e.name),
          sha: now?.sha || null, at: now?.at || null, version: version || (now ? short(now.sha) : null), health,
          source, next: source ? short(source) : null, pending, db: now && !e.auto ? await migrationsBetween(now.sha, source) : [],
          running: running.get(key)?.d || null,
          last: (() => {
            const d = state.deploys.find((x) => x.key === key && x.status !== 'running' && !x.rollbackOf);
            return d ? { ...d, rolledBack: d.rollback ? state.deploys.find((x) => x.id === d.rollback)?.status || null : null } : null;
          })(),
        });
      }
      return { ...t, config: t, envs, versionError };
    })),
    recent,
    stops: deployStops(),
  };
  const was = shipWaiting;
  shipWaiting = view.targets.reduce((n, t) => n + (t.envs.at(-1)?.pending?.length || 0), 0);
  if (was !== shipWaiting) broadcast({ type: 'board' });
  return view;
}

// ---------- settings the board can change: saved to factory.json, so the whole team gets them ----------
const CONFIG = path.join(ROOT, 'factory.json');
function writeConfig(patch) {
  const file = readJson(CONFIG, {});
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete file[k];
    else file[k] = v;
    cfg[k] = v;
  }
  fs.writeFileSync(CONFIG, JSON.stringify(file, null, 2) + '\n');
}
const MODELS = ['opus', 'sonnet', 'haiku'];
const EFFORTS = ['low', 'medium', 'high'];
const MODES = ['auto', 'acceptEdits', 'bypassPermissions'];
// Checks each field the board sends; returns { errors: { field: what to change }, patch }.
function checkSettings(body) {
  const errors = {}, patch = {};
  const text = (k, { need = false } = {}) => {
    if (!(k in body)) return;
    const v = typeof body[k] === 'string' ? body[k].trim() : null;
    if (v == null) errors[k] = 'Write it as text.';
    else if (need && !v) errors[k] = 'This can’t be empty.';
    else patch[k] = v;
  };
  text('base', { need: true }); text('inboxLabel'); text('setup'); text('devServer'); text('highImpact', { need: true });
  if ('verify' in body) {
    const v = Array.isArray(body.verify) ? body.verify.map((x) => String(x).trim()).filter(Boolean) : null;
    if (!v) errors.verify = 'A list of commands, one per line.';
    else patch.verify = v;
  }
  if ('maxFixRounds' in body) {
    const v = Number(body.maxFixRounds);
    if (!Number.isInteger(v) || v < 0 || v > 9) errors.maxFixRounds = 'A whole number from 0 to 9.';
    else patch.maxFixRounds = v;
  }
  if ('dailyBudgetUsd' in body) {
    const v = body.dailyBudgetUsd === null || body.dailyBudgetUsd === '' ? null : Number(body.dailyBudgetUsd);
    if (v !== null && (!Number.isFinite(v) || v < 0)) errors.dailyBudgetUsd = 'An amount in dollars, or empty for no limit.';
    else patch.dailyBudgetUsd = v;
  }
  if ('permissionMode' in body) {
    if (!MODES.includes(body.permissionMode)) errors.permissionMode = `One of ${MODES.join(', ')}.`;
    else patch.permissionMode = body.permissionMode;
  }
  if ('crew' in body) {
    const crew = {};
    for (const [name, v] of Object.entries(body.crew || {})) {
      if (!ALL.includes(name)) { errors[`crew.${name}`] = 'No such agent.'; continue; }
      if (v.model && !MODELS.includes(v.model)) errors[`crew.${name}.model`] = `One of ${MODELS.join(', ')}.`;
      if (v.effort && !EFFORTS.includes(v.effort)) errors[`crew.${name}.effort`] = `One of ${EFFORTS.join(', ')}.`;
      // Only what differs from agents/<name>.md is kept, so the file's defaults still apply to the rest.
      const d = agents[name].defaults, o = {};
      if (v.model && v.model !== d.model) o.model = v.model;
      if (v.effort && v.effort !== d.effort) o.effort = v.effort;
      if (Object.keys(o).length) crew[name] = o;
    }
    patch.crew = Object.keys(crew).length ? crew : undefined;
  }
  return { errors, patch };
}
const settingsView = () => ({
  ...cfg,
  crew: ALL.map((name) => ({ name, model: agents[name].model, effort: agents[name].effort, defaults: agents[name].defaults, tools: agents[name].tools, skills: agents[name].skills, mcp: agents[name].mcp })),
});

// ---------- HTTP ----------
await refreshIssues().catch((e) => console.error('Could not read issues:', String(e.stderr || e.message).trim()));
setInterval(tick, 60_000);

const HOSTS = new Set([`localhost:${cfg.port}`, `127.0.0.1:${cfg.port}`]);
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s ? JSON.parse(s) : {})); });
const STATIC = { '/': ['index.html', 'text/html'], '/evidence': ['evidence.html', 'text/html'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/icon.svg': ['icon.svg', 'image/svg+xml'], '/sw.js': ['sw.js', 'text/javascript'] };

const routes = {
  'GET /api/board': (req, res) => json(res, 200, boardView()),
  // What factory.json and agents/*.md set, for the board's settings panel. Read-only: the files are the source.
  'GET /api/settings': (req, res) => json(res, 200, settingsView()),
  'POST /api/settings': async (req, res) => {
    const { errors, patch } = checkSettings(await readBody(req));
    if (Object.keys(errors).length) return json(res, 400, { error: `Fix ${Object.keys(errors).length} field${Object.keys(errors).length > 1 ? 's' : ''} to save.`, errors });
    const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(cfg[k]));
    writeConfig(patch);
    applyCrew();
    if (changed.length) activity('you', `Changed settings: ${changed.join(', ')}.`, { kind: 'decision' });
    json(res, 200, settingsView());
    broadcast({ type: 'board' });
  },
  'GET /api/activity': (req, res) => json(res, 200, readActivity().map((e) => {
    const i = typeof e.ref === 'number' ? issues.find((x) => x.number === e.ref) : null;
    return { ...e, code: i?.code || '', title: i?.title || '', target: typeof e.ref === 'string' ? targets().find((t) => t.id === e.ref)?.name || e.ref : '' };
  })),
  'GET /api/deploy': async (req, res) => json(res, 200, await deployView()),
  'GET /api/deploy/log': (req, res, n, url) => {
    const d = state.deploys.find((x) => x.id === url.searchParams.get('id'));
    if (!d) return json(res, 404, { error: 'No such deploy.' });
    const f = deployLog(d), size = fs.existsSync(f) ? fs.statSync(f).size : 0;
    const text = size ? fs.readFileSync(f, 'utf8').slice(-200_000) : '';
    json(res, 200, { ...d, log: text });
  },
  // Deploying an environment that asks first needs `confirm`: the board sends it from its confirm box.
  'POST /api/deploy': async (req, res) => {
    const { target, env, confirm } = await readBody(req);
    const t = targets().find((x) => x.id === target), e = t?.envs.find((x) => x.name === env);
    if (!e) return json(res, 404, { error: 'No such target or environment.' });
    if (!e.auto && !confirm) return json(res, 400, { error: `${env} asks you first: confirm the deploy.` });
    try { json(res, 200, await startDeploy(t, env, { by: 'you' })); } catch (x) { json(res, 409, { error: x.message }); }
  },
  'POST /api/deploy/stop': async (req, res) => { stopDeploy((await readBody(req)).id) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'That deploy isn’t running.' }); },
  'POST /api/deploy/handled': async (req, res) => {
    const { id } = await readBody(req);
    const d = state.deploys.find((x) => x.id === id);
    if (!d) return json(res, 404, { error: 'No such deploy.' });
    d.handled = true;
    save();
    activity('you', `Marked the failed deploy of ${d.targetName} ${d.env} as handled.`, { ref: d.target, kind: 'decision' });
    broadcast({ type: 'deploy' });
    broadcast({ type: 'board' });
    json(res, 200, { ok: true });
  },
  'POST /api/deploy/investigate': async (req, res) => {
    const { id } = await readBody(req);
    const d = state.deploys.find((x) => x.id === id);
    if (!d || d.status !== 'failed') return json(res, 404, { error: 'No failed deploy with that id.' });
    if (deployer) return json(res, 409, { error: 'The Deployer is already looking into a deploy.' });
    investigate(d).catch(() => {});
    json(res, 200, { ok: true });
  },
  'POST /api/deploy/targets': async (req, res) => {
    const { errors, targets: list } = checkTargets((await readBody(req)).targets);
    if (Object.keys(errors).length) return json(res, 400, { error: `Fix ${Object.keys(errors).length} field${Object.keys(errors).length > 1 ? 's' : ''} to save.`, errors });
    writeConfig({ deploy: { ...(cfg.deploy || {}), targets: list } });
    activity('you', `Saved the deploy targets: ${list.map((t) => t.name).join(', ') || 'none'}.`, { kind: 'decision' });
    broadcast({ type: 'deploy' });
    broadcast({ type: 'board' });
    json(res, 200, { targets: list });
  },
  'POST /api/refresh': async (req, res) => {
    await refreshIssues().catch(() => {});
    json(res, loadError ? 502 : 200, loadError ? { error: 'GitHub still didn’t answer.', loadError } : { ok: true });
  },
  'GET /api/card': (req, res, n) => json(res, 200, cardView(n)),
  'GET /api/log': (req, res, n) => json(res, 200, readLog(n)),
  // What an agent follows: its prompt and everything it can use, for the board's agent panel.
  'GET /api/agent': (req, res, n, url) => {
    const name = url.searchParams.get('name');
    if (!ALL.includes(name)) return json(res, 404, { error: 'No such agent.' });
    const { model, effort, tools, skills, mcp, prompt } = agents[name];
    json(res, 200, { name, model, effort, tools, skills, mcp, prompt });
  },
  // An epic's page: its stories, and the brief factory:idea wrote (docs/epics/<slug>.md, linked from the parent issue;
  // docs/ideas/ for older epics). The brief is read from the base checkout once its PR is merged, from the epic's branch before that.
  'GET /api/epic': async (req, res, n) => {
    const d = epics.find((x) => x.number === n);
    if (!d) return json(res, 404, { error: 'No such epic.' });
    const file = d.body.match(/docs\/(?:epics|ideas)\/[\w.-]+\.md/)?.[0];
    let brief = '', ref = cfg.base || 'main';
    if (file && fs.existsSync(path.join(ROOT, file))) brief = fs.readFileSync(path.join(ROOT, file), 'utf8');
    else if (file) for (const r of ['epic', 'idea'].flatMap((k) => [`origin/${k}/${path.basename(file, '.md')}`, `${k}/${path.basename(file, '.md')}`])) {
      brief = await sh('git', ['show', `${r}:${file}`]).catch(() => '');
      if (brief) { ref = r.replace(/^origin\//, ''); break; }
    }
    const blob = `https://github.com/${cfg.repo}/blob/${ref}/`;
    json(res, 200, { ...d, brief, file: file || null, blob, briefUrl: file && brief ? blob + file : null });
  },
  'GET /api/evidence': (req, res, n) => { const e = readEvidence(n); e ? json(res, 200, e) : json(res, 404, { error: 'No evidence yet: the verifier writes it.' }); },
  // A screenshot from the card's evidence folder: a bare image file name only, never a path.
  'GET /api/shot': (req, res, n, url) => {
    const f = url.searchParams.get('f') || '';
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[f.split('.').pop().toLowerCase()];
    const file = path.join(evidenceDir(n), f);
    if (!type || f !== path.basename(f) || !fs.existsSync(file)) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  },
  'POST /api/auto': async (req, res) => {
    state.auto = auto = !!(await readBody(req)).on;
    save();
    activity('you', auto ? 'Turned Auto on.' : 'Turned Auto off.', { kind: 'decision' });
    json(res, 200, { auto });
    broadcast({ type: 'board' });
    if (auto) tick();
  },
  'POST /api/order': async (req, res) => { state.order = ((await readBody(req)).order || []).map(Number); save(); broadcast({ type: 'board' }); json(res, 200, { ok: true }); },
  'POST /api/run': (req, res, n) => {
    if (live.has(n)) return json(res, 409, { error: 'An agent is talking on this card: wait for it to finish.' });
    if (state.cards[n]?.waiting) return json(res, 409, { error: 'This card waits for your answer.' });
    drive(n);
    json(res, 200, { ok: true });
  },
  'POST /api/stop': async (req, res, n) => {
    const c = card(n);
    c.paused = true;
    save();
    const run = live.get(n);
    if (run) { run.keep = false; run.input.end(); await run.q?.interrupt().catch(() => {}); }
    emit(n, { kind: 'stop', text: 'paused by you' });
    json(res, 200, { ok: true });
  },
  'POST /api/answer': async (req, res, n) => { await answerStop(card(n), (await readBody(req)).text); json(res, 200, { ok: true }); },
  'POST /api/message': async (req, res, n) => {
    const { text, interrupt } = await readBody(req);
    if (!text?.trim()) return json(res, 400, { error: 'Empty message.' });
    const c = state.cards[n];
    const run = live.get(n);
    if (run) {
      emit(n, { kind: 'user', agent: run.agent, text: interrupt ? `(interrupted) ${text}` : text });
      if (interrupt) run.keep = true;
      run.input.push(text);
      if (interrupt) await run.q.interrupt().catch(() => {});
    } else if (c?.lastAgent && c.sessions[c.lastAgent] && !driving.has(n)) {
      runAgent(c, c.lastAgent, text, { resume: c.sessions[c.lastAgent], talk: true }).catch((e) => emit(n, { kind: 'error', text: e.message }));
    } else {
      return json(res, 409, { error: driving.has(n) ? 'The card is waiting for its agent: try again once it starts.' : 'No agent has worked on this card yet. Press Run first.' });
    }
    json(res, 200, { ok: true });
  },
};

http.createServer(async (req, res) => {
  // Local only: refuse other hosts (DNS rebinding) and cross-site requests (CSRF), since a message here runs an agent.
  if (!HOSTS.has(req.headers.host)) return json(res, 403, { error: 'bad host' });
  if (req.method !== 'GET' && (req.headers['content-type'] !== 'application/json' || (req.headers.origin && !HOSTS.has(req.headers.origin.replace(/^https?:\/\//, ''))))) return json(res, 403, { error: 'bad origin' });
  const url = new URL(req.url, 'http://x');
  if (STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }); // a factory update shows on the next load
    return res.end(fs.readFileSync(path.join(HERE, 'public', file)));
  }
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(': hi\n\n');
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }
  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) return json(res, 404, { error: 'not found' });
  const n = Number(url.searchParams.get('n'));
  try { await handler(req, res, n, url); } catch (e) { json(res, 500, { error: e.stderr || e.message }); }
}).listen(cfg.port, '127.0.0.1', () => console.log(`Factory board for ${cfg.repo}: http://localhost:${cfg.port}`));
