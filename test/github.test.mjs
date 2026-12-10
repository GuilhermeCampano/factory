// How the loop reads GitHub (src/snapshot.ts): one GraphQL query per tick however many cards are in flight, and a
// rate-limit answer that makes it wait without losing anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { factory } from './fakes/factory.mjs';

const N = 20;
const issues = Array.from({ length: N }, (_, k) => ({ number: k + 1, title: `Story ${k + 1}`, labels: [] }));
// 20 cards in flight: the odd ones wait for the owner on a stop, the even ones wait for the owner to merge. Each has a PR.
const card = (n) => ({
  number: n,
  title: `Story ${n}`,
  code: '',
  url: `https://github.com/me/app/issues/${n}`,
  change: `issue-${n}`,
  branch: `feature/issue-${n}`,
  worktree: `/nowhere/${n}`,
  stage: n % 2 ? 'review' : 'merge',
  sessions: {},
  timeline: [],
  fixRounds: 0,
  cost: 0,
  pr: 100 + n,
  waiting:
    n % 2
      ? { title: 'review questions', kind: 'questions', questions: [], at: '2026-01-01T00:00:00Z', lines: [] }
      : null,
});
const cards = Object.fromEntries(issues.map((i) => [i.number, card(i.number)]));
// After a start, each stopped card's comment and label are posted once (postStop): wait for those before counting.
// The server posts the 10 stops one after another, a few gh calls each, which took over 5 s on a busy CI runner.
const settled = (f) =>
  f.eventually(
    () =>
      f
        .ghState()
        .issues.filter((i) => i.number % 2)
        .every((i) => i.labels.includes('factory:needs-human')),
    30_000,
  );
const reads = (calls) =>
  calls.filter((a) => a[0] !== 'label' && !['comment', 'edit', 'ready', 'create'].includes(a[1]));

test('with 20 cards in flight, a tick reads GitHub with one GraphQL query', async (t) => {
  const f = await factory({}, { issues, cards: { ...cards }, gh: {} });
  t.after(f.close);
  // The even cards' PRs get merged and one check fails on #1's PR, so the tick has something to show.
  f.setGh((s) => {
    for (let n = 2; n <= N; n += 2) s.prs[100 + n] = { state: 'MERGED', body: '' };
    s.prs[101] = { state: 'OPEN', body: '', checks: [{ name: 'e2e', conclusion: 'FAILURE' }] };
  });
  await settled(f);
  const before = f.ghCalls().length;
  await f.api('POST', '/api/auto', { on: true });
  // One tick moves every merged card; each also removes its worktree, so wait for the last one, not the first.
  await f.until((c) => c.stage === 'done', N);
  await f.api('POST', '/api/auto', { on: false });
  // Every read is the one GraphQL query: never a call per card. The server's own 60 s tick may also land in this
  // window on a loaded machine (seen once in a full run), so count kinds of reads, not ticks.
  const tick = reads(f.ghCalls().slice(before));
  assert.ok(tick.length >= 1, 'the tick read GitHub');
  assert.deepEqual(
    tick.map((a) => a.slice(0, 2).join(' ')),
    tick.map(() => 'api graphql'),
    `only GraphQL reads, got ${JSON.stringify(tick.map((a) => a.slice(0, 2)))}`,
  );
  const q = tick[0].find((a) => a.startsWith('query='));
  for (let n = 1; n <= N; n++) assert.match(q, new RegExp(`p${100 + n}: pullRequest`));
  for (let n = 1; n <= N; n += 2) assert.match(q, new RegExp(`c${n}: issue`));
  for (let n = 2; n <= N; n += 2) assert.equal((await f.card(n)).stage, 'done');
  const one = await f.card(1);
  assert.equal(one.ci, 'failing');
  assert.equal(one.stage, 'review');
});

test('more than 100 open issues add a page, without repeating the cards', async (t) => {
  const many = Array.from({ length: 230 }, (_, k) => ({ number: k + 1, title: `Story ${k + 1}`, labels: [] }));
  const f = await factory({}, { issues: many });
  t.after(f.close);
  const startup = reads(f.ghCalls());
  assert.equal(startup.filter((a) => a[1] === 'graphql').length, 3);
  assert.ok(startup.slice(1).every((a) => a.some((x) => x.startsWith('after='))));
  assert.equal((await f.api('GET', '/api/board')).cards.filter((c) => c.column === 'Inbox').length, 230);
});

test('a rate-limit answer makes the loop wait, and nothing is lost', async (t) => {
  const f = await factory({}, { issues, cards: { ...cards } });
  t.after(f.close);
  const saved = fs.readFileSync(f.stateFile, 'utf8');
  f.setGh((s) => {
    s.rateLimited = 1;
    s.prs[102] = { state: 'MERGED', body: '' };
  });
  await settled(f);
  const before = f.ghCalls().length;
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.ghState().rateLimited === 0);
  // The next ticks wait for the back-off instead of asking again.
  await f.api('POST', '/api/auto', { on: false });
  await f.api('POST', '/api/auto', { on: true });
  await new Promise((r) => setTimeout(r, 300));
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(reads(f.ghCalls().slice(before)).length, 1, 'asked GitHub once, then waited');
  assert.equal((await f.card(2)).stage, 'merge');
  assert.equal(JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1].waiting.title, 'review questions');
  assert.deepEqual(
    Object.keys(JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards),
    Object.keys(JSON.parse(saved).cards),
  );
  const board = await f.api('GET', '/api/board');
  assert.equal(board.cards.filter((c) => c.number <= N).length, N);
  assert.ok(board.githubWaitsUntil > Date.now(), 'the board says when GitHub is read again');
});

test('nearly out of points: the answer is used, then the loop waits for the reset', async (t) => {
  const f = await factory(
    {},
    { issues, cards: { ...cards }, gh: { rateRemaining: 10, resetAt: new Date(Date.now() + 3600e3).toISOString() } },
  );
  t.after(f.close);
  await settled(f);
  const before = f.ghCalls().length;
  await f.api('POST', '/api/auto', { on: true });
  await new Promise((r) => setTimeout(r, 300));
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(reads(f.ghCalls().slice(before)).length, 0, 'the startup read left 10 points, so the tick waited');
});
