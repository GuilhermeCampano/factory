// The board from the terminal: `factory status`, `run`, `stop`, `answer`, `say`, `auto` and `deploy` call the running
// factory's local API, the one the board's page uses, and a deploy asks before it ships, as the confirm box does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { clientCli, portOf, questionLines, statusLines } from '../dist/client.js';

const board = {
  repo: 'me/app',
  auto: false,
  spentToday: 1.5,
  inFlight: 2,
  maxInFlight: 3,
  columns: ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'],
  crew: [
    { name: 'builder', card: 7 },
    { name: 'planner', card: null },
  ],
  deployStops: [],
  cards: [
    { number: 3, code: 'PAY-01', title: 'Payout list', column: 'Inbox' },
    {
      number: 5,
      code: 'PAY-02',
      title: 'Payout export',
      column: 'Plan',
      waiting: {
        title: 'Approve the plan',
        kind: 'questions',
        questions: [{ text: 'CSV or XLSX?', options: ['CSV', 'XLSX'], recommended: 0 }],
      },
    },
    {
      number: 7,
      code: 'PAY-03',
      title: 'Payout filter',
      column: 'Build',
      working: true,
      agent: 'builder',
      last: 'Running tests',
    },
    { number: 9, code: 'PAY-04', title: 'Payout total', column: 'Merge', pr: 41, ready: true },
  ],
};

/** A fake running factory: canned answers by route, and every request it got. */
function factory(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const route = `${init.method ?? 'GET'} ${u.pathname}`;
    calls.push({ route, query: u.search, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers });
    const r = routes[route];
    const [status, data] = typeof r === 'function' ? r(u, calls.at(-1).body) : (r ?? [404, { error: 'not found' }]);
    return { ok: status < 400, status, json: async () => data };
  };
  return { calls, fetch };
}
const deps = (f, more = {}) => ({
  fetch: f.fetch,
  ask: null,
  env: {},
  sleep: async () => {},
  print: () => {},
  ...more,
});
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'factory-client-'));

