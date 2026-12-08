// Starts the server against a fake `gh` and checks the board API and the local-only guards.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-'));
const proj = path.join(tmp, 'proj');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(path.join(proj, 'openspec'), { recursive: true });
fs.mkdirSync(bin);
fs.writeFileSync(path.join(proj, 'factory.json'), JSON.stringify({ repo: 'me/app', project: { owner: 'me', number: 1 }, port: 4499 }));
const item = (n, status, priority) => ({ id: `I${n}`, title: `Card ${n}`, status, priority, labels: [], content: { type: 'Issue', number: n, repository: 'me/app', url: `https://x/${n}` } });
const canned = {
  'project view': { id: 'P1', title: 'App', url: 'https://x/p' },
  'project field-list': { fields: [{ name: 'Status', id: 'F1', options: ['Backlog', 'Ready', 'In progress', 'In review', 'Done'].map((name, i) => ({ id: `O${i}`, name })) }] },
  'project item-list': { items: [item(1, 'Backlog', 'P1'), item(2, 'Ready', 'P0'), { ...item(3, 'Ready'), content: { ...item(3).content, repository: 'other/repo' } }] },
};
fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const c = ${JSON.stringify(canned)}; const k = process.argv.slice(2, 4).join(' ');
process.stdout.write(c[k] ? JSON.stringify(c[k]) : '');`, { mode: 0o755 });

const server = spawn(process.execPath, ['server.mjs', proj], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok) => server.stdout.on('data', (d) => String(d).includes('http://') && ok()));
const url = 'http://127.0.0.1:4499';
try {
  const board = await (await fetch(`${url}/api/board`)).json();
  assert.deepEqual(board.columns, ['Backlog', 'Ready', 'In progress', 'In review', 'Done']);
  assert.deepEqual(board.cards.map((c) => c.number), [1, 2], 'only issues of the configured repo');
  assert.equal((await fetch(`${url}/`)).status, 200);
  const status = await new Promise((ok) => http.get({ port: 4499, path: '/api/board', headers: { host: 'evil.example:4499' } }, (r) => ok(r.statusCode)));
  assert.equal(status, 403, 'other hosts refused');
  assert.equal((await fetch(`${url}/api/auto`, { method: 'POST', body: '{"on":true}' })).status, 403, 'non-JSON posts refused');
  assert.equal((await fetch(`${url}/api/auto`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' })).status, 403, 'cross-site posts refused');
  const msg = await fetch(`${url}/api/message?n=1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"hi"}' });
  assert.equal(msg.status, 409, 'no agent to talk to yet');
  console.log('smoke: ok');
} finally {
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
