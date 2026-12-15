// How much runs at once (DLV-07, src/concurrency.ts): `maxInFlight` caps the cards between plan and merge before Auto
// takes another, and `crew.<agent>.limit` lets an agent work on more than one card at a time (default 1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentFree, inFlight, limitOf, roomForCard, waitLine } from '../dist/concurrency.js';
import { factory } from './fakes/factory.mjs';

const plan = { status: 'ready', summary: 'Plan.', impact: 'low' };
const clean = { status: 'clean', summary: 'No blockers.' };
const pass = {
  status: 'pass',
  summary: 'Passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'works', result: 'pass' }],
};
const ranked = ['P1', 'size:S', 'type:feature']; // already triaged, so Auto takes them in order
const two = [
  { number: 1, title: 'Sort the list', labels: ranked },
  { number: 2, title: 'Filter the list', labels: ranked },
];

test('in flight is plan to merge; done and split cards free their slot', () => {
  const cards = ['plan', 'build', 'merge', 'done', 'split'].map((stage) => ({ stage }));
  assert.equal(inFlight(cards), 3);
  assert.equal(roomForCard(cards, null), true, 'no cap');
  assert.equal(roomForCard(cards, 4), true);
  assert.equal(roomForCard(cards, 3), false);
  assert.equal(waitLine(cards, 3), 'Auto is paused: 3 cards in flight, limit 3.');
  assert.equal(waitLine([{ stage: 'merge' }], 1), 'Auto is paused: 1 card in flight, limit 1.');
  assert.equal(waitLine(cards, 4), null);
  // A card whose issue was closed outside it (saolora AIS-20, AIS-25) frees its slot: no agent works on it again.
  assert.equal(inFlight([...cards, { stage: 'plan', closedAt: 1 }]), 3);
  assert.equal(roomForCard([{ stage: 'plan', closedAt: 1 }, { stage: 'build' }], 2), true);
  assert.equal(limitOf('builder', {}), 1);
  assert.equal(limitOf('builder', { builder: { limit: 2 } }), 2);
  assert.equal(agentFree(1, 1), false);
  assert.equal(agentFree(1, 2), true);
});

test('with maxInFlight 1, Auto takes the next card only once the first merges', async (t) => {
  const f = await factory(
    {
      planner: [plan, plan],
      builder: [
        { status: 'built', summary: 'Built.', pr: 7 },
        { status: 'built', summary: 'Built.', pr: 8 },
      ],
      reviewer: [clean, clean],
      verifier: [pass, pass],
    },
    { issues: two, config: { maxInFlight: 1 } },
  );
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.until('merge', 1);
  // Card 1 waits for the owner's merge and still holds the one slot: card 2 stays in the Inbox.
  await f.api('POST', '/api/auto', { on: false });
  await f.api('POST', '/api/auto', { on: true });
  const board = await f.api('GET', '/api/board');
  assert.equal(board.cards.find((c) => c.number === 2).column, 'Inbox');
  assert.equal(board.flightWait, 'Auto is paused: 1 card in flight, limit 1.');
  assert.equal(f.sessions().filter((s) => s.agent === 'planner').length, 1);
  // Merged: the slot is free, and Auto takes card 2.
  f.setGh((s) => (s.prs['7'].state = 'MERGED'));
  await f.until('done', 1);
  await f.until('merge', 2);
  await f.api('POST', '/api/auto', { on: false });
});

const building = (c) => c.agent === 'builder' && c.working;
const hangingBuilds = { planner: [plan, plan], builder: [{ hang: true }, { hang: true }] };

test('one card per agent by default: the second card waits its turn for the builder', async (t) => {
  const f = await factory(hangingBuilds, { issues: two });
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () => building(await f.card(1)) && (await f.card(2)).queued, 30000);
  const crew = (await f.api('GET', '/api/board')).crew.find((a) => a.name === 'builder');
  assert.deepEqual(crew.cards, [1]);
  await f.api('POST', '/api/auto', { on: false });
});

test('a builder limit of 2 builds both cards at once', async (t) => {
  const f = await factory(hangingBuilds, { issues: two, config: { crew: { builder: { limit: 2 } } } });
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () => building(await f.card(1)) && building(await f.card(2)), 30000);
  const crew = (await f.api('GET', '/api/board')).crew.find((a) => a.name === 'builder');
  assert.deepEqual([...crew.cards].sort(), [1, 2]);
  assert.equal(crew.limit, 2);
  await f.api('POST', '/api/auto', { on: false });
});

test('Settings saves cards in flight and an agent’s cards at once', async (t) => {
  const f = await factory({});
  t.after(f.close);
  const r = await f.api('POST', '/api/settings', { maxInFlight: '2', crew: { builder: { limit: '3' } } });
  assert.deepEqual(r.changed, ['maxInFlight', 'crew.builder.limit']);
  assert.equal(r.maxInFlight, 2);
  assert.equal(r.crew.find((a) => a.name === 'builder').limit, 3);
  const bad = await f.api('POST', '/api/settings', { maxInFlight: '0' });
  assert.equal(bad.errors.maxInFlight, 'A whole number of cards, 1 or more, or empty for no cap.');
});
