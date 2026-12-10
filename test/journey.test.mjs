// Journey runs (EVD-04, src/journey.ts): once every story of a feature is merged, the Verifier proves the whole
// journey on the base branch and the factory publishes one page; a failing case is a stop with a fix-card option, and
// the journey runs again once the fix cards merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { factory } from './fakes/factory.mjs';

const { allMerged, choices, failing, fixIssue, journeyPrompt, journeyQuestions, unproved, JOURNEY_NOTE } =
  await import('../dist/journey.js');

test('a feature is due once every story is merged, and a journey reads its stories’ unproved cases', () => {
  const closed = (n) => [2, 3].includes(n);
  assert.equal(allMerged({ stories: [2, 3] }, closed), true);
  assert.equal(allMerged({ stories: [2, 4] }, closed), false);
  assert.equal(allMerged({ stories: [] }, closed), false);
  const cases = [
    { id: 'H1', text: 'pays', result: 'pass' },
    { id: 'M1', text: 'email reads well', result: 'manual' },
    { id: 'F1', text: 'declined', result: 'fail' },
  ];
  assert.deepEqual(
    unproved(cases).map((x) => x.id),
    ['M1', 'F1'],
  );
  assert.deepEqual(
    failing(cases).map((x) => x.id),
    ['F1'],
  );
  const prompt = journeyPrompt({
    repo: 'me/app',
    base: 'main',
    feature: { number: 5, title: 'Payouts', journey: 'A seller is paid.', stories: [2, 3] },
    stories: [
      { number: 2, code: 'PAY-01', title: 'Charge', spec: 'docs/specs/a.md', unproved: [cases[1]] },
      { number: 3, code: 'PAY-02', title: 'Payout', spec: 'docs/specs/b.md', unproved: [] },
    ],
    checks: '- npm test',
    folder: '/tmp/ev/5',
    run: 1,
  });
  assert.match(prompt, /Feature #5 Payouts\. Job: journey \(run 1\)\./);
  assert.match(prompt, /base branch main/);
  assert.match(prompt, /Journey: A seller is paid\./);
  assert.match(
    prompt,
    /- #2 PAY-01 Charge: spec `docs\/specs\/a\.md`\n {2}Left unproved by its own run:\n {2}- M1 \(manual\)/,
  );
  assert.match(prompt, /Evidence folder: \/tmp\/ev\/5$/);
});

test('the owner answers each failing case with a fix card or an acceptance, or reruns the journey', () => {
  assert.equal(choices('rerun', 2), 'rerun');
  assert.equal(choices('Run it again please', 1), 'rerun');
  assert.deepEqual(choices('all recommended', 2), [0, 0]);
  assert.deepEqual(choices('1b 2a', 2), [1, 0]);
  assert.deepEqual(choices('2b', 3), [0, 1, 0]); // the cases left out take the recommended fix card
  assert.deepEqual(choices('b', 1), [1]);
  assert.deepEqual(choices('a)', 1), [0]);
  assert.equal(choices('not sure, what do you think?', 2), null);
  assert.equal(choices('9a', 2), null);
  const qs = journeyQuestions([
    { id: 'J2', kind: 'happy', text: 'the payout email arrives', proof: 'no email after 60 s' },
    { id: 'J3', text: 'the seller sees the payout' },
  ]);
  assert.equal(qs.length, 2);
  assert.deepEqual(qs[0].options, ['open a fix card for it', 'accept it as it is']);
  assert.equal(qs[0].recommended, 0);
  assert.match(qs[0].text, /^J2 \(happy\): the payout email arrives\n\nWhat the run saw: no email after 60 s$/);
  assert.ok(qs[1].text.endsWith(JOURNEY_NOTE));
  const fix = fixIssue(
    { number: 5, title: 'Payouts' },
    { id: 'J2', kind: 'happy', text: 'the payout email arrives', proof: 'none' },
    2,
  );
  assert.equal(fix.title, 'Fix: the payout email arrives');
  assert.match(fix.body, /^The journey run of feature #5 \(Payouts, run 2\) failed case J2, a happy case\./);
  assert.match(
    fix.body,
    /## Acceptance criteria\n- Given the journey of feature #5, when J2 runs again, then it passes/,
  );
  assert.match(fix.body, /Feature: #5$/);
});

const issues = [
  {
    number: 1,
    title: 'PAY: Payments',
    labels: ['epic'],
    subIssues: [
      { number: 2, title: 'PAY-01: Card charge', state: 'CLOSED' },
      { number: 3, title: 'PAY-02: Payout schedule', state: 'CLOSED' },
    ],
  },
  {
    number: 5,
    title: 'Payouts',
    labels: ['feature'],
    body: 'Part of epic #1.\n\nJourney: A seller is charged, then paid on schedule.\nStories: #2, #3',
  },
];
const cases = (j2) => [
  { id: 'J1', kind: 'happy', text: 'the card is charged', check: 'e2e', result: 'pass', proof: 'e2e › charge' },
  { id: 'J2', kind: 'happy', text: 'the payout follows the schedule', check: 'e2e', result: j2, proof: 'no payout' },
];
const answer = (status, j2) => ({
  status,
  summary: status === 'pass' ? 'The seller is charged and paid.' : 'The payout never ran.',
  cases: cases(j2),
  ran: ['npm test'],
  evidence: '2 / 2 passed',
});

test('a failing journey stops; a fix card is opened, and the journey runs again once it merges', async (t) => {
  const f = await factory({ verifier: [answer('fail', 'fail'), answer('pass', 'pass')] }, { issues });
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () => (await f.card(5)).waiting, 30000);
  const c = await f.stopped('journey failed', 5);
  assert.equal(c.column, 'Verify');
  assert.equal(c.waiting.title, 'journey failed');
  assert.equal(c.waiting.questions.length, 1);
  assert.match(c.waiting.questions[0].text, /^J2 \(happy\): the payout follows the schedule/);
  // The Verifier ran once, on the base branch, told the journey and its stories.
  const runs = f.sessions().filter((s) => s.agent === 'verifier');
  assert.equal(runs.length, 1);
  assert.match(runs[0].prompt, /Job: journey \(run 1\)/);
  assert.match(runs[0].prompt, /Journey: A seller is charged, then paid on schedule\./);
  assert.match(runs[0].prompt, /- #2 PAY-01 Card charge/);
  // One evidence record for the feature, as a journey.
  const ev = JSON.parse(fs.readFileSync(path.join(f.proj, '.factory/evidence/5/evidence.json'), 'utf8'));
  assert.equal(ev.kind, 'journey');
  assert.deepEqual(ev.stories, [2, 3]);
  assert.equal(ev.pr, null);
  assert.equal(ev.spec, undefined);
  assert.ok(fs.existsSync(path.join(f.proj, '.factory/evidence/5/index.html')));
  assert.ok(f.comments(5).some((b) => b.startsWith('Factory · needs you · journey failed')));

  // The owner picks the fix card: an issue for the case, and the journey card goes to Done.
  await f.answer('1a', 5);
  await f.until('done', 5);
  // SYNC-05: the fix card takes the epic's next code, is a bug, and is a sub-issue of the epic.
  const fix = f.ghState().issues.find((i) => i.title === 'PAY-03: Fix: the payout follows the schedule');
  assert.ok(fix, 'the fix card was opened');
  assert.ok(fix.labels.includes('type:bug'));
  await f.eventually(() => f.ghState().issues[0].subIssues.some((x) => x.number === fix.number));
  assert.match(fix.body, /Feature: #5$/);
  assert.ok(f.comments(5).some((b) => b.includes(`- J2: fix card #${fix.number}`)));
  assert.ok(!f.ghState().issues.find((i) => i.number === 5).closed, 'a fix card is open: the feature stays open');
  assert.ok(!f.ghState().issues.find((i) => i.number === 1).closed, 'and so does its epic');

  // The fix merges (its issue closes): the journey runs again and passes this time.
  f.setGh((s) => {
    s.issues = s.issues.filter((i) => i.number !== fix.number);
    s.issues[0].subIssues.find((x) => x.number === fix.number).state = 'CLOSED';
  });
  await f.api('POST', '/api/auto', { on: false });
  await f.api('POST', '/api/auto', { on: true }); // a tick now, not in a minute
  await f.eventually(async () => f.sessions().filter((s) => s.agent === 'verifier').length === 2, 30000);
  await f.until('done', 5);
  assert.match(f.sessions().filter((s) => s.agent === 'verifier')[1].prompt, /Job: journey \(run 2\)/);
  await f.eventually(() => f.comments(5).some((b) => b.startsWith('Factory · journey proved · run 2')));
  // SYNC-03: the journey passed, so the feature closes; with every story merged, the epic follows at the next read.
  await f.eventually(() => f.ghState().issues.find((i) => i.number === 5).closed === true);
  await f.api('POST', '/api/auto', { on: false });
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.ghState().issues.find((i) => i.number === 1).closed === true, 10000);
  assert.match(
    f.comments(1).at(-1),
    /^Factory · every story is merged\n\n- #2 PAY-01 Card charge\n- #3 PAY-02 Payout schedule/,
  );
  await f.api('POST', '/api/auto', { on: false });
});

test('a feature with a story still open gets no journey card', async (t) => {
  const open = structuredClone(issues);
  open[0].subIssues[1].state = 'OPEN';
  open.push({ number: 3, title: 'PAY-02: Payout schedule', labels: [] });
  const f = await factory({}, { issues: open });
  t.after(f.close);
  await f.eventually(async () => (await f.api('GET', '/api/board')).cards.some((c) => c.number === 3));
  const board = await f.api('GET', '/api/board');
  assert.equal(
    board.cards.find((c) => c.number === 5),
    undefined,
  );
});

// EVD-05: a live run is the journey once more against real providers, only when the owner starts it, within its cap.
const { liveRefusal, liveNote } = await import('../dist/journey.js');

test('a live run starts only for a settled journey, with live set up, once per journey run', () => {
  const ok = { journey: { runs: 1 }, stage: 'done', configured: true, busy: false };
  assert.equal(liveRefusal(ok), null);
  assert.match(liveRefusal({ ...ok, journey: undefined }), /journey card/);
  assert.match(liveRefusal({ ...ok, configured: false }), /add `live`/);
  assert.match(liveRefusal({ ...ok, busy: true }), /wait for it/);
  assert.match(liveRefusal({ ...ok, stage: 'journey' }), /journey runs first/);
  assert.match(liveRefusal({ ...ok, journey: { runs: 1, liveFor: 1 } }), /already had its live run/);
  assert.equal(liveRefusal({ ...ok, journey: { runs: 2, liveFor: 1 } }), null);
  assert.match(liveNote(0.5), /real providers.*\$0\.50\.$/);
});

test('the owner starts a live run: one capped session, its result on the feature issue; Auto never starts one', async (t) => {
  const f = await factory(
    { verifier: [answer('pass', 'pass'), answer('pass', 'pass')] },
    { issues, config: { live: { devServer: 'npm run dev:live', maxUsd: 0.5 } } },
  );
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.until('done', 5);
  // Auto carries on, but a live run is the owner's to start: still one Verifier session after another tick.
  await f.api('POST', '/api/auto', { on: false });
  await f.api('POST', '/api/auto', { on: true });
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(f.sessions().filter((s) => s.agent === 'verifier').length, 1);
  assert.equal((await f.card(5)).live.refusal, null);

  assert.deepEqual(await f.api('POST', '/api/live?n=5', {}), { ok: true });
  await f.eventually(() => f.comments(5).some((b) => b.startsWith('Factory · live run · passed')), 30000);
  const runs = f.sessions().filter((s) => s.agent === 'verifier');
  assert.equal(runs.length, 2);
  assert.match(runs[1].prompt, /Live run: the dev stack below runs on real providers/);
  assert.match(runs[1].prompt, /Dev server: npm run dev:live/);
  assert.equal(runs[1].maxBudgetUsd, 0.5);
  const ev = JSON.parse(fs.readFileSync(path.join(f.proj, '.factory/evidence/5/live/evidence.json'), 'utf8'));
  assert.equal(ev.live, true);
  assert.equal(ev.kind, 'journey');
  // Once per journey run: a second one is refused. The comment lands before the run lets the card go, and the card's
  // `working` can clear before that, so wait for the refusal the board itself shows.
  await f.eventually(async () => {
    const c = await f.card(5);
    return c.live.last?.status === 'passed' && /already had its live run/.test(c.live.refusal ?? '');
  }, 10000);
  const again = await f.api('POST', '/api/live?n=5', {});
  assert.match(again.error, /already had its live run/);
  assert.equal((await f.card(5)).live.last.status, 'passed');
  await f.api('POST', '/api/auto', { on: false });
});
