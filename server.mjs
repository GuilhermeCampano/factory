// Software factory: board server and conductor.
// Usage: node server.mjs <project path>   (the project has factory.json and openspec/)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { query } from '@anthropic-ai/claude-agent-sdk';

const exec = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || process.cwd());
const cfg = {
  base: 'main',
  setup: '',
  verify: [],
  devServer: '',
  permissionMode: 'auto',
  maxFixRounds: 2,
  maxNewPerSession: 3,
  highImpact: 'data writes, sync, auth, permissions, quotas or limits, money, infra, public API contracts',
  port: 4400,
  ...JSON.parse(fs.readFileSync(path.join(ROOT, 'factory.json'), 'utf8')),
};
if (!fs.existsSync(path.join(ROOT, 'openspec'))) throw new Error(`${ROOT} has no openspec/: run \`openspec init --tools claude\` there first`);
const DATA = path.join(ROOT, '.factory');
fs.mkdirSync(path.join(DATA, 'log'), { recursive: true });
const OPENSPEC = path.join(HERE, 'node_modules/.bin/openspec');

// ---------- shell and GitHub ----------
const sh = async (cmd, args, cwd = ROOT) => (await exec(cmd, args, { cwd, maxBuffer: 64 << 20 })).stdout.trim();
const gh = (...args) => sh('gh', args);
const repo = ['--repo', cfg.repo];
const comment = (n, body) => gh('issue', 'comment', String(n), ...repo, '--body', body);
const label = (n, add) => gh('issue', 'edit', String(n), ...repo, add ? '--add-label' : '--remove-label', 'factory:needs-human').catch(() => {});

let proj; // project id, status field and its options
async function loadProject() {
  const { owner, number } = cfg.project;
  const view = JSON.parse(await gh('project', 'view', String(number), '--owner', owner, '--format', 'json'));
  const { fields } = JSON.parse(await gh('project', 'field-list', String(number), '--owner', owner, '--format', 'json'));
  const status = fields.find((f) => f.name === 'Status');
  proj = { id: view.id, title: view.title, url: view.url, statusId: status.id, columns: status.options };
  await gh('label', 'create', 'factory:needs-human', ...repo, '--color', 'D93F0B').catch(() => {}); // already there
}

let items = [];
async function refreshBoard() {
  const { owner, number } = cfg.project;
  const out = JSON.parse(await gh('project', 'item-list', String(number), '--owner', owner, '--limit', '1000', '--format', 'json'));
  items = out.items
    .filter((i) => i.content?.type === 'Issue' && i.content.repository === cfg.repo)
    .map((i) => ({ id: i.id, number: i.content.number, title: i.title, url: i.content.url, status: i.status || 'Backlog', priority: i.priority || '', labels: i.labels || [] }));
  broadcast({ type: 'board' });
}
async function move(n, column) {
  const it = items.find((i) => i.number === n);
  const opt = proj.columns.find((o) => o.name === column);
  if (!it || !opt || it.status === column) return;
  await gh('project', 'item-edit', '--id', it.id, '--project-id', proj.id, '--field-id', proj.statusId, '--single-select-option-id', opt.id);
  it.status = column;
  broadcast({ type: 'board' });
}

