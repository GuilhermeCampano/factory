// The CI fix loop (DLV-05, src/cifix.ts): a handed-over PR that fails a required check or conflicts with the base goes
// back to the Builder for a fix round, counted toward maxFixRounds, and the Reviewer reviews only the new commits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciKey, ciProblems, ciState, ciTrouble, latestChecks, mergeReady, runIdOf } from '../dist/cifix.js';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { factory } from './fakes/factory.mjs';
import { carryOver } from '../dist/evidence.js';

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

test('CI passes only on proof: every check on the latest commit green, the required ones among them', () => {
  const ok = { name: 'check', conclusion: 'SUCCESS' };
  // No check has reported yet: GitHub has no passing run, so it is not passing.
  assert.equal(ciState([], undefined), 'pending');
  assert.equal(
    ciState([ok, { name: 'skip', conclusion: 'SKIPPED' }, { context: 'x', state: 'SUCCESS' }], undefined),
    'passing',
  );
  assert.equal(ciState([ok, { name: 'e2e', conclusion: null, status: 'IN_PROGRESS' }], undefined), 'pending');
  assert.equal(ciState([ok, { context: 'deploy', state: 'PENDING' }], undefined), 'pending');
  assert.equal(ciState([ok, { name: 'e2e', conclusion: 'FAILURE' }], undefined), 'failing');
  assert.equal(ciState([ok, { name: 'e2e', conclusion: 'STARTUP_FAILURE' }], undefined), 'failing');
  // Required checks: a missing one is pending, a failing other one doesn't count, all required green passes.
  assert.equal(ciState([ok], ['check', 'e2e']), 'pending');
  assert.equal(ciState([ok, { name: 'lint', conclusion: 'FAILURE' }], ['check']), 'passing');
  assert.equal(ciState([{ name: 'lint', conclusion: 'SUCCESS' }], ['check']), 'pending');
  assert.equal(ciState([ok, { name: 'e2e', conclusion: 'SUCCESS' }], ['check', 'e2e']), 'passing');
  assert.equal(ciState([ok, { name: 'e2e', conclusion: 'CANCELLED' }], ['check', 'e2e']), 'failing');
  // Yours to merge: passing and no conflict.
  assert.equal(mergeReady('passing', 'MERGEABLE'), true);
  assert.equal(mergeReady('passing', 'UNKNOWN'), true);
  assert.equal(mergeReady('passing', 'CONFLICTING'), false);
  assert.equal(mergeReady('pending', 'MERGEABLE'), false);
  assert.equal(mergeReady(undefined, undefined), false);
});

test('a run that a newer run of the same check replaced is history, cancelled or not', () => {
  const at = (m) => `2026-12-11T10:${String(m).padStart(2, '0')}:00Z`;
  const cancelled = { name: 'e2e', conclusion: 'CANCELLED', startedAt: at(1), detailsUrl: 'https://ci/old' };
  const check = { name: 'check', conclusion: 'SUCCESS', startedAt: at(1) };
  // concurrency cancelled the first run when the second started on the same commit: it reads the second.
  assert.equal(ciState([cancelled, check, { name: 'e2e', conclusion: null, startedAt: at(3) }], undefined), 'pending');
  assert.equal(
    ciState([{ name: 'e2e', conclusion: 'SUCCESS', startedAt: at(3) }, cancelled, check], undefined),
    'passing',
  );
  assert.equal(
    ciState([cancelled, check, { name: 'e2e', conclusion: 'SUCCESS', startedAt: at(3) }], ['e2e']),
    'passing',
  );
  // A run still queued has no start time yet: it is the newest.
  assert.equal(ciState([check, { name: 'e2e', conclusion: null, startedAt: null }, cancelled], undefined), 'pending');
  // An older failure that a newer green run replaced (a re-run) is history too.
  const old = { name: 'e2e', conclusion: 'FAILURE', startedAt: at(1) };
  const rerun = { name: 'e2e', conclusion: 'SUCCESS', startedAt: at(5) };
  assert.deepEqual(ciProblems(pr([rerun, old, check]), undefined, 'main'), []);
  // A newer failure still fails, whatever ran before.
  assert.equal(ciState([rerun, check, { ...old, startedAt: at(9) }], undefined), 'failing');
  // Status contexts compare by createdAt.
  assert.deepEqual(
    latestChecks([
      { context: 'deploy', state: 'ERROR', createdAt: at(1) },
      { context: 'deploy', state: 'SUCCESS', createdAt: at(2) },
    ]).map((k) => k.state),
    ['SUCCESS'],
  );
  // Cancelled with nothing newer still blocks, with its own advice: nothing replaced it.
  const alone = ciProblems(pr([cancelled, check]), undefined, 'main');
  assert.equal(ciState([cancelled, check], undefined), 'failing');
  assert.match(alone[0], /^CI check `e2e` was cancelled \(https:\/\/ci\/old\) and no newer run replaced it/);
});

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

