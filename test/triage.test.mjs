// Triage (PLAN-05, src/triage.ts): one Planner session rates every untriaged Inbox card (priority, size, type), the
// factory adds the labels it lacks on GitHub, comments the row and logs the table; the owner's labels and drag win.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const { labelsFor, table, triageOf } = await import('../dist/rating.js');

test('what an issue already says, and the labels a row adds: never one the owner set', () => {
  assert.deepEqual(triageOf(['P1', 'size:M', 'type:bug']), { priority: 'P1', size: 'M', type: 'bug' });
  assert.deepEqual(triageOf(['priority: p0', 'Size/xl', 'good first issue']), { priority: 'P0', size: 'XL', type: '' });
  const row = { number: 3, priority: 'P2', size: 's', type: 'Feature', why: 'Readers asked for it.' };
  assert.deepEqual(labelsFor(row, []), ['P2', 'size:S', 'type:feature']);
  assert.deepEqual(labelsFor(row, ['P0']), ['size:S', 'type:feature']);
  assert.deepEqual(labelsFor({ ...row, priority: 'P7', size: 'huge', type: 'idea' }, []), []);
  assert.equal(
    table([row], new Map([[3, 'Sort by title']])),
    '| Issue | Priority | Size | Type | Why |\n| --- | --- | --- | --- | --- |\n| #3 Sort by title | P2 | S | feature | Readers asked for it. |',
  );
});

const issues = [
  { number: 1, title: 'Sort by title', labels: [], body: 'Readers want A to Z.' },
  { number: 2, title: 'Saving loses the last book', labels: [] },
  { number: 3, title: 'Dark mode', labels: ['P3', 'size:M', 'type:feature'] },
];
const rows = [
  { number: 1, priority: 'P2', size: 'S', type: 'feature', why: 'Asked for, small.' },
  { number: 2, priority: 'P0', size: 'S', type: 'bug', why: 'Data is lost.' },
];

test('one Planner session rates every untriaged card, labels them on GitHub and logs the table', async (t) => {
  const f = await factory({ planner: [{ status: 'triaged', summary: 'Two rated.', triage: rows }] }, { issues });
  t.after(f.close);
  await f.eventually(async () => (await f.api('GET', '/api/board')).triage?.untriaged === 2);
  const r = await f.api('POST', '/api/triage', {});
  assert.deepEqual(
    r.rows.map((x) => x.number),
    [1, 2],
  );
  const [s] = f.sessions();
  assert.equal(f.sessions().length, 1, 'one session for all of them');
  assert.equal(s.agent, 'planner');
  assert.match(s.prompt, /Job: triage/);
  assert.match(s.prompt, /### #1 Sort by title/);
  assert.match(s.prompt, /### #2 Saving loses the last book/);
  assert.doesNotMatch(s.prompt, /Dark mode/, 'a triaged card is not asked again');
  const labels = (n) => f.ghState().issues.find((i) => i.number === n).labels;
  assert.deepEqual(labels(1), ['P2', 'size:S', 'type:feature']);
  assert.deepEqual(labels(2), ['P0', 'size:S', 'type:bug']);
  assert.match(f.comments(2).at(-1), /^Factory · triage: P0, size S, bug\. Data is lost\./);
  // The board ranks the Inbox by the new priorities, and nothing is left to triage.
  await f.eventually(async () => {
    const b = await f.api('GET', '/api/board');
    const inbox = b.cards.filter((c) => c.column === 'Inbox').map((c) => c.number);
    return b.triage.untriaged === 0 && inbox.join() === '2,1,3';
  });
  const board = await f.api('GET', '/api/board');
  assert.deepEqual(
    board.cards.filter((c) => c.number === 2).map((c) => [c.priority, c.size, c.type]),
    [['P0', 'S', 'bug']],
  );
  const act = await f.api('GET', '/api/activity?who=planner');
  assert.ok(act.some((e) => /Triaged 2 cards: #1 P2 S feature, #2 P0 S bug/.test(e.text)));
  // The owner's drag overrules the ranking.
  await f.api('POST', '/api/order', { order: [3, 1, 2] });
  const after = (await f.api('GET', '/api/board')).cards.filter((c) => c.column === 'Inbox').map((c) => c.number);
  assert.deepEqual(after, [3, 1, 2]);
});

test('with Auto on, new cards are triaged once before the planner takes one', async (t) => {
  const f = await factory(
    {
      planner: [
        { status: 'triaged', summary: 'Two rated.', triage: rows },
        { status: 'questions', summary: 'Which list?', questions: [{ text: 'Which list?', options: ['a', 'b'] }] },
      ],
    },
    { issues },
  );
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.sessions().length === 2, 15000);
  const [first, second] = f.sessions();
  assert.match(first.prompt, /Job: triage/);
  assert.match(second.prompt, /Issue #2\b/, 'the P0 it rated goes first');
  assert.match(second.prompt, /Job: plan/);
});
