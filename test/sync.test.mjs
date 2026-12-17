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

// Seen on saolora GLD-11: two stories landed together through the second one's PR, and the first PR was closed. None of
// the three answers fit: "c" would close the issue as not planned, and the card held its slot in Merge.
test('"d" says the work landed in another PR: the card is done and the issue is left alone', async (t) => {
  const { f } = await closedPr(t);
  assert.match(f.comments().at(-1), /d\) It landed in another PR: the card is done/);
  await f.answer('d');
  const c = await f.until('done');
  assert.equal(c.waiting, null);
  assert.equal(c.paused, false);
  const i = f.ghState().issues[0];
  assert.ok(!i.closed || i.closeReason !== 'not planned', 'not closed as not planned');
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'nothing rebuilt');
});

// SYNC-02: a split story closes once its slices do, and its feature's journey runs on the slices.
test('a split story closes once every slice is closed, and its feature journeys through the slices', async (t) => {
  const f = await factory(
    {
      verifier: [
        {
          status: 'pass',
          summary: 'The seller is charged and paid.',
          cases: [{ id: 'J1', kind: 'happy', text: 'paid', check: 'e2e', result: 'pass', proof: 'e2e › paid' }],
          ran: ['npm test'],
          evidence: '1 / 1 passed',
        },
      ],
    },
    {
      issues: [
        {
          number: 1,
          title: 'PAY: Payments',
          labels: ['epic'],
          subIssues: [
            { number: 2, title: 'PAY-01: Payouts', state: 'OPEN' },
            { number: 3, title: 'PAY-02: Refunds', state: 'CLOSED' },
          ],
        },
        {
          number: 2,
          title: 'PAY-01: Payouts',
          labels: ['factory:split'],
          subIssues: [
            { number: 4, title: 'PAY-03: Payout table', state: 'OPEN' },
            { number: 5, title: 'PAY-04: Payout API', state: 'OPEN' },
          ],
        },
        { number: 4, title: 'PAY-03: Payout table', labels: [] },
        { number: 5, title: 'PAY-04: Payout API', labels: [] },
        {
          number: 9,
          title: 'Payouts',
          labels: ['feature'],
          body: 'Part of epic #1.\n\nJourney: A seller is paid.\nStories: #2, #3',
        },
      ],
      cards: {
        2: {
          number: 2,
          title: 'Payouts',
          code: 'PAY-01',
          url: 'https://github.com/me/app/issues/2',
          change: 'issue-2-payouts',
          branch: 'feature/issue-2-payouts',
          worktree: '/nowhere',
          stage: 'split',
          sliceIssues: [4, 5],
          sessions: {},
          timeline: [],
          fixRounds: 0,
          cost: 0,
        },
      },
    },
  );
  t.after(f.close);
  // A slice still open: the parent stays open and the feature waits.
  f.setGh((s) => {
    s.issues.find((i) => i.number === 4).closed = true;
    s.issues.find((i) => i.number === 2).subIssues[0].state = 'CLOSED';
  });
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () => (await f.api('GET', '/api/board')).epics?.length > 0);
  assert.ok(!f.ghState().issues.find((i) => i.number === 2).closed, 'one slice is still open');
  assert.equal(
    (await f.api('GET', '/api/board')).cards.find((c) => c.number === 9),
    undefined,
  );
  await f.api('POST', '/api/auto', { on: false });
  // The last slice closes: the parent closes with a comment, and the journey runs on the slices.
  f.setGh((s) => {
    s.issues.find((i) => i.number === 5).closed = true;
    s.issues.find((i) => i.number === 2).subIssues[1].state = 'CLOSED';
  });
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.ghState().issues.find((i) => i.number === 2).closed === true);
  const parent = f.ghState().issues.find((i) => i.number === 2);
  assert.equal(parent.closeReason, 'completed');
  assert.match(parent.comments.at(-1).body, /^Factory · every slice is closed\n\n- #4\n- #5/);
  await f.eventually(async () => f.sessions().some((s) => s.agent === 'verifier'), 30000);
  const run = f.sessions().find((s) => s.agent === 'verifier');
  assert.match(run.prompt, /- #4 /);
  assert.match(run.prompt, /- #5 /);
  assert.doesNotMatch(run.prompt, /- #2 /, 'the split story is not a step of the journey');
  await f.until('done', 9);
  await f.api('POST', '/api/auto', { on: false });
});

// SYNC-03: epics move. Every story closed and no feature left open: the epic closes, pointing at the retro.
const { parentColumn, valuesFor, checkProject } = await import('../dist/mirror.js');

test('an epic or a feature shows on the Project with a station from its stories, and no iteration', () => {
  const taken = (n) => n === 3;
  assert.equal(parentColumn([], taken), 'Inbox');
  assert.equal(parentColumn([{ number: 2, closed: false }], taken), 'Inbox');
  assert.equal(
    parentColumn(
      [
        { number: 2, closed: false },
        { number: 3, closed: false },
      ],
      taken,
    ),
    'Build',
  );
  assert.equal(
    parentColumn(
      [
        { number: 2, closed: true },
        { number: 4, closed: false },
      ],
      taken,
    ),
    'Build',
  );
  assert.equal(parentColumn([{ number: 2, closed: true }], taken), 'Done');
  const { project } = checkProject({ owner: 'me', number: 9 });
  const iterations = [{ id: 'it1', startDate: '2026-12-01', duration: 14 }];
  const now = Date.parse('2026-12-10T12:00:00Z');
  const epic = { number: 1, column: 'Build', code: 'PAY', title: 'Payments', parent: true };
  assert.deepEqual(valuesFor(epic, project, iterations, now), { Status: 'In progress', Priority: '', Size: '' });
  assert.equal(valuesFor({ ...epic, parent: false }, project, iterations, now).Iteration, 'it1');
});

test('an epic closes once every story is merged, and waits while a feature is open', async (t) => {
  const epic = (n, subs) => ({
    number: n,
    title: `E${String(n)}: Epic ${String(n)}`,
    labels: ['epic'],
    body: `See docs/epics/epic-${String(n)}.md`,
    subIssues: subs,
  });
  const f = await factory(
    {},
    {
      issues: [
        epic(1, [
          { number: 2, title: 'E1-01: One', state: 'CLOSED' },
          { number: 3, title: 'E1-02: Two', state: 'CLOSED' },
        ]),
        epic(4, [{ number: 5, title: 'E4-01: Three', state: 'CLOSED' }]),
        { number: 6, title: 'Its journey', labels: ['feature'], body: 'Journey: x.\nStories: #5, #7' },
        epic(8, [{ number: 9, title: 'E8-01: Four', state: 'OPEN' }]),
        { number: 9, title: 'E8-01: Four', labels: [] },
      ],
    },
  );
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.ghState().issues.find((i) => i.number === 1).closed === true);
  await f.api('POST', '/api/auto', { on: false });
  const one = f.ghState().issues.find((i) => i.number === 1);
  assert.equal(one.closeReason, 'completed');
  assert.match(one.comments.at(-1).body, /^Factory · every story is merged\n\n- #2 E1-01 One\n- #3 E1-02 Two/);
  assert.match(one.comments.at(-1).body, /`\/factory:idea epic-1 --step retro`/);
  assert.ok(!f.ghState().issues.find((i) => i.number === 4).closed, 'its feature is still open');
  assert.ok(!f.ghState().issues.find((i) => i.number === 8).closed, 'a story is still open');
});

test('the Project shows epics and features, moving with their stories', async (t) => {
  const project = {
    owner: 'me',
    number: 9,
    id: 'PVT_1',
    fields: [
      {
        id: 'F_status',
        name: 'Status',
        options: ['Backlog', 'Ready', 'In progress', 'In review', 'Done'].map((name) => ({ id: `O_${name}`, name })),
      },
    ],
    items: {},
  };
  const f = await factory(
    {},
    {
      issues: [
        {
          number: 1,
          title: 'PAY: Payments',
          labels: ['epic'],
          subIssues: [
            { number: 2, title: 'PAY-01: One', state: 'CLOSED' },
            { number: 3, title: 'PAY-02: Two', state: 'OPEN' },
          ],
        },
        // Someone else's issue: not a card, so Auto leaves it in the backlog.
        { number: 3, title: 'PAY-02: Two', labels: [], author: 'someone' },
        { number: 4, title: 'Payouts', labels: ['feature'], body: 'Journey: x.\nStories: #3' },
      ],
      config: { project: { owner: 'me', number: 9 } },
      gh: { project },
    },
  );
  t.after(f.close);
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => ['PVTI_I_1', 'PVTI_I_4'].every((k) => f.ghState().project.items[k]?.Status), 15000);
  await f.api('POST', '/api/auto', { on: false });
  const items = f.ghState().project.items;
  assert.equal(items.PVTI_I_1.Status, 'In progress', 'the epic: one story closed');
  assert.equal(items.PVTI_I_4.Status, 'Backlog', 'the feature: its story not started');
  assert.equal(items.PVTI_I_1.Iteration, undefined);
});

// SYNC-04: cards that stop outside the pipeline's own stops still show on GitHub.
test('an issue closed while its card is in flight pauses the card, says so once, and reopening clears it', async (t) => {
  const q = {
    status: 'questions',
    summary: '?',
    impact: 'medium',
    questions: [{ type: 'scope', text: 'Which order?', options: ['title', 'date'], recommended: 0 }],
  };
  const f = await factory({ planner: [q] });
  t.after(f.close);
  await f.run();
  await f.stopped('plan questions');
  f.setGh((s) => (s.issues[0].closed = true));
  await f.api('POST', '/api/auto', { on: true });
  const c = await f.until((x) => x.paused && !x.waiting);
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(c.stage, 'plan');
  const onBoard = async () => (await f.api('GET', '/api/board')).cards.some((x) => x.number === 1);
  assert.equal(await onBoard(), false, 'a closed issue with no PR leaves the board');
  await f.eventually(() => f.comments().some((b) => b.startsWith('Factory · paused: the issue was closed')));
  await f.eventually(() => !f.ghState().issues[0].labels.includes('factory:needs-human'));
  assert.equal(f.comments().filter((b) => b.startsWith('Factory · paused')).length, 1);
  // Reopened: the card stays paused for the owner to run, and a later close would say so again.
  f.setGh((s) => (s.issues[0].closed = false));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () => /reopened/.test(JSON.stringify(await f.api('GET', '/api/activity'))));
  await f.api('POST', '/api/auto', { on: false });
  assert.equal((await f.card()).paused, true);
  assert.equal(await onBoard(), true, 'reopened, it is back on the board');
});