test('#234 a conflict git can merge is merged by the factory, with no fix round and no Builder', async (t) => {
  const f = await handedOver(t, { config: { maxFixRounds: 0 } });
  f.setGh((s) => (s.prs[7].mergeable = 'CONFLICTING'));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () =>
    (await f.api('GET', '/api/activity')).some((e) => /Merged main into PR #7/.test(e.text)),
  );
  await f.api('POST', '/api/auto', { on: false });
  const c = await f.card();
  assert.equal(c.fixRounds, 0);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'only the first build');
  assert.equal(c.waiting, null);
});

test('#234 a conflict git cannot merge goes to the Builder without costing a fix round', async (t) => {
  const f = await handedOver(t, { config: { maxFixRounds: 0 } });
  // main gets its own version of the card's spec: merging it into the branch is a real add/add conflict.
  const other = path.join(path.dirname(f.origin), 'other');
  const git = (...a) => execFileSync('git', a, { cwd: other });
  execFileSync('git', ['clone', '-q', f.origin, other]);
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  fs.mkdirSync(path.join(other, 'docs/specs'), { recursive: true });
  fs.writeFileSync(path.join(other, 'docs/specs/issue-1-sort-the-list.md'), '# Another spec on main\n');
  git('add', '.');
  git('commit', '-q', '-m', 'main moved');
  git('push', '-q', 'origin', 'main');
  f.setGh((s) => (s.prs[7].mergeable = 'CONFLICTING'));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.sessions().filter((s) => s.agent === 'builder').length === 2, 20000);
  await f.api('POST', '/api/auto', { on: false });
  const c = await f.card();
  assert.equal(c.fixRounds, 0, 'with maxFixRounds 0 it still went to the Builder: a conflict is not a fix round');
  assert.match(JSON.stringify(f.sessions().at(-1)), /The branch conflicts with main/);
});

test('a handed-over PR is yours to merge, and pushed to the phone, only once CI is green on its latest commit', async (t) => {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      got.push({ title: req.headers.title, body });
      res.end('{}');
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const ntfy = `http://127.0.0.1:${server.address().port}/topic`;
  const f = await factory(script, { config: { notify: { ntfy } } });
  t.after(f.close);
  // GitHub has no run for the PR's commit yet.
  f.setGh((s) => (s.prs[7] = { state: 'OPEN', body: '', ready: false, checks: [] }));
  await f.run();
  await f.until('merge');
  // Auto on reads GitHub at once (and has nothing to fix here); off again keeps the card where it is.
  const tick = async () => {
    await f.api('POST', '/api/auto', { on: true });
    await f.api('POST', '/api/auto', { on: false });
  };
  await tick();
  let c = await f.until((x) => x.ci);
  assert.equal(c.ci, 'pending');
  assert.equal(c.ready, false, 'no check reported: not yours yet');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.length, 0, 'no "ready to merge" push while CI has not passed');
  // A check still running: still pending.
  f.setGh((s) => (s.prs[7].checks = [{ name: 'check', conclusion: null, status: 'IN_PROGRESS' }]));
  await tick();
  c = await f.until((x) => x.checks.length === 1);
  assert.deepEqual([c.ci, c.ready], ['pending', false]);
  // Green on the latest commit: yours, with one push.
  f.setGh((s) => (s.prs[7].checks = [{ name: 'check', conclusion: 'SUCCESS' }]));
  await tick();
  c = await f.until((x) => x.ready);
  assert.equal(c.ci, 'passing');
  await f.eventually(() => got.length === 1);
  assert.match(got[0].title, /ready to merge$/);
  assert.match(got[0].body, /green on CI/);
  await tick();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.length, 1, 'sent once');
});