// ---------- state (one record per card the factory touched) ----------
const STATE = path.join(DATA, 'state.json');
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { cards: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
let auto = false;
let startedThisSession = 0;

function card(n) {
  if (!state.cards[n]) {
    const it = items.find((i) => i.number === n);
    const slug = (it?.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
    const change = `issue-${n}${slug ? '-' + slug : ''}`;
    state.cards[n] = { number: n, change, branch: `feature/${change}`, worktree: path.join(DATA, 'worktrees', change), stage: 'plan', sessions: {}, fixRounds: 0, cost: 0 };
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
  if (live.has(n) && e.kind !== 'start') live.get(n).last = e;
  broadcast({ type: 'event', n, e });
}
function readLog(n) {
  const f = path.join(DATA, 'log', `${n}.jsonl`);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').slice(-800).map((l) => JSON.parse(l)) : [];
}

// ---------- agents ----------
const agents = Object.fromEntries(['planner', 'builder', 'reviewer', 'verifier'].map((name) => {
  const [, head, prompt] = fs.readFileSync(path.join(HERE, 'agents', `${name}.md`), 'utf8').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const meta = Object.fromEntries(head.split('\n').map((l) => l.match(/^(\w+):\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  return [name, { model: meta.model, effort: meta.effort, disallowedTools: (meta.disallowedTools || '').split(',').map((s) => s.trim()).filter(Boolean), prompt }];
}));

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

const live = new Map(); // issue number -> { agent, q, input, last, started }
const brief = (i = {}) => String(i.command || i.file_path || i.pattern || i.skill || i.description || i.url || JSON.stringify(i)).slice(0, 160);

function toEvents(m) {
  if (m.type === 'assistant') {
    return m.message.content.flatMap((b) =>
      b.type === 'text' && b.text.trim() ? [{ kind: 'text', text: b.text, sub: !!m.parent_tool_use_id }]
      : b.type === 'tool_use' ? [{ kind: 'tool', text: `${b.name} · ${brief(b.input)}`, sub: !!m.parent_tool_use_id }]
      : []);
  }
  if (m.type === 'system' && ['task_started', 'task_progress'].includes(m.subtype)) return [{ kind: 'progress', text: m.summary || m.description, sub: true }];
  if (m.type === 'result') return [{ kind: 'result', text: `${m.subtype} · ${Math.round(m.duration_ms / 60000)} min · $${(m.total_cost_usd || 0).toFixed(2)}` }];
  return [];
}

// Runs one agent session on a card. Returns its structured answer, or null if stopped.
async function runAgent(c, name, prompt, { resume, talk = false } = {}) {
  const a = agents[name];
  const input = inbox();
  input.push(prompt);
  const q = query({
    prompt: input,
    options: {
      cwd: c.worktree,
      model: a.model,
      effort: a.effort,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: a.prompt },
      settingSources: ['user', 'project', 'local'],
      permissionMode: cfg.permissionMode,
      disallowedTools: a.disallowedTools,
      agentProgressSummaries: true,
      ...(talk ? {} : { outputFormat: { type: 'json_schema', schema: ANSWER } }),
      ...(resume ? { resume } : {}),
    },
  });
  const run = { agent: name, q, input, started: Date.now() };
  live.set(c.number, run);
  c.lastAgent = name;
  emit(c.number, { kind: 'start', agent: name, text: talk ? 'talk' : c.stage });
  emit(c.number, { kind: 'user', agent: name, text: prompt });
  let answer = null;
  try {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') { c.sessions[name] = m.session_id; save(); }
      for (const e of toEvents(m)) emit(c.number, { agent: name, ...e });
      if (m.type === 'result') {
        c.cost += m.total_cost_usd || 0;
        if (m.structured_output) answer = m.structured_output;
        run.minutes = Math.round((Date.now() - run.started) / 60000);
        // ponytail: ends after the first result; a message sent in the last instant of a turn may go unanswered (resend it).
        input.end();
      }
    }
  } finally {
    live.delete(c.number);
    save();
    broadcast({ type: 'board' });
  }
  if (!talk && answer) {
    await comment(c.number, `Factory · ${c.stage} · ${name} (${a.model} · ${a.effort}) · ${answer.status} · ${run.minutes ?? '?'} min · $${c.cost.toFixed(2)} so far`).catch(() => {});
  }
  return answer;
}

// ---------- stops ----------
async function stop(c, title, questions = [], kind = 'questions') {
  const lines = questions.map((q, i) =>
    `${i + 1}. ${q.type ? `[${q.type}] ` : ''}${q.text}\n${(q.options || []).map((o, j) => `   ${String.fromCharCode(97 + j)}) ${o}${j === q.recommended ? ' (recommended)' : ''}`).join('\n')}`);
  c.waiting = { title, kind, questions, at: new Date().toISOString() };
  save();
  await comment(c.number, `Factory · needs you · ${title}\n\n${lines.join('\n\n')}\n\nReply on the board or in a comment, e.g. \`1b 2a\`, \`all recommended\` or \`approve\`.`);
  await label(c.number, true);
  emit(c.number, { kind: 'stop', text: title });
}

async function answerStop(c, text, { post = true } = {}) {
  if (!c.waiting) return;
  if (post) await comment(c.number, text);
  await label(c.number, false);
  if (c.waiting.kind === 'approve' && /^\s*approve/i.test(text)) { c.approved = true; c.stage = 'build'; }
  else c.answer = text;
  c.waiting = null;
  save();
  emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
  drive(c.number);
}

// ---------- the pipeline ----------
const ctx = (c) => `Repo ${cfg.repo}. Issue #${c.number}. Change \`${c.change}\`. Base branch ${cfg.base}.`;

async function ensureWorktree(c) {
  if (fs.existsSync(c.worktree)) return;
  await sh('git', ['fetch', 'origin', cfg.base]);
  const exists = await sh('git', ['branch', '--list', c.branch]);
  await sh('git', ['worktree', 'add', ...(exists ? [] : ['-b', c.branch]), c.worktree, exists ? c.branch : `origin/${cfg.base}`]);
  if (cfg.setup) await sh('sh', ['-c', cfg.setup], c.worktree);
}

// The owner's answer to a review, verify or stuck stop goes to the builder as a fix, with one more round allowed.
function ownerFix(c) {
  const a = c.answer;
  c.answer = null;
  c.fixRounds = Math.min(c.fixRounds, cfg.maxFixRounds - 1);
  return fix(c, [`The owner decided: ${a}`]);
}

async function fix(c, items) {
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
    if (r.status !== 'ready') return stop(c, r.status === 'blocked' ? 'blocked' : 'plan questions', r.questions || []);
    if (r.impact === 'high' && !c.approved) {
      return stop(c, 'approve the plan', [{ text: `${r.summary}\n\nImpact high: ${r.impactReason || ''}`, options: ['approve', 'replan with my notes'], recommended: 0 }], 'approve');
    }
    await move(c.number, 'Ready');
    c.stage = 'build';
  },
  async build(c) {
    await move(c.number, 'In progress');
    const r = c.answer
      ? await runAgent(c, 'builder', `${ctx(c)} Job: answer. The owner answered:\n\n${c.answer}`, { resume: c.sessions.builder })
      : await runAgent(c, 'builder', `${ctx(c)} Job: build.\n\nVerify commands:\n${cfg.verify.join('\n')}`);
    c.answer = null;
    if (!r) return;
    if (r.pr) c.pr = r.pr;
    if (r.status !== 'built' && r.status !== 'fixed') return stop(c, `build ${r.status}`, r.questions || []);
    await move(c.number, 'In review');
    c.stage = 'review';
  },
  async review(c) {
    if (c.answer) return ownerFix(c);
    const r = await runAgent(c, 'reviewer', `${ctx(c)} PR #${c.pr}.`);
    if (!r) return;
    if (r.status === 'clean') c.stage = 'verify';
    else if (r.status === 'blockers') await fix(c, r.items || []);
    else await stop(c, 'review questions', r.questions || []);
  },
  async verify(c) {
    if (c.answer) return ownerFix(c);
    const r = await runAgent(c, 'verifier', `${ctx(c)} PR #${c.pr}.\n\nVerify commands:\n${cfg.verify.join('\n')}\n\nDev server: ${cfg.devServer || 'none'}`);
    if (!r) return;
    if (r.status !== 'pass') return fix(c, r.items || []);
    c.evidence = r.evidence;
    c.stage = 'handoff';
  },
  async handoff(c) {
    const wt = c.worktree;
    await sh(OPENSPEC, ['archive', c.change, '--yes'], wt);
    await sh('git', ['add', '-A'], wt);
    await sh('git', ['commit', '-m', `chore(${c.change}): archive openspec change`], wt).catch(() => {});
    await sh('git', ['push'], wt);
    const pr = String(c.pr);
    const body = (await gh('pr', 'view', pr, ...repo, '--json', 'body', '-q', '.body')).replace(/\n## Evidence[\s\S]*$/, '');
    await gh('pr', 'edit', pr, ...repo, '--body', `${body}\n\n## Evidence\n\n${c.evidence || ''}`);
    await gh('pr', 'ready', pr, ...repo);
    await comment(c.number, `Factory · ready for you · PR #${pr}\n\nReviewed and verified (${c.fixRounds} fix rounds, $${c.cost.toFixed(2)}). Read the walkthrough on the PR and merge when CI is green.`);
    emit(c.number, { kind: 'stop', text: `ready for you · PR #${pr}` });
    c.stage = 'merge';
  },
};

const driving = new Set();
async function drive(n) {
  if (driving.has(n)) return;
  driving.add(n);
  const c = card(n);
  c.paused = false;
  try {
    while (!c.waiting && !c.paused && STAGES[c.stage]) {
      await STAGES[c.stage](c);
      save();
      broadcast({ type: 'board' });
    }
  } catch (e) {
    emit(n, { kind: 'error', text: e.stderr || e.message });
    c.paused = true;
    save();
  } finally {
    driving.delete(n);
    broadcast({ type: 'board' });
    if (auto) setTimeout(tick, 1000);
  }
}

// ---------- the loop ----------
const PRIORITY = { P0: 0, P1: 1, P2: 2 };
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await refreshBoard();
    // Owner replies posted on GitHub release a stop.
    for (const c of Object.values(state.cards).filter((c) => c.waiting)) {
      const { comments } = JSON.parse(await gh('issue', 'view', String(c.number), ...repo, '--json', 'comments'));
      const reply = comments.findLast((m) => m.createdAt > c.waiting.at && !m.body.startsWith('Factory ·'));
      if (reply) await answerStop(c, reply.body, { post: false });
    }
    if (!auto || driving.size) return;
    const open = (i) => !state.cards[i.number]?.waiting && !state.cards[i.number]?.paused && !i.labels.some((l) => l.startsWith('factory:'));
    const unfinished = items.find((i) => open(i) && state.cards[i.number] && STAGES[state.cards[i.number].stage]);
    if (unfinished) return void drive(unfinished.number);
    if (startedThisSession >= cfg.maxNewPerSession) { auto = false; broadcast({ type: 'board' }); return; }
    const next = ['Ready', 'Backlog'].flatMap((col) =>
      items.filter((i) => i.status === col && open(i) && !state.cards[i.number]).sort((a, b) => (PRIORITY[a.priority] ?? 9) - (PRIORITY[b.priority] ?? 9) || a.number - b.number))[0];
    if (next) { startedThisSession++; drive(next.number); }
  } catch (e) {
    console.error('tick:', e.stderr || e.message);
  } finally {
    ticking = false;
  }
}

await loadProject();
await refreshBoard();
setInterval(tick, 60_000);

// ---------- HTTP ----------
const HOSTS = new Set([`localhost:${cfg.port}`, `127.0.0.1:${cfg.port}`]);
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s ? JSON.parse(s) : {})); });