// Saolora AIS-08: the owner answered "cancelled here" and closed the issue; the Planner the answer started went on,
// and its stop put the needs-you label back on the closed issue.
test('an agent at work when its issue closes is stopped, asks nothing, and Run does not start it again', async (t) => {
  const f = await factory({ planner: [{ status: 'blocked', summary: '?', hang: true, questions: [] }] });
  t.after(f.close);
  await f.run();
  await f.eventually(async () => (await f.card()).working);
  f.setGh((s) => (s.issues[0].closed = true));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.comments().some((b) => b.startsWith('Factory · paused: the issue was closed')));
  await f.eventually(async () => !(await f.card()).working);
  await f.api('POST', '/api/auto', { on: false });
  const c = await f.card();
  assert.equal(c.waiting, null, 'no stop on a closed issue');
  assert.ok(!f.comments().some((b) => b.startsWith('Factory · needs you')));
  assert.ok(!f.ghState().issues[0].labels.includes('factory:needs-human'));
  await f.run();
  assert.equal(f.sessions().filter((s) => s.agent === 'planner').length, 1, 'Run starts no agent for a closed issue');
});

test('a card that stops on an error comments once with the needs-you label, and Run takes the label off', async (t) => {
  const f = await factory({ planner: [] }); // no answer scripted: the planner's session fails
  t.after(f.close);
  await f.run();
  await f.eventually(async () => !!(await f.card()).error);
  await f.eventually(() => f.comments().some((b) => b.startsWith('Factory · stopped on an error')));
  assert.match(f.comments().at(-1), /no scripted answer left for the planner/);
  await f.eventually(() => f.ghState().issues[0].labels.includes('factory:needs-human'));
  f.setGh(() => {});
  // Run again (it fails again): the label comes off at the start, and the second error comments once more.
  await f.run();
  await f.eventually(() => f.comments().filter((b) => b.startsWith('Factory · stopped on an error')).length === 2);
  const off = f.ghCalls().filter((a) => a.includes('--remove-label') && a.includes('factory:needs-human'));
  assert.ok(off.length >= 1, 'the label came off when it ran again');
});

