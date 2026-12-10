// OPS-06: the board mirrored to a GitHub Project, one way: Status follows the station, text fields follow the card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_STATUS,
  checkProject,
  fightingWorkflows,
  iterationAt,
  iterationFor,
  mirrorChanges,
  valuesFor,
} from '../dist/mirror.js';
import { factory } from './fakes/factory.mjs';

test('the project setting is checked; the template’s Status options are the default', () => {
  assert.deepEqual(checkProject(undefined), { errors: {}, project: null });
  assert.deepEqual(checkProject({ owner: 'me', number: 0, status: { Shipping: 'Done' } }).errors, {
    number: 'The Project’s number, from its address (…/projects/9).',
    'status.Shipping': 'Not a station: use Inbox, Plan, Build, Review, Verify, Merge, Done, Waiting.',
  });
  const { project } = checkProject({ owner: 'me', number: 7, status: { Verify: 'QA' }, fields: { Story: '{code}' } });
  assert.deepEqual(project.status, { ...DEFAULT_STATUS, Verify: 'QA' });
  const card = { number: 5, column: 'Verify', code: 'BOOK-02', title: 'Checkout', pr: 12 };
  assert.deepEqual(valuesFor(card, project), { Status: 'QA', Priority: '', Size: '', Story: 'BOOK-02' });
  // Only what changed since the last write is written again.
  const [first] = mirrorChanges([card], {}, project);
  assert.deepEqual(mirrorChanges([card], { 5: first.key }, project), []);
  assert.equal(mirrorChanges([{ ...card, column: 'Merge' }], { 5: first.key }, project).length, 1);
});

const fields = [
  {
    id: 'F_status',
    name: 'Status',
    options: ['Backlog', 'Ready', 'In progress', 'In review', 'Done'].map((name, i) => ({ id: `o${i}`, name })),
  },
  { id: 'F_story', name: 'Story' },
  { id: 'F_title', name: 'Title' },
];

test('each read moves the Project: items are added once, Status and Story follow the card', async (t) => {
  const issues = [
    { number: 1, title: 'BOOK-01: Catalogue', labels: [] },
    { number: 2, title: 'BOOK-02: Checkout', labels: [] },
  ];
  const card = {
    number: 2,
    title: 'Checkout',
    code: 'BOOK-02',
    url: 'https://github.com/me/app/issues/2',
    change: 'issue-2',
    branch: 'feature/issue-2',
    worktree: '/nowhere',
    stage: 'review',
    sessions: {},
    timeline: [],
    fixRounds: 0,
    cost: 0,
    pr: 12,
    waiting: { title: 'review questions', kind: 'questions', questions: [], at: '2026-01-01T00:00:00Z', lines: [] },
  };
  const f = await factory(
    {},
    {
      issues,
      cards: { 2: card },
      config: { project: { owner: 'me', number: 9, fields: { Story: '{code}' } } },
      gh: { project: { owner: 'me', number: 9, id: 'PVT_9', fields, items: {} } },
    },
  );
  t.after(f.close);
  await f.api('POST', '/api/refresh');
  await f.eventually(() => {
    const it = Object.values(f.ghState().project.items);
    return it.length === 2 && it.every((x) => x.Status && x.Story);
  }, 10000);
  const items = f.ghState().project.items;
  assert.deepEqual(items.PVTI_I_1, { content: 'I_1', Status: 'Backlog', Story: 'BOOK-01' });
  assert.deepEqual(items.PVTI_I_2, { content: 'I_2', Status: 'In review', Story: 'BOOK-02' });
  // Nothing changed: the next read writes nothing.
  const before = f.ghCalls().filter((c) => c.join(' ').includes('updateProjectV2ItemFieldValue')).length;
  await f.api('POST', '/api/refresh');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(f.ghCalls().filter((c) => c.join(' ').includes('updateProjectV2ItemFieldValue')).length, before);
  // A merged PR moves the card to Done; the Project follows, on the same item.
  f.setGh((s) => {
    s.prs[12] = { state: 'MERGED', body: '' };
  });
  // A tick (Auto on) moves the merged card; the mirror follows after it.
  await f.api('POST', '/api/auto', { on: true });
  await f.until('done', 2);
  await f.api('POST', '/api/auto', { on: false });
  await f.eventually(() => f.ghState().project.items.PVTI_I_2.Status === 'Done', 10000);
  assert.equal(f.ghCalls().filter((c) => c.join(' ').includes('addProjectV2ItemById')).length, 2);
});

