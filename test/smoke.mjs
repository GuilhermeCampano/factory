// Runs the server against a fake `gh` in a fresh folder: first-run setup, the board, the Inbox order,
// a card's tasks and QA matrix read from its spec, each agent's limits, and the local-only guards.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-'));
const proj = path.join(tmp, 'proj');
const bin = path.join(tmp, 'bin');
const wt = path.join(tmp, 'wt');
fs.mkdirSync(path.join(proj, '.factory'), { recursive: true });
fs.mkdirSync(bin);
fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ scripts: { test: 'x', lint: 'y' } }));
fs.writeFileSync(path.join(proj, 'package-lock.json'), '{}');

// Card #2 is mid-build: its worktree has a spec with tasks and a QA matrix.
const change = 'issue-2-settings';
fs.mkdirSync(path.join(wt, 'docs/specs'), { recursive: true });
fs.writeFileSync(path.join(wt, 'docs/specs', `${change}.md`), '# Settings (#2)\n\nImpact: medium. Users see it.\n\n## Why\n\nOne list is easier to scan.\n\n## Acceptance criteria\n- AC1 Given settings, when opened, then one list\n\n'
  + '## Tasks\n- [x] 1 `a.ts` – one route – simpler\n- [ ] 2 `b.ts` – redirect old URLs – links\n\n## QA matrix\n- [ ] H1 all sections show → visible (check: component)\n- [ ] W1 n/a: no sign-in\n');
// Card #2 also has a verifier run: its cases and one screenshot.
fs.mkdirSync(path.join(proj, '.factory/evidence/2'), { recursive: true });
fs.writeFileSync(path.join(proj, '.factory/evidence/2/evidence.json'), JSON.stringify({ number: 2, title: 'Settings', cases: [{ id: 'H1', kind: 'happy', text: 'all sections show', result: 'pass', shots: ['h1-phone.png'] }], found: [] }));
fs.writeFileSync(path.join(proj, '.factory/evidence/2/h1-phone.png'), 'png');
fs.writeFileSync(path.join(proj, '.factory/state.json'), JSON.stringify({ cards: { 2: { number: 2, title: 'Settings', url: 'https://github.com/me/app/issues/2', change, worktree: wt, stage: 'build', sessions: {}, timeline: [], fixRounds: 0, cost: 0 } } }));

