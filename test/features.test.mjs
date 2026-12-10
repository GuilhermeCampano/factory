// Features (PLAN-04): stories that only make sense together are grouped by an issue labelled `feature`, whose
// `Stories:` line lists them. The board shows how far each feature has got, and the feature is never a card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const issues = [
  {
    number: 1,
    title: 'PAY: Payments',
    labels: ['epic'],
    body: 'Brief: docs/epics/pay.md',
    subIssues: [
      { number: 2, title: 'PAY-01: Card charge', state: 'OPEN' },
      { number: 3, title: 'PAY-02: Payout schedule', state: 'CLOSED' },
      { number: 4, title: 'PAY-03: Payout emails', state: 'OPEN' },
    ],
  },
  { number: 2, title: 'PAY-01: Card charge', labels: [] },
  { number: 4, title: 'PAY-03: Payout emails', labels: [], body: 'Depends on: #3' },
  {
    number: 5,
    title: 'Payouts',
    labels: ['feature'],
    body: 'Part of epic #1.\n\nJourney: A seller sets a schedule and reads the payout email.\nStories: #3, #4',
  },
];

test('the board shows each feature with its journey and how many of its stories are merged', async (t) => {
  const f = await factory({}, { issues });
  t.after(f.close);
  let pay;
  await f.eventually(async () => {
    pay = (await f.api('GET', '/api/board')).epics?.find((d) => d.number === 1);
    return pay?.features?.length === 1;
  });
  assert.deepEqual(pay.features, [
    {
      number: 5,
      title: 'Payouts',
      url: 'https://github.com/me/app/issues/5',
      journey: 'A seller sets a schedule and reads the payout email.',
      stories: [3, 4],
      merged: 1,
    },
  ]);
  // A story's card names its feature; one outside any feature names none.
  assert.deepEqual((await f.card(4)).feature, { number: 5, title: 'Payouts' });
  assert.equal((await f.card(2)).feature, null);
});

test('a feature is never a card: the Inbox holds its stories, not the feature', async (t) => {
  const f = await factory({}, { issues });
  t.after(f.close);
  let inbox = [];
  await f.eventually(async () => {
    const board = await f.api('GET', '/api/board');
    inbox = board.cards.filter((c) => c.column === 'Inbox').map((c) => c.number);
    return inbox.length > 0;
  });
  assert.ok(!inbox.includes(5), `the feature reached the Inbox: ${inbox}`);
  assert.ok(!inbox.includes(1), 'the epic reached the Inbox');
  assert.ok(inbox.includes(2));
});
