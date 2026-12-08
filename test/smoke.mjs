// Runs the server against a fake `gh` in a fresh folder: first-run setup, the board, the Inbox order,
// a card's tasks and QA matrix read from OpenSpec, and the local-only guards.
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

// Card #2 is mid-build: its worktree has an OpenSpec change with tasks and a QA matrix.
const change = 'issue-2-settings';
fs.mkdirSync(path.join(wt, 'openspec/changes', change), { recursive: true });
fs.writeFileSync(path.join(wt, 'openspec/changes', change, 'tasks.md'),
  '## 1. Build\n- [x] 1.1 One route\n- [ ] 1.2 Redirect old URLs\n\n## QA matrix\n- [ ] H1 all sections show → visible (check: component)\n- [ ] W1 n/a: no sign-in\n');
fs.writeFileSync(path.join(wt, 'openspec/changes', change, 'proposal.md'), '# Settings\n\n## Why\n\nOne list is easier to scan.\n\n## What Changes\n- x\n');
fs.writeFileSync(path.join(proj, '.factory/state.json'), JSON.stringify({ cards: { 2: { number: 2, title: 'Settings', url: 'https://github.com/me/app/issues/2', change, worktree: wt, stage: 'build', sessions: {}, timeline: [], fixRounds: 0, cost: 0 } } }));

const issue = (n, labels = []) => ({ number: n, title: `Card ${n}`, url: `https://github.com/me/app/issues/${n}`, labels: labels.map((name) => ({ name })) });
const canned = {
  'repo view': 'me/app',
  'issue list': JSON.stringify([issue(1, ['P2']), issue(2), issue(3, ['priority:P1'])]),
};
fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const c = ${JSON.stringify(canned)}; process.stdout.write(c[process.argv.slice(2, 4).join(' ')] || '');`, { mode: 0o755 });

const server = spawn(process.execPath, ['server.mjs', proj], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_PORT: '4499' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, fail) => { server.stdout.on('data', (d) => String(d).includes('http://') && ok()); server.on('exit', () => fail(new Error('server exited'))); });
const url = 'http://127.0.0.1:4499';
const post = (p, body) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
try {
  // First run wrote the config, set up OpenSpec and ignored .factory/.
  const cfg = JSON.parse(fs.readFileSync(path.join(proj, 'factory.json'), 'utf8'));
  assert.deepEqual([cfg.repo, cfg.setup, cfg.verify], ['me/app', 'npm ci', ['npm run lint', 'npm test']]);
  assert.ok(fs.existsSync(path.join(proj, 'openspec')), 'openspec init ran');
  assert.match(fs.readFileSync(path.join(proj, '.gitignore'), 'utf8'), /^\.factory\/$/m);

  let board = await (await fetch(`${url}/api/board`)).json();
  assert.deepEqual(board.columns, ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done']);
  assert.deepEqual(board.crew.map((a) => a.name), ['planner', 'builder', 'reviewer', 'verifier']);
  const inbox = () => board.cards.filter((c) => c.column === 'Inbox').map((c) => c.number);
  assert.deepEqual(inbox(), [3, 1], 'Inbox sorted by priority label');
  const two = board.cards.find((c) => c.number === 2);
  assert.equal(two.column, 'Build');
  assert.deepEqual(two.progress, { done: 1, total: 2 }, 'progress from tasks.md, QA rows excluded');

  assert.equal((await post('/api/order', { order: [1, 3] })).status, 200);
  board = await (await fetch(`${url}/api/board`)).json();
  assert.deepEqual(inbox(), [1, 3], 'the owner\'s order wins');

  const card = await (await fetch(`${url}/api/card?n=2`)).json();
  assert.equal(card.proposal, 'One list is easier to scan.');
  assert.deepEqual(card.qa, [{ id: 'H1', text: 'all sections show → visible', check: 'component', done: false }, { id: 'W1', text: 'n/a: no sign-in', check: '', done: false }]);

  for (const p of ['/', '/manifest.webmanifest', '/icon.svg', '/sw.js']) assert.equal((await fetch(url + p)).status, 200, p);
  const status = await new Promise((ok) => http.get({ port: 4499, path: '/api/board', headers: { host: 'evil.example:4499' } }, (r) => ok(r.statusCode)));
  assert.equal(status, 403, 'other hosts refused');
  assert.equal((await fetch(`${url}/api/auto`, { method: 'POST', body: '{"on":true}' })).status, 403, 'non-JSON posts refused');
  assert.equal((await fetch(`${url}/api/auto`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' })).status, 403, 'cross-site posts refused');
  assert.equal((await post('/api/message?n=1', { text: 'hi' })).status, 409, 'no agent to talk to yet');
  console.log('smoke: ok');
} finally {
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
