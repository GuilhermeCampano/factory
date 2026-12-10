// Back to planning (PLAN-07, src/design.ts): a Planner question the epic's UX or architecture should have settled
// stops the card off the line and lands on the epic (its page and its issue) with the command that settles it; the
// step's `replan:` reply on the story releases the card, and the Planner plans it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const question = {
  type: 'design',
  step: 'ux',
  text: 'Is the payouts list a page of its own or a sheet over the dashboard?',
  options: ['a page', 'a sheet'],
  recommended: 0,
};
const issues = [
  {
    number: 1,
    title: 'PAY: Payments',
    labels: ['epic'],
    body: 'Brief: docs/epics/pay.md',
    subIssues: [{ number: 2, title: 'PAY-01: Payout list', state: 'OPEN' }],
  },
  { number: 2, title: 'PAY-01: Payout list', labels: [] },
  { number: 3, title: 'Loose story', labels: [] },
];

test('a missing UX decision goes back to the epic, and the step’s reply plans the card again', async (t) => {
  const f = await factory(
    {
      planner: [
        { status: 'questions', summary: 'The UX does not say.', questions: [question] },
        { status: 'ready', summary: 'Planned against the new UX.', impact: 'low' },
      ],
    },
    { issues: issues.slice(0, 2) },
  );
  t.after(f.close);
  await f.run(2);
  const c = await f.stopped('back to planning: UX', 2);
  assert.deepEqual(c.waiting.epic, { number: 1, slug: 'pay', step: 'ux' });
  assert.equal(c.waiting.kind, 'design');
  assert.match(f.comments(2).at(-1), /run `\/factory:idea pay --step ux` in Claude Code/);
  await f.eventually(() => f.comments(1).length > 0); // posted right after the stop
  const onEpic = f.comments(1).at(-1);
  assert.match(onEpic, /^Factory · design question from #2 Payout list/);
  assert.match(onEpic, /a page of its own or a sheet/);
  assert.match(onEpic, /Run `\/factory:idea pay --step ux`; when the step is done it answers #2/);
  // On the epic's page: the question and the command.
  const epic = (await f.api('GET', '/api/board')).epics.find((e) => e.number === 1);
  assert.deepEqual(epic.design, [
    {
      number: 2,
      code: 'PAY-01',
      title: 'Payout list',
      step: 'ux',
      command: '/factory:idea pay --step ux',
      questions: [question.text],
    },
  ]);
  // The UX step answers on the story's issue, as the owner: the card is planned again.
  f.setGh((s) =>
    s.issues
      .find((i) => i.number === 2)
      .comments.push({
        body: 'replan: EXPERIENCE now says a page of its own, D7.',
        createdAt: new Date(Date.now() + 1000).toISOString(),
        author: { login: 'me' },
      }),
  );
  await f.api('POST', '/api/auto', { on: true }); // turning Auto on runs a tick now: it reads the reply
  await f.until((x) => x.stage !== 'plan', 2);
  await f.api('POST', '/api/auto', { on: false });
  const replan = f.sessions()[1];
  assert.match(replan.prompt, /Job: replan[\s\S]*EXPERIENCE now says a page of its own, D7/);
  assert.equal((await f.api('GET', '/api/board')).epics.find((e) => e.number === 1).design.length, 0);
});

test('a story outside any epic keeps the question on its own card', async (t) => {
  const f = await factory(
    { planner: [{ status: 'questions', summary: 'Unclear.', questions: [question] }] },
    { issues },
  );
  t.after(f.close);
  await f.run(3);
  const c = await f.stopped('plan questions', 3);
  assert.equal(c.waiting.kind, 'questions');
  assert.equal(c.waiting.epic, undefined);
});
