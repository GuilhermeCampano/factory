// Budgets (SAFE-07): a card's cap and the day's cap stop a running session, the card stops on `budget`, and each
// stage logs its minutes, tokens and cost, counting every dollar once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const plan = { status: 'ready', summary: 'Sort by title.', impact: 'low', cost: 0.02 };
const near = (a, b) => Math.abs(a - b) < 1e-9;

test("a card's cap ends the session, stops the card on budget, and a raised cap resumes it", async (t) => {
  const f = await factory(
    {
      planner: [plan],
      builder: [
        { overBudget: true, cost: 0.03 },
        { status: 'built', summary: 'Built it.', pr: 7, cost: 0.01 },
      ],
    },
    { config: { cardBudgetUsd: 0.05 } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.stopped('budget');
  const [planner, builder] = f.sessions();
  assert.ok(near(planner.maxBudgetUsd, 0.05), 'the planner may spend the whole cap');
  assert.ok(near(builder.maxBudgetUsd, 0.03), 'the builder gets what the planner left');
  assert.equal(c.stage, 'build');
  assert.ok(near(c.cost, 0.05));
  assert.match(f.comments().at(-1), /This card spent \$0\.05 of its \$0\.05 cap.*cardBudgetUsd/s);
  // Still at the cap: "continue" alone stops again without starting a session.
  await f.answer('continue');
  await f.stopped('budget');
  assert.equal(f.sessions().length, 2);
  // The owner raises the cap: the builder carries on in its own session.
  f.setConfig((cfg) => (cfg.cardBudgetUsd = 1));
  await f.answer('continue');
  await f.until('review');
  const resumed = f.sessions()[2];
  assert.equal(resumed.agent, 'builder');
  assert.equal(resumed.resume, builder.resume ?? 'fake-builder-2');
  assert.match(resumed.prompt, /Carry on from where you stopped/);
});

test("the day's cap stops every session still running", async (t) => {
  const f = await factory(
    {
      planner: [{ ...plan, cost: 0.5 }],
      builder: [{ hang: true }],
    },
    {
      issues: [
        { number: 1, title: 'Sort the list', labels: [] },
        { number: 2, title: 'Filter the list', labels: [] },
      ],
      config: { dailyBudgetUsd: 0.3 },
      cards: {
        1: {
          number: 1,
          title: 'Sort the list',
          code: '',
          url: 'https://github.com/me/app/issues/1',
          change: 'issue-1-sort-the-list',
          branch: 'feature/issue-1-sort-the-list',
          worktree: '/nowhere',
          stage: 'build',
          sessions: {},
          timeline: [],
          fixRounds: 0,
          cost: 0,
        },
      },
    },
  );
  t.after(f.close);
  await f.run(1);
  await f.until((c) => c.working, 1);
  // Card 2's planner spends past the day's cap: card 1's builder is cut off, and card 2 stops before its builder.
  await f.run(2);
  const one = await f.stopped('budget', 1);
  const two = await f.stopped('budget', 2);
  assert.match(f.comments(1).at(-1), /Today's spend reached \$0\.50 of \$0\.30.*dailyBudgetUsd/s);
  assert.equal(two.stage, 'build');
  assert.equal(one.stage, 'build');
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, "card 2's builder never started");
});

test('each stage logs minutes, tokens and cost, and a resumed session is not counted twice', async (t) => {
  const q = {
    status: 'questions',
    summary: '?',
    questions: [{ text: 'Which order?', options: ['a', 'b'] }],
    cost: 0.01,
  };
  const f = await factory({
    planner: [q, { ...plan, cost: 0.02 }],
    builder: [{ status: 'questions', summary: '?', questions: [{ text: 'Name?', options: [] }], cost: 0.04 }],
  });
  t.after(f.close);
  await f.run();
  await f.stopped('plan questions');
  await f.answer('1a');
  await f.stopped('build questions');
  const c = await f.card();
  // Planner: 0.01, then 0.02 more in the same session (the SDK reports 0.03 cumulative). Builder: 0.04.
  assert.ok(near(c.cost, 0.07), `cost ${c.cost}`);
  assert.deepEqual(
    c.timeline.map((x) => [x.agent, Math.round(x.cost * 100), x.tokens]),
    [
      ['planner', 1, 2000],
      ['planner', 2, 2000],
      ['builder', 4, 2000],
    ],
  );
  assert.ok(
    f.comments().some((m) => /plan · planner .* · ready · 0 min · 2k tokens · \$0\.02 \(\$0\.03 so far\)/.test(m)),
  );
});

test('too little left under a cap stops the card before an agent starts, not with a cent of room', async (t) => {
  // The live playground run started a Builder with $0.01 left: its first call cost more and the card ended on an error.
  const f = await factory(
    {
      planner: [{ ...plan, cost: 0.95 }],
      builder: [{ status: 'built', summary: 'Built it.', pr: 7, cost: 0.01 }],
    },
    { config: { cardBudgetUsd: 1 } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.stopped('budget');
  assert.equal(f.sessions().length, 1, 'only the planner ran');
  assert.equal(c.stage, 'build');
  assert.match(f.comments().at(-1), /the builder didn't start: \$0\.05 is too little for a session/);
});
