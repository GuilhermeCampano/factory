// GitHub sync (src/sync.ts): what the factory does when something changes on GitHub outside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const plan = { status: 'ready', summary: 'Sort by title.', impact: 'low' };
const built = (pr = 7) => ({ status: 'built', summary: 'Built it.', pr });
const clean = { status: 'clean', summary: 'No blockers.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
const CLOSED = 'PR #7 was closed without merging';

// A card handed over on PR #7, whose PR is then closed without merging; Auto on so the next read sees it.
async function closedPr(t, script = {}) {
  const f = await factory({
    planner: [plan, ...(script.planner ?? [])],
    builder: [built(), ...(script.builder ?? [])],
    reviewer: [clean, ...(script.reviewer ?? [])],
    verifier: [pass, ...(script.verifier ?? [])],
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  f.setGh((s) => (s.prs['7'].state = 'CLOSED'));
  await f.api('POST', '/api/auto', { on: true });
  const c = await f.stopped(CLOSED);
  await f.api('POST', '/api/auto', { on: false });
  return { f, c };
}

test('a PR closed without merging stops the card, with a comment and the needs-you label', async (t) => {
  const { f, c } = await closedPr(t);
  assert.equal(c.waiting.kind, 'pr-closed');
  assert.equal(c.stage, 'merge', 'the card stays where it was');
  assert.match(f.comments().at(-1), /^Factory · needs you · PR #7 was closed without merging/);
  assert.match(f.comments().at(-1), /a\) I reopened it: carry on where the card was \(recommended\)/);
});

test('"a" after the PR is reopened carries the card on, with no new stop', async (t) => {
  const { f } = await closedPr(t);
  f.setGh((s) => (s.prs['7'].state = 'OPEN'));
  await f.answer('a');
  await f.api('POST', '/api/auto', { on: true });
  f.setGh((s) => (s.prs['7'].state = 'MERGED'));
  const c = await f.until('done');
  assert.equal(c.waiting, null);
  assert.equal(f.comments().filter((b) => b.includes(CLOSED)).length, 1, 'it stopped once');
});

test('"b" plans the story again, and the Builder opens a new PR', async (t) => {
  const { f } = await closedPr(t, { planner: [plan], builder: [built(8)], reviewer: [clean], verifier: [pass] });
  await f.answer('b');
  const c = await f.until((x) => x.stage === 'merge' && x.pr === 8 && !x.working);
  assert.equal(c.waiting, null);
  const planners = f.sessions().filter((s) => s.agent === 'planner');
  assert.equal(planners.length, 2);
  assert.match(planners[1].prompt, /Job: replan\. The owner answered:\n\nPR #7 was closed without merging/);
  assert.ok(!f.ghState().issues[0].labels.includes('factory:needs-human'));
});

test('"c" drops the story: the issue closes as not planned and the card pauses', async (t) => {
  const { f } = await closedPr(t);
  await f.answer('c');
  await f.eventually(() => f.ghState().issues[0].closed === true);
  const i = f.ghState().issues[0];
  assert.equal(i.closeReason, 'not planned');
  assert.match(i.comments.at(-1).body, /^Factory · dropped/);
  const c = await f.card();
  assert.equal(c.paused, true);
  assert.equal(c.waiting, null);
});