test('a stopped card takes the Project’s Waiting status when it has one; a closed issue shows Done', () => {
  const { project } = checkProject({ owner: 'me', number: 9 });
  assert.equal(project.status.Waiting, 'Blocked');
  const card = { number: 1, column: 'Plan', code: '', title: 'x' };
  assert.equal(valuesFor({ ...card, waiting: true }, project).Status, 'Blocked');
  assert.equal(valuesFor(card, project).Status, 'Ready');
  const { project: noWait } = checkProject({ owner: 'me', number: 9, status: { Waiting: 'On hold' } });
  assert.equal(valuesFor({ ...card, waiting: true }, noWait).Status, 'On hold');
  assert.deepEqual(checkProject({ owner: 'me', number: 9, status: { Nope: 'x' } }).errors, {
    'status.Nope': 'Not a station: use Inbox, Plan, Build, Review, Verify, Merge, Done, Waiting.',
  });
});

// SYNC-05: the labels the factory adds exist before it adds them (gh refuses a label the repo lacks).
const { LABELS } = await import('../dist/github.js').catch(() => ({ LABELS: null }));
test('the factory creates every label it uses at start, triage’s included', async (t) => {
  const f = await factory({});
  t.after(f.close);
  const made = f
    .ghCalls()
    .filter((a) => a[0] === 'label' && a[1] === 'create')
    .map((a) => a[2]);
  for (const name of [
    'P0',
    'P3',
    'size:XS',
    'size:XL',
    'type:feature',
    'type:bug',
    'rolled-back',
    'factory:needs-human',
  ])
    assert.ok(made.includes(name), `${name} is created`);
  if (LABELS) assert.equal(new Set(LABELS.map((l) => l[0])).size, LABELS.length, 'no label twice');
});
