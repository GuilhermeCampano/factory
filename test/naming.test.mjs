// Branch names (DLV-02, src/naming.ts): factory.json's `branch` template names a card's branch from its issue type and
// story code, as Saolora does (`feature/pay-01-payout-list`, `bugfix/…`, `task/…`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { DEFAULT_BRANCH, branchName, branchType, changeName, templateProblem } from '../dist/naming.js';
import { configProblems } from '../dist/settings.js';
import { factory } from './fakes/factory.mjs';

const SAOLORA = '{type}/{code}-{slug}';
const story = { n: 12, title: 'Payout list', code: 'PAY-01', labels: ['type:feature'] };

test('the issue type picks the prefix', () => {
  assert.equal(branchType(['type:bug']), 'bugfix');
  assert.equal(branchType(['type: chore']), 'task');
  assert.equal(branchType(['type/docs']), 'task');
  assert.equal(branchType(['type:feature']), 'feature');
  assert.equal(branchType([]), 'feature');
});

test('Saolora’s template: type, story code and slug', () => {
  assert.equal(branchName(SAOLORA, story), 'feature/pay-01-payout-list');
  assert.equal(branchName(SAOLORA, { ...story, labels: ['type:bug'] }), 'bugfix/pay-01-payout-list');
  assert.equal(
    branchName(SAOLORA, { n: 9, title: 'CI cache: 2× faster!', code: '', labels: ['type:chore'] }),
    'task/issue-9-ci-cache-2-faster',
  );
  assert.equal(branchName(DEFAULT_BRANCH, story), 'feature/pay-01-payout-list');
  assert.equal(branchName(DEFAULT_BRANCH, { ...story, code: '' }), 'feature/issue-12-payout-list');
  assert.equal(branchName('{type}/{n}', { ...story, title: '' }), 'feature/12');
});

test('the change name leads with the story code, or issue-<n> without one', () => {
  // Saolora's AIS-01 got docs/specs/issue-452-….md: the spec now reads as the story it is.
  assert.equal(changeName(452, 'Sentence in lookup', 'AIS-01'), 'ais-01-sentence-in-lookup');
  assert.equal(changeName(9, 'CI cache: 2× faster!'), 'issue-9-ci-cache-2-faster');
  assert.equal(changeName(9, '', ''), 'issue-9');
  assert.equal(changeName(9, 'x', 'A_B'), 'a-b-x');
});

test('names stay ones git accepts', () => {
  assert.equal(branchName('{type}//{code}..{slug}.lock', story), 'feature/pay-01.payout-list-lock');
  assert.equal(branchName('-{code}-/{slug}-', { ...story, title: '' }), 'pay-01');
  assert.equal(branchName('fix/{code}', { ...story, code: 'A_B' }), 'fix/a_b');
});

test('a template must name each card apart and use known placeholders', () => {
  assert.equal(templateProblem(SAOLORA), '');
  assert.match(templateProblem('{type}/{slug}'), /use \{n\}, \{code\} or \{change\}/);
  assert.match(templateProblem('{type}/{story}-{n}'), /Unknown placeholder \{story\}/);
  assert.equal(branchName('{type}/{slug}', story), 'feature/pay-01-payout-list', 'a bad template falls back');
  assert.deepEqual(configProblems({ repo: 'me/app', branch: SAOLORA }), []);
  assert.match(configProblems({ repo: 'me/app', branch: '{type}/{slug}' })[0], /branch: Name each card apart/);
});

test('a card started with the template gets its branch, and its worktree is on it', async (t) => {
  const f = await factory(
    { planner: [{ status: 'questions', summary: 'Unclear.', questions: [{ text: 'Which?', options: ['a'] }] }] },
    {
      config: { branch: SAOLORA },
      issues: [{ number: 1, title: 'PAY-01: Payout list', labels: ['type:bug'] }],
    },
  );
  t.after(f.close);
  await f.run(1);
  const c = await f.stopped('plan questions');
  assert.equal(c.branch, 'bugfix/pay-01-payout-list');
  const wt = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1].worktree;
  assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: wt }).toString().trim(), c.branch);
});