function boardView() {
  return {
    project: { title: proj.title, url: proj.url, repo: cfg.repo },
    columns: proj.columns.map((o) => o.name),
    auto,
    cards: items.map((i) => {
      const c = state.cards[i.number];
      const l = live.get(i.number);
      return { ...i, factory: c && { stage: c.stage, change: c.change, pr: c.pr, impact: c.impact, waiting: c.waiting, paused: c.paused, cost: c.cost, fixRounds: c.fixRounds, lastAgent: c.lastAgent },
        live: l && { agent: l.agent, since: l.started, last: l.last } };
    }),
  };
}

const routes = {
  'GET /api/board': (req, res) => json(res, 200, boardView()),
  'GET /api/log': (req, res, n) => json(res, 200, readLog(n)),
  'POST /api/auto': async (req, res) => { auto = !!(await readBody(req)).on; json(res, 200, { auto }); broadcast({ type: 'board' }); if (auto) tick(); },
  'POST /api/run': (req, res, n) => { const c = card(n); c.paused = false; if (!STAGES[c.stage] && c.stage !== 'merge') c.stage = 'plan'; drive(n); json(res, 200, { ok: true }); },
  'POST /api/stop': async (req, res, n) => {
    const c = card(n); c.paused = true; save();
    const l = live.get(n);
    if (l) { await l.q.interrupt().catch(() => {}); l.input.end(); }
    emit(n, { kind: 'stop', text: 'stopped by the owner' });
    json(res, 200, { ok: true });
  },
  'POST /api/answer': async (req, res, n) => { await answerStop(card(n), (await readBody(req)).text); json(res, 200, { ok: true }); },
  'POST /api/message': async (req, res, n) => {
    const { text } = await readBody(req);
    const c = card(n);
    const l = live.get(n);
    if (l) { l.input.push(text); emit(n, { kind: 'user', agent: l.agent, text }); }
    else if (c.lastAgent && c.sessions[c.lastAgent]) runAgent(c, c.lastAgent, text, { resume: c.sessions[c.lastAgent], talk: true }).catch((e) => emit(n, { kind: 'error', text: e.message }));
    else return json(res, 409, { error: 'No agent has worked on this card yet. Press Run first.' });
    json(res, 200, { ok: true });
  },
};

http.createServer(async (req, res) => {
  // Local only: refuse other hosts (DNS rebinding) and cross-site requests (CSRF), since a message here runs an agent.
  if (!HOSTS.has(req.headers.host)) return json(res, 403, { error: 'bad host' });
  if (req.method !== 'GET' && (req.headers['content-type'] !== 'application/json' || (req.headers.origin && !HOSTS.has(req.headers.origin.replace(/^https?:\/\//, ''))))) return json(res, 403, { error: 'bad origin' });
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(fs.readFileSync(path.join(HERE, 'public/index.html'))); }
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(': hi\n\n');
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }
  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) return json(res, 404, { error: 'not found' });
  const n = Number(url.searchParams.get('n'));
  try { await handler(req, res, n); } catch (e) { json(res, 500, { error: e.stderr || e.message }); }
}).listen(cfg.port, '127.0.0.1', () => console.log(`Factory board for ${cfg.repo}: http://localhost:${cfg.port}`));
