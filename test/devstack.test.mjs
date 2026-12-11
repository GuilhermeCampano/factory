// The dev stack (DLV-03, src/devstack.ts): the factory starts each service on a free port of its own, waits for every
// readiness URL, tells the Verifier where they are, and stops the stack afterwards, even when it fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { describeStack, fill, freePort, isStack, plan, startStack } from '../dist/devstack.js';
import { factory } from './fakes/factory.mjs';

// A tiny HTTP service: answers with $ANSWER (or "ok") on $PORT.
const serve = (answer = '') =>
  `${JSON.stringify(process.execPath)} -e "require('http').createServer((q,r)=>r.end(process.env.ANSWER||'ok')).listen(process.env.PORT)"${answer}`;
const listening = (port) =>
  new Promise((ok) => {
    const s = net.connect(port, '127.0.0.1');
    s.on('connect', () => (s.destroy(), ok(true)));
    s.on('error', () => ok(false));
  });

test('ports fill in: a service’s own, and another’s by name', () => {
  const ports = { api: 4101, web: 4102 };
  assert.equal(fill('--port {port}', 'web', ports), '--port 4102');
  assert.equal(fill('http://127.0.0.1:{port:api}/v1', 'web', ports), 'http://127.0.0.1:4101/v1');
  assert.equal(fill('{port:nope}', 'web', ports), '{port:nope}');
  const p = plan(
    {
      services: [
        { name: 'web', run: 'vite --port {port}', env: { API: 'http://x:{port:api}' }, ready: 'http://x:{port}/' },
      ],
    },
    ports,
  );
  assert.deepEqual(p, [
    { name: 'web', port: 4102, run: 'vite --port 4102', env: { API: 'http://x:4101' }, ready: 'http://x:4102/' },
  ]);
  assert.ok(isStack({ services: [] }));
  assert.ok(!isStack('npm run dev'));
});

test('a stack starts on free ports, waits for every URL, and stops whole', async () => {
  const stack = {
    services: [
      { name: 'api', run: serve(), env: { ANSWER: 'api' }, ready: 'http://127.0.0.1:{port}/health' },
      { name: 'web', run: serve(), env: { ANSWER: 'web:{port:api}' }, ready: 'http://127.0.0.1:{port}/' },
    ],
    timeoutSec: 20,
  };
  const r = await startStack(stack, os.tmpdir(), process.env);
  try {
    const [api, web] = r.services;
    assert.notEqual(api.port, web.port);
    assert.equal(await (await fetch(`http://127.0.0.1:${web.port}/`)).text(), `web:${api.port}`);
    assert.match(
      describeStack(r),
      /do not start or stop it yourself:\n- api: port \d+, ready at http:\/\/127\.0\.0\.1:\d+\/health\n- web/,
    );
  } finally {
    await r.stop();
  }
  for (const s of r.services) assert.equal(await listening(s.port), false, `${s.name} stopped`);
});

test('a service that dies or never answers fails the start, with its last lines', async () => {
  await assert.rejects(
    startStack(
      {
        services: [
          { name: 'api', run: 'echo booting; echo "no config" >&2; exit 3', ready: 'http://127.0.0.1:{port}/' },
        ],
      },
      os.tmpdir(),
      process.env,
    ),
    /api exited \(code 3\) before http:\/\/127\.0\.0\.1:\d+\/ answered\n\nLast lines:\napi: booting\napi: no config/,
  );
  const port = await freePort();
  await assert.rejects(
    startStack(
      { services: [{ name: 'web', run: 'sleep 30', ready: `http://127.0.0.1:${port}/` }], timeoutSec: 1 },
      os.tmpdir(),
      process.env,
      { pollMs: 100 },
    ),
    /web did not answer at http:\/\/127\.0\.0\.1:\d+\/ within 1 s/,
  );
});

const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'page', result: 'pass' }],
};
const script = (verifier) => ({
  planner: [{ status: 'ready', summary: 'A page.', impact: 'low' }],
  builder: [{ status: 'built', summary: 'Built it.', pr: 7 }],
  reviewer: [{ status: 'clean', summary: 'No blockers.' }],
  verifier,
});

test('the Verifier gets the running stack, and it is stopped after the verdict', async (t) => {
  const f = await factory(script([pass]), {
    config: {
      devServer: { services: [{ name: 'web', run: serve(), ready: 'http://127.0.0.1:{port}/' }], timeoutSec: 20 },
    },
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const verifier = f.sessions().find((s) => s.agent === 'verifier');
  const port = Number(/- web: port (\d+), ready at/.exec(verifier.prompt)?.[1]);
  assert.ok(port > 0, verifier.prompt);
  assert.match(verifier.prompt, /The factory started the dev stack for you/);
  assert.equal(await listening(port), false, 'stopped after the verdict');
});

test('a stack that does not start stops the card; "retry" tries the stack again, not the Builder', async (t) => {
  const f = await factory(script([]), {
    config: { devServer: { services: [{ name: 'web', run: 'exit 1', ready: 'http://127.0.0.1:{port}/' }] } },
  });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('dev stack did not start');
  assert.match(c.waiting.questions[0].text, /web exited \(code 1\)/);
  const builds = f.sessions().filter((s) => s.agent === 'builder').length;
  await f.answer('retry');
  await f.until((x) => x.waiting?.title === 'dev stack did not start' && x.waiting.at !== c.waiting.at);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, builds, 'no fix round for the Builder');
  assert.equal(f.sessions().filter((s) => s.agent === 'verifier').length, 0);
});

test('every setup the stack needs runs before it starts, scoped ones too, even for a change outside their paths', async (t) => {
  // Saolora: a web-only story never ran the API's scoped `uv sync`, yet the stack starts the API, which failed to spawn.
  const api = `[ -f .setup-api ] && ${serve()}`;
  const f = await factory(script([pass]), {
    config: {
      setup: ['touch .setup-always', { run: 'touch .setup-api', paths: ['api/**'] }],
      devServer: { services: [{ name: 'api', run: api, ready: 'http://127.0.0.1:{port}/' }], timeoutSec: 20 },
    },
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const wt = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1].worktree;
  assert.ok(fs.existsSync(path.join(wt, '.setup-api')));
  const verifier = f.sessions().find((s) => s.agent === 'verifier');
  assert.match(verifier.prompt, /- api: port \d+, ready at/);
});

test('a setup the stack needs that fails stops the card on the stack, with the error', async (t) => {
  const f = await factory(script([]), {
    config: {
      setup: [{ run: 'echo "uv: not found" >&2; exit 127', paths: ['api/**'] }],
      devServer: { services: [{ name: 'web', run: serve(), ready: 'http://127.0.0.1:{port}/' }], timeoutSec: 20 },
    },
  });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('dev stack did not start');
  assert.match(c.waiting.questions[0].text, /uv: not found/);
});
