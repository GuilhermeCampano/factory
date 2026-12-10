// Proof on the card (BOARD-08): a card the crew started shows its latest log line and its newest screenshot, with how
// many it has; its side menu lists every screenshot, newest first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { factory } from './fakes/factory.mjs';

const plan = { status: 'ready', summary: 'Split a payout.', impact: 'high', impactReason: 'money moves' };
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);
const boardCard = async (f, n) => (await f.api('GET', '/api/board')).cards.find((c) => c.number === n);

test('a started card shows its agent’s last line and its newest screenshot; the Inbox shows neither', async (t) => {
  const f = await factory(
    { planner: [plan] },
    {
      issues: [
        { number: 1, title: 'Split payouts', labels: [] },
        { number: 2, title: 'Refunds', labels: [] },
      ],
    },
  );
  t.after(() => f.close());
  await f.run();
  await f.stopped('approve the plan');
  let c = await boardCard(f, 1);
  assert.equal(c.line.agent, 'planner');
  assert.ok(c.line.text.length > 0);
  assert.ok(!c.line.text.includes('\n'));
  assert.equal(c.proof, null);
  const inbox = await boardCard(f, 2);
  assert.equal(inbox.line, null);
  assert.equal(inbox.proof, null);

  // Two screenshots and a file that is not one: the newest by time leads, and only images count.
  const dir = path.join(f.proj, '.factory/evidence/1');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, ago] of [
    ['older.png', 120],
    ['newest.png', 10],
    ['notes.txt', 0],
  ]) {
    fs.writeFileSync(path.join(dir, name), PNG);
    const at = new Date(Date.now() - ago * 1000);
    fs.utimesSync(path.join(dir, name), at, at);
  }
  c = await boardCard(f, 1);
  assert.deepEqual(c.proof, { count: 2, latest: 'newest.png' });
  const card = await f.card(1);
  assert.deepEqual(
    card.shots.map((x) => x.f),
    ['newest.png', 'older.png'],
  );
  const img = await fetch(`${f.url}/api/shot?n=1&f=newest.png`);
  assert.equal(img.headers.get('content-type'), 'image/png');

  // The line is read back from the log after a restart.
  const before = c.line;
  await f.restart();
  assert.deepEqual((await boardCard(f, 1)).line, before);
});
