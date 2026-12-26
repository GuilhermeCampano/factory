// The cost of a settings change (src/costs.ts): each agent's spend per story by model and effort, from the cards'
// timelines, and the save bar's estimate for a new model or effort.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { spendBySetting, estimate, sayEstimate, weight, PRICES } = await import('../dist/costs.js');

const current = { builder: { model: 'sonnet', effort: 'medium' }, reviewer: { model: 'opus', effort: 'high' } };
const timelines = [
  // An older story, logged before the model and effort were recorded: read as the current setting.
  [
    { agent: 'builder', cost: 1 },
    { agent: 'reviewer', cost: 0.5 },
  ],
  // Two builder sessions on one story (a fix round) count as one story.
  [
    { agent: 'builder', cost: 0.6, model: 'sonnet', effort: 'medium' },
    { agent: 'builder', cost: 0.4, model: 'sonnet', effort: 'medium' },
  ],
  // A story the builder ran on Opus at high effort.
  [{ agent: 'builder', cost: 3, model: 'opus', effort: 'high' }],
  // Sessions with no cost and agents the crew doesn't know are left out.
  [
    { agent: 'builder', cost: 0 },
    { agent: 'stranger', cost: 9 },
  ],
];

test('spend per story is averaged per agent and setting, one count per story', () => {
  const s = spendBySetting(timelines, current);
  assert.deepEqual(s.builder['sonnet/medium'], { usd: 1, stories: 2 });
  assert.deepEqual(s.builder['opus/high'], { usd: 3, stories: 1 });
  assert.deepEqual(s.reviewer['opus/high'], { usd: 0.5, stories: 1 });
  assert.equal(s.stranger, undefined);
});

test('a new model is priced from past stories on it, else from the models’ prices', () => {
  const s = spendBySetting(timelines, current);
  const [seen] = estimate(s, current, { builder: { model: 'opus', effort: 'high' } });
  assert.deepEqual([seen.now, seen.next, seen.basis, seen.stories], [1, 3, 'runs', 1]);
  assert.equal(sayEstimate([seen]), 'About $2.00 more per story, from 1 past story');

  const [scaled] = estimate(s, current, { builder: { model: 'opus', effort: 'medium' } });
  assert.equal(scaled.basis, 'price');
  assert.equal(scaled.next, (1 * weight('opus')) / weight('sonnet'));
  assert.equal(sayEstimate([scaled]), 'About $1.00 more per story, from 2 past stories');

  const [cheaper] = estimate(s, current, { reviewer: { model: 'sonnet', effort: 'high' } });
  assert.equal(sayEstimate([cheaper]), 'About $0.25 less per story, from 1 past story');
});

test('a change nothing can price says why, and an unchanged agent gives no line', () => {
  const s = spendBySetting(timelines, current);
  const effort = estimate(s, current, { reviewer: { model: 'opus', effort: 'max' } });
  assert.equal(effort[0].basis, 'none');
  assert.equal(sayEstimate(effort), 'No past stories with max effort to estimate the cost from');
  assert.equal(
    sayEstimate(estimate({}, current, { builder: { model: 'haiku', effort: 'medium' } })),
    'No past stories to estimate the cost from yet',
  );
  assert.deepEqual(estimate(s, current, { builder: { model: 'sonnet', effort: 'medium' } }), []);
  assert.equal(sayEstimate([]), '');
});

test('two changes add up', () => {
  const s = spendBySetting(timelines, current);
  const lines = estimate(s, current, {
    builder: { model: 'opus', effort: 'high' },
    reviewer: { model: 'sonnet', effort: 'high' },
  });
  assert.equal(sayEstimate(lines), 'About $1.75 more per story, from 1 past story');
});

test('the price table has input and output for every model Settings offers', () => {
  for (const m of ['opus', 'sonnet', 'haiku']) {
    assert.ok(PRICES[m].input > 0 && PRICES[m].output > PRICES[m].input, m);
  }
  assert.equal(weight('gpt'), undefined);
});

test('a pinned version is priced by its family', () => {
  assert.equal(weight('claude-opus-5-6'), weight('opus'));
  assert.equal(weight('claude-sonnet-5-5'), weight('sonnet'));
  assert.equal(weight('gpt-5'), undefined);
});

test('stories run on an alias count for a pinned version of the same family', () => {
  const s = spendBySetting([[{ agent: 'builder', cost: 3, model: 'opus', effort: 'high' }]], {
    builder: { model: 'claude-opus-5-6', effort: 'high' },
  });
  const [line] = estimate(
    s,
    { builder: { model: 'claude-opus-5-6', effort: 'high' } },
    { builder: { model: 'sonnet', effort: 'high' } },
  );
  assert.notEqual(line.basis, 'none');
  assert.equal(line.now, 3);
});
