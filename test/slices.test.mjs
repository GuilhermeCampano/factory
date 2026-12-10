// Slices become issues (PLAN-06, src/slices.ts): a split the owner approves makes one sub-issue per slice, with the
// epic's next codes and `Depends on` lines, and parks the parent card; "plan it as one story" sends it back whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const { needsFirst, sliceCodes, sliceIssue } = await import('../dist/slicing.js');

test('slices take the epic’s next codes, and need only earlier slices', () => {
  assert.deepEqual(sliceCodes('PAY-02', ['PAY-01', 'PAY-03', 'BOOK-09', ''], 3), ['PAY-04', 'PAY-05', 'PAY-06']);
  assert.deepEqual(sliceCodes('', ['PAY-01'], 2), ['', '']);
  assert.deepEqual(sliceCodes('PLAY-7', [], 1), ['PLAY-08']);
  assert.deepEqual(needsFirst({ after: [0, 2, 1, 1, -1] }, 2), [0, 1]);
  const { title, body } = sliceIssue(
    {
      title: 'Payout table',
      value: 'Payouts are stored.',
      criteria: ['Given a payout, when it runs, then a row is kept'],
    },
    'PAY-04',
    2,
    [9, 10],
  );
  assert.equal(title, 'PAY-04: Payout table');
  assert.match(body, /^Payouts are stored\.\n\n## Acceptance criteria\n- Given a payout/);
  assert.match(body, /Part of #2 \(split by the factory\)\.\nDepends on: #9, #10$/);
});

const slices = [
  { title: 'Payout table', value: 'Payouts are stored.', criteria: ['Given a payout, then a row is kept'] },
  {
    title: 'Payout API',
    value: 'Sellers read their payouts.',
    criteria: ['Given a seller, then they see theirs'],
    after: [0],
  },
  {
    title: 'Payouts page',
    value: 'Sellers see their payouts.',
    criteria: ['Given payouts, then a list shows'],
    after: [1, 0],
  },
];
const issues = [
  {
    number: 1,
    title: 'PAY: Payments',
    labels: ['epic'],
    subIssues: [
      { number: 2, title: 'PAY-01: Payouts', state: 'OPEN' },
      { number: 3, title: 'PAY-02: Refunds', state: 'OPEN' },
    ],
  },
  { number: 2, title: 'PAY-01: Payouts', labels: ['type:feature'], body: 'Sellers get paid.\n\nDepends on: #3' },
  { number: 3, title: 'PAY-02: Refunds', labels: [] },
];
const split = { status: 'split', summary: 'Too big for one PR: data, API and UI.', impact: 'medium', slices };

test('an approved split makes one sub-issue per slice and parks the parent card', async (t) => {
  const f = await factory({ planner: [split] }, { issues });
  t.after(f.close);
  await f.run(2);
  const c = await f.stopped('approve the split', 2);
  assert.match(c.waiting.questions[0].text, /1\. PAY-03 Payout table: Payouts are stored\./);
  assert.match(
    c.waiting.questions[0].text,
    /3\. PAY-05 Payouts page: Sellers see their payouts\. \(needs PAY-04, PAY-03 first\)/,
  );
  await f.answer('a', 2);
  await f.until((x) => x.stage === 'split', 2);
  const gh = f.ghState();
  const made = gh.issues.filter((i) => i.number > 3);
  assert.deepEqual(
    made.map((i) => i.title),
    ['PAY-03: Payout table', 'PAY-04: Payout API', 'PAY-05: Payouts page'],
  );
  // The first slice still needs what the whole story needed; the others need the slices before them.
  assert.match(made[0].body, /Depends on: #3$/);
  assert.match(made[1].body, /Depends on: #4$/);
  assert.match(made[2].body, /Depends on: #5, #4$/);
  // SYNC-05: each slice is the same kind of work as its story.
  assert.ok(made.every((i) => i.labels.includes('type:feature')));
  const parent = gh.issues.find((i) => i.number === 2);
  assert.deepEqual(
    parent.subIssues.map((x) => x.number),
    [4, 5, 6],
  );
  assert.ok(parent.labels.includes('factory:split'));
  assert.match(f.comments(2).at(-1), /Factory · split into 3 stories[\s\S]*- #4 PAY-03 Payout table/);
  // On the board: the parent is parked in Done, the slices wait in the Inbox, and the epic lists them in its place.
  await f.eventually(async () => {
    const b = await f.api('GET', '/api/board');
    const col = (n) => b.cards.find((x) => x.number === n)?.column;
    const epic = b.epics.find((e) => e.number === 1);
    return (
      col(2) === 'Done' &&
      [4, 5, 6].every((n) => col(n) === 'Inbox') &&
      epic.stories.map((x) => x.number).join() === '4,5,6,3'
    );
  });
});

test('"plan it as one story" sends it back to the Planner whole', async (t) => {
  const f = await factory({ planner: [split, { status: 'ready', summary: 'One story.', impact: 'low' }] }, { issues });
  t.after(f.close);
  await f.run(2);
  await f.stopped('approve the split', 2);
  await f.answer('b', 2);
  await f.until((x) => x.stage !== 'plan' && !x.working, 2);
  const [, replan] = f.sessions();
  assert.match(replan.prompt, /Job: replan[\s\S]*planned as one story, not split/);
  assert.equal(f.ghState().issues.filter((i) => i.number > 3).length, 0, 'no issue is made');
});
