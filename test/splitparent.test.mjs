// A split parent (label `factory:split`) stands for its slices: with no saved card for it, it is still not an Inbox card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const issues = [
  { number: 1, title: 'PLAY-10: The finish screen', labels: ['factory', 'factory:split'] },
  { number: 2, title: 'PLAY-18: The finish, practice runs', labels: ['factory'] },
];

test('a split parent with no saved card is not an Inbox card; its slice is', async (t) => {
  const f = await factory({}, { issues });
  t.after(f.close);
  await f.eventually(async () => (await f.api('GET', '/api/board')).cards.length > 0);
  const inbox = (await f.api('GET', '/api/board')).cards.filter((c) => c.column === 'Inbox').map((c) => c.number);
  assert.deepEqual(inbox, [2]);
});