const issue = (n, labels = [], body = '') => ({ number: n, title: `Card ${n}`, url: `https://github.com/me/app/issues/${n}`, labels: labels.map((name) => ({ name })), body });
const canned = {
  'repo view': 'me/app',
  'issue list': JSON.stringify([issue(1, ['P2'], 'Value.\n\nDepends on: #3, #99'), issue(2), issue(3, ['priority:P1'])]),
};
fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const c = ${JSON.stringify(canned)}; process.stdout.write(c[process.argv.slice(2, 4).join(' ')] || '');`, { mode: 0o755 });

const server = spawn(process.execPath, ['server.mjs', proj], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_PORT: '4499' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, fail) => { server.stdout.on('data', (d) => String(d).includes('http://') && ok()); server.on('exit', () => fail(new Error('server exited'))); });
const url = 'http://127.0.0.1:4499';
const post = (p, body) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
try {
  // First run wrote the config and ignored .factory/, and installed nothing else in the repo.
  const cfg = JSON.parse(fs.readFileSync(path.join(proj, 'factory.json'), 'utf8'));
  assert.deepEqual([cfg.repo, cfg.setup, cfg.verify], ['me/app', 'npm ci', ['npm run lint', 'npm test']]);
  assert.deepEqual(fs.readdirSync(proj).sort(), ['.factory', '.gitignore', 'factory.json', 'package-lock.json', 'package.json']);
  assert.match(fs.readFileSync(path.join(proj, '.gitignore'), 'utf8'), /^\.factory\/$/m);

  let board = await (await fetch(`${url}/api/board`)).json();
  assert.deepEqual(board.columns, ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done']);
  assert.deepEqual(board.crew.map((a) => a.name), ['planner', 'builder', 'reviewer', 'verifier', 'deployer']);
  const inbox = () => board.cards.filter((c) => c.column === 'Inbox').map((c) => c.number);
  assert.deepEqual(inbox(), [3, 1], 'Inbox sorted by priority label');
  assert.deepEqual(board.cards.find((c) => c.number === 1).waitsFor, [3], 'waits for open dependencies only (#99 is closed)');
  const two = board.cards.find((c) => c.number === 2);
  assert.equal(two.column, 'Build');
  assert.deepEqual(two.progress, { done: 1, total: 2 }, 'progress from the spec\'s tasks, QA rows excluded');

  assert.equal((await post('/api/order', { order: [1, 3] })).status, 200);
  board = await (await fetch(`${url}/api/board`)).json();
  assert.deepEqual(inbox(), [1, 3], 'the owner\'s order wins');

  const card = await (await fetch(`${url}/api/card?n=2`)).json();
  assert.equal(card.proposal, 'One list is easier to scan.');
  assert.deepEqual(card.qa, [{ id: 'H1', text: 'all sections show → visible', check: 'component', done: false }, { id: 'W1', text: 'n/a: no sign-in', check: '', done: false }]);

  // The evidence page, its data and its screenshots; nothing outside the card's evidence folder.
  assert.equal(card.evidencePage, true);
  assert.equal((await (await fetch(`${url}/api/evidence?n=2`)).json()).cases[0].id, 'H1');
  assert.equal((await fetch(`${url}/api/evidence?n=1`)).status, 404, 'no evidence before the verifier runs');
  const png = await fetch(`${url}/api/shot?n=2&f=h1-phone.png`);
  assert.deepEqual([png.status, png.headers.get('content-type'), await png.text()], [200, 'image/png', 'png']);
  for (const f of ['../state.json', 'evidence.json', '..%2F..%2Fstate.json', '/etc/hosts.png']) assert.equal((await fetch(`${url}/api/shot?n=2&f=${f}`)).status, 404, `refused: ${f}`);
  // What an agent follows, for the agent panel.
  const reviewer = await (await fetch(`${url}/api/agent?name=reviewer`)).json();
  assert.deepEqual([reviewer.skills, reviewer.tools.includes('Edit'), reviewer.prompt.startsWith('# Factory reviewer')], [['factory:review'], false, true]);
  assert.equal((await fetch(`${url}/api/agent?name=constructor`)).status, 404, 'only crew members');
  for (const p of ['/', '/evidence', '/manifest.webmanifest', '/icon.svg', '/sw.js']) assert.equal((await fetch(url + p)).status, 200, p);
  const status = await new Promise((ok) => http.get({ port: 4499, path: '/api/board', headers: { host: 'evil.example:4499' } }, (r) => ok(r.statusCode)));
  assert.equal(status, 403, 'other hosts refused');
  assert.equal((await fetch(`${url}/api/auto`, { method: 'POST', body: '{"on":true}' })).status, 403, 'non-JSON posts refused');
  assert.equal((await fetch(`${url}/api/auto`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' })).status, 403, 'cross-site posts refused');
  assert.equal((await post('/api/message?n=1', { text: 'hi' })).status, 409, 'no agent to talk to yet');
  // Each agent's limits: the Reviewer, Verifier and Deployer never edit, only the Verifier has a browser, and each has only its own skill.
  for (const [name, edits, mcp, skills] of [['planner', true, '', 'factory:plan'], ['builder', true, '', 'factory:build'], ['reviewer', false, '', 'factory:review'], ['verifier', false, 'playwright', 'factory:verify'], ['deployer', false, '', '']]) {
    const head = fs.readFileSync(new URL(`../agents/${name}.md`, import.meta.url), 'utf8').split('---')[1];
    const field = (k) => (head.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')) || [])[1] || '';
    assert.equal(/\b(Edit|Write)\b/.test(field('tools')), edits, `${name} edits`);
    assert.deepEqual([field('mcp'), field('skills')], [mcp, skills], name);
  }
  // Settings: bad fields come back by name and nothing is written; a good save lands in factory.json and the activity log.
  let r = await post('/api/settings', { maxFixRounds: 12, permissionMode: 'yolo', crew: { builder: { model: 'gpt' } }, base: '' });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys((await r.json()).errors).sort(), ['base', 'crew.builder.model', 'maxFixRounds', 'permissionMode']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(proj, 'factory.json'), 'utf8')).maxFixRounds, cfg.maxFixRounds, 'a refused save writes nothing');
  r = await post('/api/settings', { maxFixRounds: 3, crew: { builder: { model: 'sonnet' } } });
  assert.equal(r.status, 200, await r.clone().text());
  const saved = JSON.parse(fs.readFileSync(path.join(proj, 'factory.json'), 'utf8'));
  assert.deepEqual([saved.maxFixRounds, saved.crew], [3, { builder: { model: 'sonnet' } }]);
  const log = await (await fetch(`${url}/api/activity`)).json();
  assert.ok(log.some((e) => e.who === 'you' && /Changed settings/.test(e.text)), 'the save is in the activity log');

  // Deploy targets: checked field by field; production never deploys by itself, and it asks first.
  r = await post('/api/deploy/targets', { targets: [{ name: '', kind: 'workflow', workflow: 'deploy', envs: [], health: { url: 'ftp://x', wait: 1 } }] });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys((await r.json()).errors).sort(), ['0.envs', '0.health.url', '0.health.wait', '0.name', '0.workflow']);
  r = await post('/api/deploy/targets', { targets: [{ name: 'API', command: 'echo ship {env}', envs: [{ name: 'production', auto: true }] }] });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).targets.map((t) => [t.id, t.kind, t.envs]), [['api', 'command', [{ name: 'production', auto: false }]]]);
  const dv = await (await fetch(`${url}/api/deploy`)).json();
  assert.deepEqual(dv.targets.map((t) => t.envs.map((e) => [e.name, e.asks, e.prod])), [[['production', true, true]]]);
  assert.equal((await post('/api/deploy', { target: 'api', env: 'production' })).status, 400, 'production needs a confirm');
  assert.equal((await post('/api/deploy', { target: 'api', env: 'nope', confirm: true })).status, 404);
  assert.equal((await fetch(`${url}/api/deploy/log?id=nope`)).status, 404);
  assert.equal((await fetch(`${url}/api/agent?name=deployer`)).status, 200, 'the Deployer is in the crew');
  console.log('smoke: ok');
} finally {
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
