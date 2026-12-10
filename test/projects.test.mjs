// OPS-06: the board mirrored to a GitHub Project, one way: Status follows the station, text fields follow the card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STATUS, checkProject, mirrorChanges, valuesFor } from '../dist/mirror.js';
import { factory } from './fakes/factory.mjs';

test('the project setting is checked; the template’s Status options are the default', () => {
  assert.deepEqual(checkProject(undefined), { errors: {}, project: null });
  assert.deepEqual(checkProject({ owner: 'me', number: 0, status: { Shipping: 'Done' } }).errors, {
    number: 'The Project’s number, from its address (…/projects/9).',
    'status.Shipping': 'Not a station: use Inbox, Plan, Build, Review, Verify, Merge, Done.',
  });
  const { project } = checkProject({ owner: 'me', number: 7, status: { Verify: 'QA' }, fields: { Story: '{code}' } });
  assert.deepEqual(project.status, { ...DEFAULT_STATUS, Verify: 'QA' });
  const card = { number: 5, column: 'Verify', code: 'BOOK-02', title: 'Checkout', pr: 12 };
  assert.deepEqual(valuesFor(card, project), { Status: 'QA', Story: 'BOOK-02' });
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