test('a Project that lacks an option is reported once, and nothing else breaks', async (t) => {
  const f = await factory(
    {},
    {
      config: { project: { owner: 'me', number: 9, status: { Inbox: 'Icebox' } } },
      gh: { project: { owner: 'me', number: 9, id: 'PVT_9', fields, items: {} } },
    },
  );
  t.after(f.close);
  await f.api('POST', '/api/refresh');
  await f.api('POST', '/api/refresh');
  await f.eventually(async () => (await f.api('GET', '/api/activity?kind=error')).length > 0, 10000);
  await new Promise((r) => setTimeout(r, 500));
  const errs = (await f.api('GET', '/api/activity?kind=error')).map((a) => a.text);
  assert.deepEqual(errs, [
    "Couldn't update the GitHub Project: Status has no option Icebox: it has Backlog, Ready, In progress, In review, Done.",
  ]);
  assert.equal((await f.api('GET', '/api/board')).cards.length, 1);
});

// Iterations as GitHub gives them: two weeks each, from a Monday.
const sprint = (n, start) => ({ id: `it${n}`, title: `Iteration ${n}`, startDate: start, duration: 14 });
const iterations = [sprint(1, '2026-11-16'), sprint(2, '2026-11-30'), sprint(3, '2026-12-14')];
const day = (d) => Date.parse(`${d}T12:00:00Z`);

test('iteration and ratings settings: on by default, off with false, refused when malformed', () => {
  const base = { owner: 'me', number: 9 };
  const { project } = checkProject(base);
  assert.deepEqual(project.iteration, { field: 'Iteration', from: 'Plan', explicit: false });
  assert.deepEqual(project.ratings, { Priority: '{priority}', Size: '{size}' });
  const off = checkProject({ ...base, iteration: false, ratings: false }).project;
  assert.equal(off.iteration, null);
  assert.deepEqual(off.ratings, {});
  const own = checkProject({ ...base, iteration: { field: 'Sprint', from: 'Inbox' }, fields: { Priority: 'P1' } });
  assert.deepEqual(own.project.iteration, { field: 'Sprint', from: 'Inbox', explicit: true });
  // A field the owner fills with their own template is not a rating.
  assert.deepEqual(own.project.ratings, { Size: '{size}' });
  assert.deepEqual(checkProject({ ...base, iteration: { from: 'Later' }, ratings: 'yes' }).errors, {
    'iteration.from': 'Not a station: use Inbox, Plan, Build, Review, Verify, Merge, Done.',
    ratings: 'true or false.',
  });
  assert.deepEqual(checkProject({ ...base, iteration: 'current' }).errors, {
    iteration: 'false, or { "field": "Iteration", "from": "Plan" }.',
  });
});

test('the iteration a moment falls in: its first day counts, the day after its last does not', () => {
  assert.equal(iterationAt(iterations, Date.parse('2026-11-30T00:00:00Z')).id, 'it2');
  assert.equal(iterationAt(iterations, Date.parse('2026-11-29T23:59:59Z')).id, 'it1');
  assert.equal(iterationAt(iterations, day('2026-12-27')).id, 'it3');
  assert.equal(iterationAt(iterations, Date.parse('2026-12-28T00:00:00Z')), null);
  assert.equal(iterationAt(iterations, day('2026-11-01')), null);
  assert.equal(iterationAt([], day('2026-12-01')), null);
});