test('#234 only a check that judged the code and failed is a fix round', () => {
  const req = ['check', 'e2e', 'api'];
  const ok = (name) => ({ name, conclusion: 'SUCCESS' });
  // One real failure among green checks: the Builder fixes it.
  assert.equal(ciTrouble(pr([ok('check'), { name: 'e2e', conclusion: 'FAILURE' }, ok('api')]), req), 'failing');
  // Cancelled or never started: infrastructure, not the code.
  assert.equal(ciTrouble(pr([ok('check'), { name: 'e2e', conclusion: 'CANCELLED' }, ok('api')]), req), 'infra');
  assert.equal(ciTrouble(pr([{ name: 'check', conclusion: 'STARTUP_FAILURE' }, ok('e2e'), ok('api')]), req), 'infra');
  // Every required check red at once (Actions refused, the local runner crashed): infrastructure.
  const allRed = pr(req.map((name) => ({ context: name, state: 'ERROR' })));
  assert.equal(ciTrouble(allRed, req, true), 'infra');
  // A real failure next to a cancelled one is still a failure.
  assert.equal(
    ciTrouble(pr([{ name: 'check', conclusion: 'FAILURE' }, { name: 'e2e', conclusion: 'CANCELLED' }, ok('api')]), req),
    'failing',
  );
  // One required check only: all red is a real failure, not an outage.
  assert.equal(ciTrouble(pr([{ name: 'check', conclusion: 'FAILURE' }]), ['check']), 'failing');
  // No failure: a conflict alone, or nothing.
  assert.equal(ciTrouble(pr(req.map(ok), { mergeable: 'CONFLICTING' }), req), 'conflict');
  assert.equal(ciTrouble(pr(req.map(ok)), req), 'none');
  assert.equal(runIdOf({ detailsUrl: 'https://github.com/o/r/actions/runs/123/job/9' }), '123');
  assert.equal(runIdOf({ context: 'check', targetUrl: 'x' }), null);
});

test('#235 after a CI-only fix, Verify gets the earlier cases and runs only what changed; the rest carry over', async (t) => {
  const two = {
    ...pass,
    cases: [
      { id: 'H1', kind: 'happy', text: 'sorted', check: 'e2e', result: 'pass', proof: 'e2e passed' },
      { id: 'E1', kind: 'edge', text: 'empty list', check: 'unit', result: 'pass', proof: 'unit passed' },
    ],
  };
  const onlyH1 = {
    ...pass,
    cases: [{ id: 'H1', kind: 'happy', text: 'sorted', check: 'e2e', result: 'pass', proof: 'again' }],
  };
  const f = await factory({ ...script, verifier: [two, onlyH1] });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  f.setGh((s) => (s.prs[7].checks = [{ name: 'e2e', conclusion: 'FAILURE', detailsUrl: 'https://ci/run/9' }]));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => f.sessions().filter((s) => s.agent === 'verifier').length === 2, 20000);
  await f.until('merge');
  await f.api('POST', '/api/auto', { on: false });
  const [first, second] = f.sessions().filter((s) => s.agent === 'verifier');
  assert.doesNotMatch(first.prompt, /follows a fix made only for CI/);
  assert.match(second.prompt, /This Verify follows a fix made only for CI\. Every case below passed on [0-9a-f]{7}/);
  assert.match(second.prompt, /- E1 \(unit\): empty list/);
  const ev = JSON.parse(fs.readFileSync(path.join(f.proj, '.factory/evidence/1/evidence.json'), 'utf8'));
  assert.deepEqual(
    ev.cases.map((k) => [k.id, k.proof, !!k.carriedFrom]),
    [
      ['H1', 'again', false],
      ['E1', 'unit passed', true],
    ],
  );
});

test('#235 carryOver keeps the earlier order, replaces what ran again, and keeps the first commit a case was proven on', () => {
  const earlier = [
    { id: 'H1', proof: 'a' },
    { id: 'E1', proof: 'b' },
    { id: 'A1', proof: 'c', carriedFrom: 'oldsha1' },
  ];
  assert.deepEqual(carryOver(earlier, [{ id: 'E1', proof: 'new' }], 'abc1234'), [
    { id: 'H1', proof: 'a', carriedFrom: 'abc1234' },
    { id: 'E1', proof: 'new' },
    { id: 'A1', proof: 'c', carriedFrom: 'oldsha1' },
  ]);
});
