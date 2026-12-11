// A merged PR shows as Done within seconds (src/main.ts): while a card waits in Merge, the factory reads GitHub every
// FACTORY_MERGE_POLL_MS (15 s by default) instead of waiting for the minute's read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awaitingMerge } from '../dist/cifix.js';
import { factory } from './fakes/factory.mjs';

test('only a card in Merge with a PR, and nothing holding it, is waited on', () => {
  assert.equal(awaitingMerge([]), false);
  assert.equal(awaitingMerge([{ stage: 'merge', pr: 7 }]), true);
  assert.equal(awaitingMerge([{ stage: 'merge', pr: null }]), false);
  assert.equal(awaitingMerge([{ stage: 'merge', pr: 7, waiting: { title: 'x' } }]), false);
  assert.equal(awaitingMerge([{ stage: 'merge', pr: 7, paused: true }]), false);
  assert.equal(
    awaitingMerge([
      { stage: 'review', pr: 7 },
      { stage: 'done', pr: 8 },
    ]),
    false,
  );
});

test('a PR merged on GitHub moves its card to Done at the next merge read, with Auto off', async (t) => {
  const pass = {
    status: 'pass',
    summary: 'Every case passed.',
    evidence: 'H1 passed.',
    cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
  };
  const f = await factory(
    {
      planner: [{ status: 'ready', summary: 'Sort.', impact: 'low' }],
      builder: [{ status: 'built', summary: 'Built.', pr: 7 }],
      reviewer: [{ status: 'clean', summary: 'Clean.' }],
      verifier: [pass],
    },
    { env: { FACTORY_MERGE_POLL_MS: '200' } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const at = Date.now();
  f.setGh((s) => (s.prs['7'].state = 'MERGED'));
  await f.until('done');
  assert.ok(Date.now() - at < 10_000, 'well before the minute’s read');
});
