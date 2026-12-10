// The CI fix loop (DLV-05, src/cifix.ts): a handed-over PR that fails a required check or conflicts with the base goes
// back to the Builder for a fix round, counted toward maxFixRounds, and the Reviewer reviews only the new commits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciKey, ciProblems } from '../dist/cifix.js';
import { factory } from './fakes/factory.mjs';

const pr = (checks, extra = {}) => ({ state: 'OPEN', additions: 1, deletions: 0, changedFiles: 1, checks, ...extra });

test('failing required checks and a conflict are the problems; the rest are not', () => {
  const p = pr([
    { name: 'check', conclusion: 'SUCCESS' },
    { name: 'e2e', conclusion: 'FAILURE', detailsUrl: 'https://ci/1' },
    { name: 'lint', conclusion: 'TIMED_OUT' },
    { context: 'deploy/preview', state: 'ERROR', targetUrl: 'https://ci/2' },
    { name: 'slow', conclusion: null, status: 'IN_PROGRESS' },
  ]);
  const all = ciProblems(p, undefined, 'main');
  assert.equal(all.length, 3);
  assert.match(all[0], /^CI check `e2e` failed \(https:\/\/ci\/1\)/);
  assert.match(all[2], /^CI check `deploy\/preview` failed \(https:\/\/ci\/2\)/);
  assert.deepEqual(
    ciProblems(p, ['e2e', 'check'], 'main').map((x) => x.split(' failed')[0]),
    ['CI check `e2e`'],
  );
  const conflict = ciProblems(pr([], { mergeable: 'CONFLICTING' }), undefined, 'develop');
  assert.deepEqual(conflict, [
    'The branch conflicts with develop: merge origin/develop into it, resolve the conflicts, and run the verify commands.',
  ]);
  assert.deepEqual(ciProblems(pr([], { mergeable: 'UNKNOWN' }), undefined, 'main'), []);
  assert.notEqual(ciKey({ ...p, head: 'a' }, all), ciKey({ ...p, head: 'b' }, all));
});

const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
const script = {
  planner: [{ status: 'ready', summary: 'Sort by title.', impact: 'low' }],
  builder: [
    { status: 'built', summary: 'Built it.', pr: 7 },
    { status: 'fixed', summary: 'Fixed the e2e test.' },
  ],
  reviewer: [
    { status: 'clean', summary: 'No blockers.' },
    { status: 'clean', summary: 'The fix is fine.' },
  ],
  verifier: [pass, pass],
};

async function handedOver(t, opts = {}) {
  const f = await factory(script, opts);
  t.after(f.close);
  await f.run();
  await f.until('merge');
  return f;
}

test('a red required check sends the handed-over card back, once per head, and the review covers only the fix', async (t) => {
  const f = await handedOver(t, { config: { requiredChecks: ['e2e'] } });
  // A check that isn't required fails: nothing happens.
  f.setGh((s) => {
    s.prs[7].head = 'h2';
    s.prs[7].checks = [{ name: 'lint', conclusion: 'FAILURE' }];
  });
  await f.api('POST', '/api/auto', { on: true });
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1);
  // The required one fails on head h2: a fix round, then review of h2..HEAD, verify and hand-off again.
  f.setGh((s) => (s.prs[7].checks = [{ name: 'e2e', conclusion: 'FAILURE', detailsUrl: 'https://ci/run/9' }]));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.sessions().filter((s) => s.agent === 'verifier').length === 2, 20000);
  const c = await f.until('merge');
  await f.api('POST', '/api/auto', { on: false });
  const builders = f.sessions().filter((s) => s.agent === 'builder');
  assert.equal(builders.length, 2);
  assert.match(builders[1].prompt, /Job: fix\.\n\n- C1: CI check `e2e` failed \(https:\/\/ci\/run\/9\)/);
  const reviewers = f.sessions().filter((s) => s.agent === 'reviewer');
  assert.doesNotMatch(reviewers[0].prompt, /Review only/);
  assert.match(reviewers[1].prompt, /Review only the commits since h2 \(`git diff h2\.\.HEAD`\)/);
  assert.equal(c.fixRounds, 1);
  // Still red on the same head: no second round.
  await f.api('POST', '/api/auto', { on: true });
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 2);
});

test('a conflict with the base is a fix round too, and the fix rounds cap still holds', async (t) => {
  const f = await handedOver(t, { config: { maxFixRounds: 0 } });
  f.setGh((s) => (s.prs[7].mergeable = 'CONFLICTING'));
  await f.api('POST', '/api/auto', { on: true });
  const c = await f.stopped('stuck after 0 fix rounds');
  await f.api('POST', '/api/auto', { on: false });
  assert.match(c.waiting.questions[0].text, /The branch conflicts with main: merge origin\/main/);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1);
  assert.equal(c.stage, 'review', 'answered like any other review fix');
});