test('status leads with what needs the owner, with the stop’s questions, then each column', async () => {
  const f = factory({ 'GET /api/board': [200, board] });
  const r = await clientCli('status', [], root(), deps(f));
  assert.equal(r.code, 0);
  const text = r.out.join('\n');
  assert.match(text, /^me\/app · Auto off · 2 in flight of 3 · \$1\.50 today/);
  assert.match(
    text,
    /Needs you:\n {2}PAY-02 #5 Payout export \(Plan\): answer: Approve the plan\n {6}1\. CSV or XLSX\?\n {9}a\) CSV \(recommended\)\n {9}b\) XLSX\n {6}→ factory answer 5 "…"/,
  );
  assert.match(text, /PAY-04 #9 Payout total \(Merge\): merge PR #41/);
  assert.match(text, /Build \(1\)\n {2}PAY-03 #7 Payout filter · builder: Running tests/);
  assert.match(text, /Crew: builder on #7/);
  const json = await clientCli('status', ['--json'], root(), deps(f));
  assert.deepEqual(JSON.parse(json.out[0]), board);
});

test('a stop that lists its own lines shows them as written', () => {
  assert.deepEqual(questionLines({ lines: ['1. Which?', '   a) this'] }), ['1. Which?', '   a) this']);
  assert.deepEqual(
    statusLines({ ...board, cards: [] }).slice(1),
    ['', 'Crew: builder on #7'],
    'nothing waits: no Needs you',
  );
});

test('run, stop, answer and say post what the board posts, as JSON', async () => {
  const ok = [200, { ok: true }];
  const f = factory({
    'GET /api/board': [200, board],
    'POST /api/run': ok,
    'POST /api/stop': ok,
    'POST /api/answer': ok,
    'POST /api/message': ok,
  });
  assert.deepEqual((await clientCli('run', ['3'], root(), deps(f))).out, ['#3 carries on.']);
  assert.deepEqual((await clientCli('stop', ['#7'], root(), deps(f))).out, ['#7 is paused. Its work is kept.']);
  assert.equal((await clientCli('answer', ['5', '1a'], root(), deps(f))).code, 0);
  assert.equal((await clientCli('say', ['7', 'use', 'the', 'helper', '--interrupt'], root(), deps(f))).code, 0);
  const posts = f.calls.filter((c) => c.route.startsWith('POST'));
  assert.deepEqual(
    posts.map((c) => [c.route, c.query, c.body]),
    [
      ['POST /api/run', '?n=3', {}],
      ['POST /api/stop', '?n=7', {}],
      ['POST /api/answer', '?n=5', { text: '1a' }],
      ['POST /api/message', '?n=7', { text: 'use the helper', interrupt: true }],
    ],
  );
  assert.ok(
    posts.every((c) => c.headers['content-type'] === 'application/json'),
    'the API refuses anything else',
  );
});

test('answer refuses a card that waits for nothing, and bad usage says how', async () => {
  const f = factory({ 'GET /api/board': [200, board] });
  const r = await clientCli('answer', ['7', 'yes'], root(), deps(f));
  assert.equal(r.code, 1);
  assert.match(r.err[0], /#7 doesn't wait for an answer/);
  assert.equal(f.calls.filter((c) => c.route === 'POST /api/answer').length, 0);
  assert.equal((await clientCli('run', [], root(), deps(f))).code, 2);
  assert.equal((await clientCli('answer', ['5'], root(), deps(f))).code, 2);
  assert.equal((await clientCli('auto', ['maybe'], root(), deps(f))).code, 2);
});

test('the factory’s refusal and a factory that is not running are told plainly', async () => {
  const f = factory({ 'POST /api/run': [409, { error: 'This card waits for your answer.' }] });
  const r = await clientCli('run', ['5'], root(), deps(f));
  assert.deepEqual([r.code, r.err], [1, ['This card waits for your answer.']]);
  const down = {
    fetch: async () => {
      throw new Error('ECONNREFUSED');
    },
  };
  const d = await clientCli('status', [], root(), deps(down));
  assert.equal(d.code, 1);
  assert.match(d.err[0], /No factory answers at http:\/\/127\.0\.0\.1:4400: start it/);
});

test('auto reads or sets Auto', async () => {
  const f = factory({ 'GET /api/board': [200, board], 'POST /api/auto': (u, body) => [200, { auto: body.on }] });
  assert.deepEqual((await clientCli('auto', [], root(), deps(f))).out, ['Auto is off.']);
  assert.deepEqual((await clientCli('auto', ['on'], root(), deps(f))).out, [
    'Auto is on: it takes cards from the Inbox.',
  ]);
  assert.deepEqual(f.calls.at(-1).body, { on: true });
});

test('the port is FACTORY_PORT, else factory.json’s, else 4400', () => {
  const dir = root();
  assert.equal(portOf(dir, {}), 4400);
  fs.writeFileSync(path.join(dir, 'factory.json'), JSON.stringify({ port: 4402 }));
  assert.equal(portOf(dir, {}), 4402);
  assert.equal(portOf(dir, { FACTORY_PORT: '4999' }), 4999);
});

const plan = {
  source: 'c'.repeat(40),
  next: 'ccccccc',
  pending: [{ pr: 41, code: 'PAY-04', title: 'Payout total' }],
  migrations: ['api/migrations/002.sql'],
};
const deployRoutes = (log) => ({
  'GET /api/deploy': [
    200,
    {
      targets: [{ id: 'api', name: 'API', envs: [{ name: 'production', sha: 'a'.repeat(40), pending: plan.pending }] }],
    },
  ],
  'GET /api/deploy/plan': [200, plan],
  'POST /api/deploy': [200, { ok: true, id: 'd1' }],
  'GET /api/deploy/log': () => [200, log.shift()],
});

test('deploy lists each target and what it would ship', async () => {
  const f = factory(deployRoutes([]));
  const r = await clientCli('deploy', [], root(), deps(f));
  assert.deepEqual(r.out, [
    'API (api)',
    '  production: runs aaaaaaa; 1 change to ship → factory deploy api production',
  ]);
});

test('deploy shows what ships, asks, and sends the commit it showed; no means nothing ships', async () => {
  const f = factory(deployRoutes([]));
  const printed = [];
  const no = await clientCli(
    'deploy',
    ['api', 'production'],
    root(),
    deps(f, { ask: async () => false, print: (l) => printed.push(l) }),
  );
  assert.deepEqual(no.out, ['Nothing deployed.']);
  assert.deepEqual(printed, [
    'Deploy api to production at ccccccc:',
    '  PR #41 PAY-04 Payout total',
    'Database changes:',
    '  api/migrations/002.sql',
  ]);
  assert.equal(f.calls.filter((c) => c.route === 'POST /api/deploy').length, 0);
  // With no terminal to ask on, it never deploys without --yes.
  const headless = await clientCli('deploy', ['api', 'production'], root(), deps(f));
  assert.equal(headless.code, 1);
  assert.match(headless.err[0], /Add --yes/);
  assert.equal(f.calls.filter((c) => c.route === 'POST /api/deploy').length, 0);
});

test('a confirmed deploy follows its steps to the end', async () => {
  const steps = (a, b) => [
    { name: 'Build', status: a },
    { name: 'Health check', status: b },
  ];
  const f = factory(
    deployRoutes([
      { status: 'running', steps: steps('now', 'todo') },
      { status: 'running', steps: steps('ok', 'now') },
      { status: 'ok', steps: steps('ok', 'ok') },
    ]),
  );
  const printed = [];
  const r = await clientCli(
    'deploy',
    ['api', 'production'],
    root(),
    deps(f, { ask: async () => true, print: (l) => printed.push(l) }),
  );
  assert.deepEqual(f.calls.find((c) => c.route === 'POST /api/deploy').body, {
    target: 'api',
    env: 'production',
    sha: plan.source,
    confirm: true,
  });
  assert.deepEqual(printed.slice(4), [
    'Deploying (d1)…',
    '  … Build',
    '  ✓ Build',
    '  … Health check',
    '  ✓ Health check',
  ]);
  assert.deepEqual([r.code, r.out], [0, ['Deployed api to production.']]);
  const failed = factory(deployRoutes([{ status: 'failed', reason: 'health check failed', steps: steps('ok', 'no') }]));
  const bad = await clientCli('deploy', ['api', 'production', '--yes'], root(), deps(failed));
  assert.deepEqual([bad.code, bad.out], [1, ['The deploy failed: health check failed.']]);
});

test('the CLI runs these commands and names the running factory it needs', () => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '../dist/server.js'), 'status'], {
    cwd: root(),
    encoding: 'utf8',
    env: { ...process.env, FACTORY_PORT: '4498' },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No factory answers at http:\/\/127\.0\.0\.1:4498/);
  const help = spawnSync(process.execPath, [path.join(import.meta.dirname, '../dist/server.js'), 'run', '--help'], {
    encoding: 'utf8',
  });
  assert.match(help.stdout, /factory answer <n> <text\.\.\.>/);
});
