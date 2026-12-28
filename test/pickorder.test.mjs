// The Inbox order with `bugsAhead` (src/rating.ts pickGroup, used by src/loop.ts inboxCards): urgent bugs first, then
// stories, then the other bugs; unset, P0 to P3 whatever the type.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { pickGroup } = await import('../dist/rating.js');

const order = (cards, bugsAhead) =>
  [...cards]
    .sort(
      (a, b) =>
        pickGroup(a.labels, a.priority, bugsAhead) - pickGroup(b.labels, b.priority, bugsAhead) ||
        (a.priority || 'P9').localeCompare(b.priority || 'P9') ||
        a.number - b.number,
    )
    .map((c) => c.number);

const cards = [
  { number: 1, labels: ['type:bug', 'P2'], priority: 'P2' },
  { number: 2, labels: ['bug', 'P1'], priority: 'P1' },
  { number: 3, labels: ['type:feature', 'P2'], priority: 'P2' },
  { number: 4, labels: ['type:bug', 'P0'], priority: 'P0' },
  { number: 5, labels: ['type:chore', 'P3'], priority: 'P3' },
  { number: 6, labels: ['type:bug'], priority: '' },
  { number: 7, labels: ['type:feature', 'P1'], priority: 'P1' },
];

test('unset: P0 to P3, then the issue number, whatever the type (as before)', () => {
  assert.deepEqual(order(cards, ''), [4, 2, 7, 1, 3, 5, 6]);
});

test('P1: bugs at P1 or higher first, then the stories and chores, then the other bugs', () => {
  assert.deepEqual(order(cards, 'P1'), [4, 2, 7, 3, 5, 1, 6]);
});

test('P0: only a P0 bug jumps the stories; a bug with no priority comes last', () => {
  assert.deepEqual(order(cards, 'P0'), [4, 7, 3, 5, 2, 1, 6]);
  assert.equal(pickGroup(['type:bug'], '', 'P0'), 2);
  assert.equal(pickGroup(['type:docs', 'P0'], 'P0', 'P0'), 1);
});
