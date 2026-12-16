// The PR description (src/prbody.ts): sections only when they apply, numbers computed, old answers still render.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRows, checksSection, cleanPrBody, prBody, putSection, qaSection, touchedRules } from '../dist/prbody.js';

const minimal = { does: 'Sorts the list by date.' };
const full = {
  does: 'Sorts the list by date.',
  major: ['`api/list.py`: new `sort` parameter'],
  minor: ['copy in `en.ts`'],
  risk: {
    touches: ['API contract'],
    harm: 'No lock-out; no data written.',
    rollout: 'API first.',
    rollback: 'Revert.',
  },
  verified: [{ command: 'npm test', result: '312 passed' }],
  decision: 'A query parameter, not a new route.',
  outOfScope: ['Sorting by title (#12)'],
  lookClosely: [{ where: 'api/list.py:40', why: 'the default order' }],
  beforeAfter: 'GET /list?sort=date -> 200',
  tryByHand: ['Open the list', 'Pick Date'],
  config: ['`LIST_SORT_DEFAULT` (default `date`)'],
  leftForLater: ['DW-4'],
  size: 'One PR.',
};
const headings = (b) => [...b.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

test('a minimal body has no section at all, and never an empty heading', () => {
  const b = prBody({ issue: 5, notes: minimal });
  assert.match(b, /^Closes #5\n\n\*\*What this does\.\*\* Sorts the list by date\./);
  assert.deepEqual(headings(b), []);
  assert.match(b, /Generated with \[Claude Code\]/);
  for (const m of b.matchAll(/^## .+\n\n(?=## |🤖|$)/gm)) assert.fail(`empty section: ${m[0]}`);
});

test('every optional section appears in layout order when it applies', () => {
  const cases = [{ id: 'H1', text: 'sorts', result: 'for-you', proof: 'look' }];
  const b = prBody({
    issue: 5,
    notes: full,
    cases,
    reportLine: '**Evidence report:** https://x/y',
    checks: checksSection({ rows: [{ name: 'check', result: 'pass' }], local: false, sha: 'abcdef123' }),
    rules: touchedRules(['Be kind.'], [{ rule: 'be kind.', how: 'Done.' }]),
    lines: 520,
  });
  assert.deepEqual(headings(b), [
    'Changes',
    'Risk and rollout',
    'Checks',
    'QA matrix',
    'Look closely here',
    'Before and after',
    'Decision and trade-off',
    'Out of scope',
    'Try it by hand',
    'Config, data and migrations',
    'Left for later',
    'Size',
    'Repo rules',
  ]);
  assert.match(b, /\*\*Major\*\*\n\n- `api\/list.py`/);
  assert.match(b, /\*\*Needs you:\*\*\n\n- H1: sorts/);
  assert.match(b, /520 lines changed\. One PR\./);
});

test('"try it by hand" needs a case for you, and look-closely falls back to the open findings', () => {
  const none = prBody({ issue: 1, notes: { ...minimal, tryByHand: ['Open it'] }, cases: [] });
  assert.doesNotMatch(none, /Try it by hand/);
  const b = prBody({
    issue: 1,
    notes: minimal,
    openFindings: [{ text: 'no bound', where: 'a.ts:3' }, { text: 'vague' }],
  });
  assert.match(b, /## Look closely here\n\n- `a\.ts:3`: no bound\n/);
  assert.doesNotMatch(b, /vague/);
});

test('the QA score is counted from the cases, not typed; non-pass cases are listed, passes collapse by group', () => {
  const pass = (n, group) =>
    Array.from({ length: n }, (_, i) => ({ id: `${group}${i}`, text: 't', result: 'pass', group }));
  const cases = [
    ...pass(6, 'sort'),
    ...pass(4, 'filter'),
    { id: 'P1', text: 'half', result: 'partial', gap: 'no e2e', proof: 'unit only' },
    { id: 'F1', text: 'broken', result: 'fail', proof: 'threw 500' },
    { id: 'M1', text: 'by eye', result: 'manual', proof: 'look' },
  ];
  const s = qaSection(cases, '**Evidence report:** u');
  assert.match(s, /\*\*10 pass · 1 partial · 1 for you · 1 fail of 13\*\*/);
  assert.match(s, /\| P1 \| half \| partial \| no e2e \|/);
  assert.match(s, /\| F1 \| broken \| fail \| threw 500 \|/);
  assert.match(s, /\| M1 \| by eye \| for you \| look \|/);
  assert.doesNotMatch(s, /sort0/);
  assert.match(s, /Passing: sort \(6\), filter \(4\)\./);
  assert.match(s, /\*\*Evidence report:\*\* u$/);
});

test('8 cases or fewer: one line each; no cases: no section', () => {
  const s = qaSection(
    [
      { id: 'H1', text: 'a', result: 'pass' },
      { id: 'H2', text: 'b', result: 'pass' },
    ],
    '',
  );
  assert.match(s, /\| H1 \| a \| pass \|/);
  assert.equal(qaSection([], 'x'), '');
});

test('the checks table comes from the statuses: the newest of each, where it ran, the commit', () => {
  const checks = [
    { context: 'check', state: 'FAILURE', createdAt: '2026-12-01T10:00:00Z' },
    { context: 'check', state: 'SUCCESS', createdAt: '2026-12-01T11:00:00Z' },
    { context: 'api', state: 'FAILURE', createdAt: '2026-12-01T11:00:00Z' },
    { name: 'actions-job', conclusion: 'SKIPPED' },
    { context: 'e2e', state: 'PENDING' },
  ];
  const rows = checkRows(checks, true);
  assert.deepEqual(
    rows.map((r) => [r.name, r.result]),
    [
      ['check', 'pass'],
      ['api', 'fail'],
      ['e2e', 'pending'],
    ],
    'local CI counts commit statuses only',
  );
  const t = checksSection({ rows: rows.slice(0, 2), sha: '1234567890', local: true });
  assert.match(t, /commit `1234567`/);
  assert.match(t, /\| check \| pass \| local \|/);
  assert.match(checksSection({ rows: checkRows(checks, false).slice(0, 1), local: false }), /\| CI \|$/m);
  assert.equal(checksSection({ rows: [], local: false }), '', 'nothing to show, no section');
});

test('repo rules: only those the Builder spoke to, n/a ones on one line', () => {
  const s = touchedRules(
    ['A.', 'B.', 'C.', 'D.'],
    [
      { rule: 'A.', how: 'Done at both widths.' },
      { rule: 'B.', how: 'n/a' },
      { rule: 'C.', how: 'N/A, no strings' },
    ],
  );
  assert.match(s, /- \*\*A\.\*\* Done at both widths\./);
  assert.match(s, /- n\/a: B\.; C\./);
  assert.doesNotMatch(s, /D\.|did not say/);
  assert.equal(touchedRules(['A.'], []), '');
});

test('putSection replaces in place, inserts in order, and removes on empty', () => {
  const b = prBody({ issue: 1, notes: full, cases: [{ id: 'H1', text: 'a', result: 'pass' }], reportLine: 'r' });
  const withChecks = putSection(b, 'Checks', '## Checks\n\nnew');
  const h = headings(withChecks);
  assert.ok(h.indexOf('Checks') > h.indexOf('Risk and rollout') && h.indexOf('Checks') < h.indexOf('QA matrix'));
  const again = putSection(withChecks, 'Checks', '## Checks\n\nnewer');
  assert.equal(again.match(/## Checks/g).length, 1);
  assert.match(again, /newer/);
  assert.deepEqual(headings(putSection(again, 'Checks', '')).includes('Checks'), false);
  assert.match(
    putSection('Closes #1\n\nhi\n\n🤖 Generated with [Claude Code](x)\n', 'Checks', '## Checks\n\nx'),
    /## Checks\n\nx\n\n🤖/,
  );
});

test('cleanPrBody drops what is wrong and says so; no usable does means the old body', () => {
  assert.deepEqual(cleanPrBody(undefined), { notes: null, problems: [] }, 'an old answer is not a problem');
  assert.match(cleanPrBody({ major: ['x'] }).problems[0], /no `does`/);
  const r = cleanPrBody({
    does: ' Sorts \n it. ',
    major: 'not a list',
    minor: ['  ', 'a'],
    lookClosely: [
      { where: 'a:1', why: 'x' },
      { where: 'b' },
      { where: 'c:1', why: 'y' },
      { where: 'd:1', why: 'z' },
      { where: 'e:1', why: 'w' },
    ],
    risk: {},
  });
  assert.equal(r.notes.does, 'Sorts it.');
  assert.equal(r.notes.major, undefined);
  assert.deepEqual(r.notes.minor, ['a']);
  assert.equal(r.notes.lookClosely.length, 3);
  assert.equal(r.notes.risk, undefined);
  assert.equal(r.problems.length, 3);
});

test('#237 a case only CI proves is listed under Checks, not under Needs you, and sits outside the score', () => {
  const cases = [
    { id: 'H1', text: 'sorts', result: 'pass' },
    { id: 'A2', text: 'axe scan clean', check: 'ci', result: 'ci', proof: 'the e2e check' },
    { id: 'A3', text: 'on a real phone', check: 'owner', result: 'for-you', proof: 'look' },
  ];
  const body = prBody({ issue: 1, notes: { does: 'Sorts.' }, cases, checks: '## Checks\n\n| check | result |' });
  const section = (name) => body.split(`## ${name}\n\n`)[1]?.split('\n## ')[0] ?? '';
  assert.match(section('Checks'), /These QA cases rest on the checks above: A2\./);
  assert.match(section('Risk and rollout'), /A3/);
  assert.doesNotMatch(section('Risk and rollout'), /A2/);
  assert.match(qaSection(cases, ''), /\*\*1 pass · 0 partial · 1 for you · 1 by CI · 0 fail of 3\*\*/);
});