test('a card gets an iteration from its `from` station: in flight the current one, done the one it ended in', () => {
  const it = { field: 'Iteration', from: 'Plan', explicit: false };
  const now = day('2026-12-10');
  const card = (column, extra = {}) => ({ number: 1, column, code: '', title: 'x', ...extra });
  assert.equal(iterationFor(card('Inbox'), it, iterations, now), null);
  for (const col of ['Plan', 'Build', 'Review', 'Verify', 'Merge'])
    assert.equal(iterationFor(card(col), it, iterations, now).id, 'it2');
  // In flight across the end of an iteration: it moves on with the board.
  assert.equal(iterationFor(card('Build'), it, iterations, day('2026-12-15')).id, 'it3');
  // Done keeps the iteration it was finished in, even once that one is over.
  assert.equal(iterationFor(card('Done', { doneAt: day('2026-11-20') }), it, iterations, now).id, 'it1');
  assert.equal(iterationFor(card('Done'), it, iterations, now).id, 'it2');
  assert.equal(iterationFor(card('Inbox'), { ...it, from: 'Inbox' }, iterations, now).id, 'it2');
  // Values: the iteration's id, and '' (never written) before `from` or outside every iteration.
  const { project } = checkProject({ owner: 'me', number: 9 });
  const ready = card('Plan', { priority: 'P1', size: 'M' });
  assert.deepEqual(valuesFor(ready, project, iterations, now), {
    Status: 'Ready',
    Priority: 'P1',
    Size: 'M',
    Iteration: 'it2',
  });
  assert.equal(valuesFor(card('Inbox'), project, iterations, now).Iteration, '');
  assert.equal('Iteration' in valuesFor(ready, project, null, now), false, 'no iteration field: nothing to write');
  // The iteration ending is a change: a card in flight is written again into the next one.
  const [first] = mirrorChanges([ready], {}, project, iterations, now);
  assert.deepEqual(mirrorChanges([ready], { 1: first.key }, project, iterations, day('2026-12-12')), []);
  assert.equal(mirrorChanges([ready], { 1: first.key }, project, iterations, day('2026-12-15')).length, 1);
});

const iterationField = (today) => ({
  id: 'F_iter',
  name: 'Iteration',
  configuration: {
    // GitHub lists the running and coming ones apart from the finished ones.
    iterations: iterations.filter((i) => Date.parse(i.startDate) + 14 * 86400e3 > today),
    completedIterations: iterations.filter((i) => Date.parse(i.startDate) + 14 * 86400e3 <= today),
  },
});
const template = () => [
  ...fields,
  { id: 'F_prio', name: 'Priority', options: ['P0', 'P1', 'P2'].map((name, i) => ({ id: `p${i}`, name })) },
  { id: 'F_size', name: 'Size', options: ['XS', 'S', 'M', 'L', 'XL'].map((name, i) => ({ id: `s${i}`, name })) },
  iterationField(Date.now()),
];

