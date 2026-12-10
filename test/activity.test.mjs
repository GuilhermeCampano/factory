// Activity (BOARD-05): one log of what the crew and the owner did, newest first, filterable, kept across a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const plan = (extra = {}) => ({ status: 'ready', summary: 'Sort by title.', impact: 'low', ...extra });
const built = { status: 'built', summary: 'Built it.', pr: 7 };
const clean = { status: 'clean', summary: 'No blockers.' };
const blockers = {
  status: 'blockers',
  summary: 'One blocker.',
  findings: [{ bucket: 'blocker', text: 'the sort ignores case' }],
};
const fixed = { status: 'fixed', summary: 'Fixed it.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
const texts = (list) => list.map((e) => `${e.who}: ${e.text}`);

test('the crew and the owner each leave a line, newest first, kept across a restart', async (t) => {
  const f = await factory(
    {
      planner: [plan({ impact: 'high', impactReason: 'money' })],
      builder: [built, fixed],
      reviewer: [blockers, clean],
      verifier: [pass],
    },
    { issues: [{ number: 1, title: 'SORT-01: Sort the list', labels: [] }] },
  );
  t.after(f.close);
  await f.run();
  await f.until((c) => !!c.waiting);
  await f.api('POST', '/api/answer?n=1', { text: 'approve' });
  await f.until('merge');
  f.setGh((s) => (s.prs['7'].state = 'MERGED'));
  await f.api('POST', '/api/auto', { on: true });
  await f.until('done');
  await f.api('POST', '/api/auto', { on: false });
  const want = [
    'you: Turned Auto off.',
    'you: Merged PR #7.',
    'you: Turned Auto on.',
    'factory: Marked PR #7 ready for you to merge.',
    'verifier: Proved every case.',
    'reviewer: Found no blockers.',
    'builder: Fixed what was sent back (round 1).',
    'reviewer: Sent it back with 1 blocker to fix.',
    'builder: Built it and opened PR #7.',
    'you: You approved the plan.',
    'planner: Asked you to approve the plan.',
    'you: Started it from the Inbox.',
  ];
  const all = await f.api('GET', '/api/activity');
  assert.deepEqual(texts(all), want);
  assert.ok(
    all.every((e, i) => i === 0 || all[i - 1].at >= e.at),
    'newest first',
  );
  const merged = all.find((e) => e.text === 'Merged PR #7.');
  assert.deepEqual([merged.card, merged.code, merged.title, merged.kind], [1, 'SORT-01', 'Sort the list', 'decision']);
  // The filters: the owner's decisions, one agent, one card.
  assert.deepEqual(
    texts(await f.api('GET', '/api/activity?kind=decision')),
    want.filter((l) => l.startsWith('you:')),
  );
  assert.deepEqual(texts(await f.api('GET', '/api/activity?who=reviewer')), [
    'reviewer: Found no blockers.',
    'reviewer: Sent it back with 1 blocker to fix.',
  ]);
  assert.equal((await f.api('GET', '/api/activity?card=1')).length, want.length - 2, 'Auto on and off name no card');
  assert.deepEqual(await f.api('GET', '/api/activity?card=99'), []);
  // A restart keeps it.
  await f.restart();
  assert.deepEqual(texts(await f.api('GET', '/api/activity')), want);
});

test('an error is an error line, and a setting names itself in words', async (t) => {
  const f = await factory({ planner: [] });
  t.after(f.close);
  await f.run();
  await f.until((c) => !!c.error);
  const [err] = await f.api('GET', '/api/activity?kind=error');
  assert.equal(err.card, 1);
  assert.match(err.text, /^Stopped on an error: /);
  await f.api('POST', '/api/settings', { maxFixRounds: 3, crew: { builder: { model: 'sonnet' } } });
  const [set] = await f.api('GET', '/api/activity?who=you');
  assert.equal(set.text, "Changed settings: fix rounds, the Builder's model.");
});
