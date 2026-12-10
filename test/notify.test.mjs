// Phone pushes (OPS-01, src/notify.ts): a stop or a hand-off sends one ntfy message naming the card and what it
// needs, with a link; the topic URL may come from the environment, and each push goes out once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { factory } from './fakes/factory.mjs';

const { handoffPush, request, stopPush, target } = await import('../dist/notify.js');

const card = { number: 7, code: 'PAY-02', title: 'Refunds', url: 'https://github.com/me/app/issues/7' };

test('a stop push names the card, the question in short and how to answer', () => {
  const p = stopPush(card, {
    title: 'plan questions',
    kind: 'questions',
    at: '2026-12-10T10:00:00Z',
    questions: [{ text: 'Refund to the card or as credit?\nMore detail.' }, { text: 'Partial refunds?' }],
  });
  assert.equal(p.key, 'stop:7:2026-12-10T10:00:00Z');
  assert.equal(p.title, 'PAY-02 #7 Refunds: plan questions');
  assert.equal(p.body, 'Refund to the card or as credit? (+1 more) Answer on the board or in a comment on the issue.');
  assert.equal(p.click, card.url);
  assert.equal(p.priority, 'high');
  const approve = stopPush(card, { title: 'approve the plan', kind: 'approve', at: 'x', questions: [] });
  assert.match(approve.body, /^Approve the plan, or say what to change\./);
  const h = handoffPush(card, 12, 'https://github.com/me/app/pull/12', 1);
  assert.equal(h.key, 'handoff:12:1');
  assert.equal(h.title, 'PAY-02 #7 Refunds: ready to merge');
  assert.equal(h.click, 'https://github.com/me/app/pull/12');
});

test('the environment’s topic wins, a token goes in a header, and non-ASCII titles are encoded', () => {
  assert.equal(target(undefined, {}), null);
  assert.equal(target({ ntfy: 'not a url' }, {}), null);
  assert.deepEqual(target({ ntfy: 'https://ntfy.sh/a' }, {}), { url: 'https://ntfy.sh/a' });
  assert.deepEqual(
    target({ ntfy: 'https://ntfy.sh/a' }, { FACTORY_NTFY_URL: 'https://ntfy.sh/b', FACTORY_NTFY_TOKEN: 't' }),
    {
      url: 'https://ntfy.sh/b',
      token: 't',
    },
  );
  const p = stopPush(
    { ...card, title: 'Remboursements é' },
    { title: 'blocked', kind: 'questions', at: 'x', questions: [] },
  );
  const r = request(p, 'https://board.example', 'tok');
  assert.match(r.headers.Title, /^=\?UTF-8\?B\?/);
  assert.equal(Buffer.from(r.headers.Title.slice(10, -2), 'base64').toString('utf8'), p.title);
  assert.equal(r.headers.Actions, 'view, Open the board, https://board.example');
  assert.equal(r.headers.Authorization, 'Bearer tok');
  assert.equal(r.body, p.body);
});

test('a stop on a card sends one push to the ntfy topic', async (t) => {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ url: req.url, title: req.headers.title, click: req.headers.click, body });
      res.end('{}');
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const ntfy = `http://127.0.0.1:${server.address().port}/factory-topic`;
  const f = await factory(
    { planner: [{ status: 'ready', summary: 'Refund to the card.', impact: 'high', impactReason: 'Money moves.' }] },
    { issues: [{ number: 1, title: 'PAY-02: Refunds', labels: [] }], config: { notify: { ntfy } } },
  );
  t.after(f.close);
  await f.run(1);
  await f.stopped('approve the plan', 1);
  await f.eventually(() => got.length === 1);
  assert.equal(got[0].url, '/factory-topic');
  assert.equal(got[0].title, 'PAY-02 #1 Refunds: approve the plan');
  assert.equal(got[0].click, 'https://github.com/me/app/issues/1');
  assert.match(got[0].body, /^Approve the plan/);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.length, 1);
});