test('the current iteration, Priority and Size follow the card; a missing option is left alone, not reported', async (t) => {
  // Iterations around today, so the factory's own clock picks the running one.
  const monday = new Date(Date.now() - 3 * 86400e3).toISOString().slice(0, 10);
  const running = { id: 'itNow', title: 'Iteration now', startDate: monday, duration: 14 };
  const fieldsNow = template().map((f) =>
    f.configuration ? { ...f, configuration: { iterations: [running], completedIterations: [] } } : f,
  );
  const issues = [
    { number: 1, title: 'Inbox story', labels: ['P1', 'size:S'] },
    { number: 2, title: 'Planned story', labels: ['P3', 'size:L'] },
  ];
  const card = {
    number: 2,
    title: 'Planned story',
    code: '',
    url: 'https://github.com/me/app/issues/2',
    change: 'issue-2',
    branch: 'feature/issue-2',
    worktree: '/nowhere',
    stage: 'plan',
    sessions: {},
    timeline: [],
    fixRounds: 0,
    cost: 0,
    waiting: { title: 'plan questions', kind: 'questions', questions: [], at: '2026-01-01T00:00:00Z', lines: [] },
  };
  const f = await factory(
    {},
    {
      issues,
      cards: { 2: card },
      config: { project: { owner: 'me', number: 9 } },
      gh: { project: { owner: 'me', number: 9, id: 'PVT_9', fields: fieldsNow, items: {} } },
    },
  );
  t.after(f.close);
  await f.api('POST', '/api/refresh');
  await f.eventually(() => {
    const it = f.ghState().project.items;
    return it.PVTI_I_1?.Status && it.PVTI_I_2?.Iteration;
  }, 10000);
  const items = f.ghState().project.items;
  // The Inbox card is in the backlog: no iteration yet. The planned one is in the running iteration.
  assert.deepEqual(items.PVTI_I_1, { content: 'I_1', Status: 'Backlog', Priority: 'P1', Size: 'S' });
  // The template has no P3: Priority is left empty, and nothing is reported.
  assert.deepEqual(items.PVTI_I_2, { content: 'I_2', Status: 'Ready', Size: 'L', Iteration: 'Iteration now' });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await f.api('GET', '/api/activity?kind=error'), []);
  // SYNC-05: a size label taken off clears the Size the mirror wrote; Priority stays.
  f.setGh((s) => (s.issues[0].labels = ['P1']));
  await f.api('POST', '/api/refresh');
  await f.eventually(() => !('Size' in f.ghState().project.items.PVTI_I_1), 10000);
  assert.equal(f.ghState().project.items.PVTI_I_1.Priority, 'P1');
});

test('an iteration field named in factory.json must exist; the default one is quietly skipped', async (t) => {
  const f = await factory(
    {},
    {
      config: { project: { owner: 'me', number: 9, iteration: { field: 'Sprint' } } },
      gh: { project: { owner: 'me', number: 9, id: 'PVT_9', fields: template(), items: {} } },
    },
  );
  t.after(f.close);
  await f.api('POST', '/api/refresh');
  await f.eventually(async () => (await f.api('GET', '/api/activity?kind=error')).length > 0, 10000);
  assert.deepEqual(
    (await f.api('GET', '/api/activity?kind=error')).map((a) => a.text),
    ["Couldn't update the GitHub Project: The Project has no iteration field named Sprint."],
  );
});

test('the Project’s own Status workflows are named once in Activity while they are on', async (t) => {
  assert.deepEqual(
    fightingWorkflows([
      { name: 'Item added to project', enabled: true },
      { name: 'Item closed', enabled: true },
      { name: 'Pull request merged', enabled: false },
      { name: 'Pull request linked to issue', enabled: true },
      { name: 'Auto-archive items', enabled: true },
    ]),
    ['Item closed', 'Pull request linked to issue'],
  );
  const workflows = [
    { name: 'Item closed', enabled: true },
    { name: 'Pull request linked to issue', enabled: true },
    { name: 'Auto-add to project', enabled: true },
  ];
  const f = await factory(
    {},
    {
      config: { project: { owner: 'me', number: 9 } },
      gh: { project: { owner: 'me', number: 9, id: 'PVT_9', fields, items: {}, workflows } },
    },
  );
  t.after(f.close);
  await f.api('POST', '/api/refresh');
  await f.api('POST', '/api/refresh');
  await f.eventually(() => f.ghState().project.items.PVTI_I_1?.Status === 'Backlog', 10000);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(
    (await f.api('GET', '/api/activity?kind=error')).map((a) => a.text),
    [
      'GitHub Project me/9: turn off its workflows that set Status (Item closed, Pull request linked to issue). The board sets Status, and they move items back.',
    ],
  );
});
