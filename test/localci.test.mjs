// Local CI (src/localci.ts): when GitHub Actions can't run, the factory runs the project's CI command for each
// handed-over head and counts only the commit statuses it posts. Actions marks a job it refused as skipped, and a
// skipped check must not pass a PR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { ciProblems, ciState } from '../dist/cifix.js';
import { expand, failedContexts, isStatus, needsRun, provenByGate, unreported } from '../dist/localci.js';
import { machineTrouble } from '../dist/gate.js';
import { matches } from '../dist/checks.js';
import path from 'node:path';
import { factory } from './fakes/factory.mjs';

const skipped = [
  { name: 'check', conclusion: 'SKIPPED' },
  { name: 'e2e', conclusion: 'SKIPPED' },
];
const status = (context, state) => ({ context, state, createdAt: '2026-12-12T10:00:00Z' });

test('with local CI on, only commit statuses count: refused Actions jobs are not a pass', () => {
  assert.equal(ciState(skipped, ['check', 'e2e']), 'passing', 'the Actions reading, unchanged');
  assert.equal(ciState(skipped, ['check', 'e2e'], true), 'pending');
  const both = [...skipped, status('check', 'SUCCESS'), status('e2e', 'SUCCESS')];
  assert.equal(ciState(both, ['check', 'e2e'], true), 'passing');
  const red = [...skipped, status('check', 'SUCCESS'), status('e2e', 'FAILURE')];
  assert.equal(ciState(red, ['check', 'e2e'], true), 'failing');
  assert.equal(ciState([status('check', 'SUCCESS'), status('e2e', 'PENDING')], ['check', 'e2e'], true), 'pending');
  const failingRun = [{ name: 'e2e', conclusion: 'FAILURE' }, status('e2e', 'SUCCESS'), status('check', 'SUCCESS')];
  assert.equal(ciState(failingRun, ['check', 'e2e'], true), 'passing', 'a red Actions run does not count either');
  const pr = { state: 'OPEN', checks: failingRun };
  assert.deepEqual(ciProblems(pr, ['check', 'e2e'], 'main', true), []);
  assert.equal(ciProblems({ state: 'OPEN', checks: red }, ['check', 'e2e'], 'main', true).length, 1);
  assert.equal(isStatus({ name: 'check' }), false);
  assert.equal(isStatus({ context: 'check' }), true);
});

test('a head runs once, only when handed over and before anyone reported on it', () => {
  const base = { on: true, open: true, stage: 'merge', head: 'abc', checks: skipped, required: ['check'], ran: {} };
  assert.equal(needsRun(base), true);
  assert.equal(needsRun({ ...base, on: false }), false);
  assert.equal(needsRun({ ...base, open: false }), false);
  assert.equal(needsRun({ ...base, stage: 'build' }), false);
  assert.equal(needsRun({ ...base, head: undefined }), false);
  assert.equal(needsRun({ ...base, ran: { abc: {} } }), false);
  assert.equal(needsRun({ ...base, checks: [status('check', 'PENDING')] }), false, 'run by hand, or running');
  assert.equal(needsRun({ ...base, checks: [status('other', 'SUCCESS')] }), true, 'not a required one');
  assert.equal(needsRun({ ...base, required: undefined }), true);
  assert.equal(needsRun({ ...base, required: undefined, checks: [status('x', 'SUCCESS')] }), false);
});

test('placeholders are filled shell-quoted, and unfinished required checks are named', () => {
  assert.equal(
    expand('scripts/ci.sh --sha {sha} --pr {pr} --branch {branch}', { sha: 'abc', pr: 7, branch: "x';rm -rf /;'" }),
    `scripts/ci.sh --sha 'abc' --pr '7' --branch 'x'\\'';rm -rf /;'\\'''`,
  );
  assert.deepEqual(unreported(['check', 'e2e', 'api'], { check: 'success', e2e: 'pending' }), ['e2e', 'api']);
  assert.deepEqual(unreported(['check'], { check: 'error' }), []);
  assert.deepEqual(unreported(undefined, {}), []);
});

const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
const script = {
  planner: [{ status: 'ready', summary: 'Sort.', impact: 'low' }],
  builder: [{ status: 'built', summary: 'Built.', pr: 7 }],
  reviewer: [{ status: 'clean', summary: 'Clean.' }],
  verifier: [pass],
};
const post = (context, state) =>
  `gh api --method POST "repos/$FACTORY_REPO/statuses/$FACTORY_SHA" -f state=${state} -f context=${context} >/dev/null`;
const headOf = (f) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: f.proj, encoding: 'utf8' }).trim();

test('a handed-over PR runs the local command on its head, which posts the statuses that pass it', async (t) => {
  const f = await factory(script, {
    config: {
      requiredChecks: ['check', 'e2e'],
      localCi: { run: `test -f README.md && ${post('check', 'success')} && ${post('e2e', 'success')}` },
    },
    env: { FACTORY_MERGE_POLL_MS: '200' },
  });
  t.after(f.close);
  const sha = headOf(f);
  f.setGh((s) => (s.prs['7'] = { state: 'OPEN', body: 'Built.', ready: false, head: sha, checks: skipped }));
  await f.run();
  await f.until('merge');
  const card = await f.until((c) => c.ci === 'passing');
  assert.equal(card.ci, 'passing');
  const st = f.ghState().statuses[sha].map((x) => `${x.context}:${x.state}`);
  assert.deepEqual(st.sort(), ['check:success', 'e2e:success']);
});

test('a run that crashes marks the checks it never reported as errors, and the PR fails', async (t) => {
  const f = await factory(script, {
    config: { requiredChecks: ['check', 'e2e'], localCi: { run: `${post('check', 'success')} && exit 3` } },
    env: { FACTORY_MERGE_POLL_MS: '200' },
  });
  t.after(f.close);
  const sha = headOf(f);
  f.setGh((s) => (s.prs['7'] = { state: 'OPEN', body: 'Built.', ready: false, head: sha, checks: skipped }));
  await f.run();
  await f.until('merge');
  await f.until((c) => c.ci === 'failing');
  const e2e = f.ghState().statuses[sha].find((x) => x.context === 'e2e');
  assert.equal(e2e.state, 'error');
  assert.match(e2e.description, /ended before this check finished/);
});

test('with local CI on, a hand-off workflow with `run` runs here instead of on Actions, and its changes are pushed', async (t) => {
  const f = await factory(script, {
    config: {
      requiredChecks: ['check'],
      localCi: { run: post('check', 'success') },
      handoff: { workflows: [{ workflow: 'e2e-baselines.yml', run: 'echo "$FACTORY_BRANCH" > baseline.txt' }] },
    },
    env: { FACTORY_MERGE_POLL_MS: '200' },
  });
  t.after(f.close);
  await f.run();
  const { branch } = await f.until('merge');
  const card = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards['1'];
  assert.equal(card.handoffRuns?.[0]?.conclusion, 'success', JSON.stringify(card.handoffRuns));
  assert.deepEqual(card.handoffRuns[0].files, ['baseline.txt']);
  const shown = execFileSync('git', ['show', `${branch}:baseline.txt`], { cwd: f.origin, encoding: 'utf8' });
  assert.equal(shown.trim(), branch);
  assert.equal(f.ghState().runs ?? undefined, undefined, 'nothing dispatched on Actions');
});

// Seen on saolora: a flaky e2e test turned a head red, and each red run cost the card a fix round until it stopped as
// stuck. A failed run now runs once more on the same head before the Builder is sent anything.
test('a red local run runs once more on the same head before it costs a fix round', async (t) => {
  const mark = `${fs.mkdtempSync('/tmp/factory-flaky-')}/ran`;
  const f = await factory(script, {
    config: {
      requiredChecks: ['check', 'e2e'],
      localCi: {
        run: `${post('check', 'success')} && if [ -f ${mark} ]; then ${post('e2e', 'success')}; else touch ${mark} && ${post('e2e', 'failure')} && exit 1; fi`,
      },
    },
    env: { FACTORY_MERGE_POLL_MS: '200' },
  });
  t.after(f.close);
  const sha = headOf(f);
  f.setGh((s) => (s.prs['7'] = { state: 'OPEN', body: 'Built.', ready: false, head: sha, checks: skipped }));
  await f.run();
  await f.until('merge');
  await f.api('POST', '/api/auto', { on: true });
  const card = await f.until((c) => c.ci === 'passing');
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(card.fixRounds, 0);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'no fix round');
  const e2e = f
    .ghState()
    .statuses[sha].filter((x) => x.context === 'e2e')
    .map((x) => x.state);
  assert.deepEqual(e2e, ['success', 'failure'], 'newest first, as GitHub lists them');
});

test('Gate B is told only the Gate A checks that passed on the same code', () => {
  const gate = {
    sha: 'a',
    state: 'pass',
    checks: [
      { run: 'npm run typecheck', result: 'pass' },
      { run: 'npm test', result: 'flaky' },
      { run: 'pytest', result: 'pass', kept: true },
      { run: 'gone', result: 'pass' },
    ],
  };
  const checks = [
    { run: 'npm run typecheck', paths: [] },
    { run: 'npm test', paths: ['apps/web/**'] },
    { run: 'pytest', paths: ['apps/api/**'] },
  ];
  const base = { gate, checks, ancestor: true, merged: false, changed: [], matches };
  assert.deepEqual(provenByGate(base), ['npm run typecheck', 'npm test'], 'kept and removed checks never count');
  const spec = provenByGate({ ...base, changed: ['docs/specs/x.md'] });
  assert.deepEqual(spec, ['npm test'], 'a check with no paths needs no change at all; a spec commit misses the rest');
  assert.deepEqual(provenByGate({ ...base, changed: ['apps/web/a.ts'] }), [], 'the code changed');
  assert.deepEqual(provenByGate({ ...base, merged: true }), [], 'the base merged in since');
  assert.deepEqual(provenByGate({ ...base, ancestor: false }), [], 'a rewritten branch');
  assert.deepEqual(provenByGate({ ...base, changed: null }), [], 'git could not say');
  assert.deepEqual(provenByGate({ ...base, gate: { ...gate, state: 'fail' } }), []);
  assert.deepEqual(provenByGate({ ...base, gate: undefined }), []);
});

test('a rerun runs only the required checks whose newest status failed', () => {
  const at = (context, state, t) => ({ context, state, createdAt: `2026-12-12T10:0${t}:00Z` });
  const checks = [
    at('check', 'FAILURE', 1),
    at('check', 'SUCCESS', 2),
    at('e2e', 'FAILURE', 1),
    at('api', 'ERROR', 1),
    at('other', 'FAILURE', 1),
    { name: 'e2e', conclusion: 'SUCCESS' },
  ];
  assert.deepEqual(failedContexts(checks, ['check', 'e2e', 'api']), ['e2e', 'api']);
  assert.deepEqual(failedContexts(checks, undefined), []);
});

test('a full disk or a stopped Docker reads as the machine, a failing test as the code', () => {
  assert.equal(machineTrouble('Error: ENOSPC: no space left on device, write'), 'the disk is full');
  assert.equal(
    machineTrouble('Cannot connect to the Docker daemon at unix:///var/run/docker.sock'),
    'Docker is not running',
  );
  assert.equal(machineTrouble('\nlocal CI could not start: fatal: worktree\n'), 'local CI could not start');
  assert.equal(machineTrouble(' FAIL  src/a.test.ts > adds\nAssertionError: expected 2 to be 3'), null);
});

test("a failed run's rerun is told which checks failed, and the first run's log is kept", async (t) => {
  const dir = fs.mkdtempSync('/tmp/factory-only-');
  const f = await factory(script, {
    config: {
      requiredChecks: ['check', 'e2e'],
      localCi: {
        run: `echo "run only=[$FACTORY_CI_ONLY]" && echo "$FACTORY_CI_ONLY" >> ${dir}/only && if [ -f ${dir}/ran ]; then ${post('e2e', 'success')}; else touch ${dir}/ran && ${post('check', 'success')} && ${post('e2e', 'failure')} && exit 1; fi`,
      },
    },
    env: { FACTORY_MERGE_POLL_MS: '200' },
  });
  t.after(f.close);
  const sha = headOf(f);
  f.setGh((s) => (s.prs['7'] = { state: 'OPEN', body: 'Built.', ready: false, head: sha, checks: skipped }));
  await f.run();
  await f.until('merge');
  await f.api('POST', '/api/auto', { on: true });
  await f.until((c) => c.ci === 'passing');
  await f.api('POST', '/api/auto', { on: false });
  assert.deepEqual(fs.readFileSync(`${dir}/only`, 'utf8').split('\n'), ['', 'e2e', ''], 'the rerun ran e2e only');
  const log = path.join(f.proj, '.factory/log', `ci-${sha}`);
  assert.match(fs.readFileSync(`${log}.1.log`, 'utf8'), /run only=\[\]/, "the failed run's log is kept");
  assert.match(fs.readFileSync(`${log}.log`, 'utf8'), /run only=\[e2e\]/);
  const run = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).localCi[sha];
  assert.deepEqual(run.only, ['e2e']);
  assert.deepEqual(run.earlier, [`log/ci-${sha}.1.log`]);
});

test('Gate B gets the Gate A checks that passed on its head', async (t) => {
  const dir = fs.mkdtempSync('/tmp/factory-proven-');
  const f = await factory(script, {
    config: {
      requiredChecks: ['check'],
      gate: {
        checks: [
          { run: 'true', name: 'Unit' },
          { run: 'echo api', paths: ['api/**'] },
        ],
      },
      localCi: {
        run: `printf '%s|%s' "$FACTORY_GATE_PASSED" "$FACTORY_GATE_SHA" > ${dir}/passed && ${post('check', 'success')}`,
      },
    },
    env: { FACTORY_MERGE_POLL_MS: '200' },
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const card = await f.card();
  const sha = card.gate.sha;
  f.setGh((s) => (s.prs['7'] = { state: 'OPEN', body: 'Built.', ready: false, head: sha, checks: skipped }));
  await f.until((c) => c.ci === 'passing');
  assert.equal(fs.readFileSync(`${dir}/passed`, 'utf8'), `true|${sha}`, 'the scoped check never ran: not proven');
});

test('a run that fails on a full disk stops for the owner, not the Builder, and "rerun" runs it again', async (t) => {
  const dir = fs.mkdtempSync('/tmp/factory-disk-');
  const f = await factory(script, {
    config: {
      requiredChecks: ['check', 'e2e'],
      localCi: {
        run: `if [ -f ${dir}/freed ]; then ${post('e2e', 'success')}; else ${post('check', 'success')} && ${post('e2e', 'failure')} && echo "Error: ENOSPC: no space left on device" && exit 1; fi`,
      },
    },
    env: { FACTORY_MERGE_POLL_MS: '200' },
  });
  t.after(f.close);
  const sha = headOf(f);
  f.setGh((s) => (s.prs['7'] = { state: 'OPEN', body: 'Built.', ready: false, head: sha, checks: skipped }));
  await f.run();
  await f.until('merge');
  await f.api('POST', '/api/auto', { on: true });
  const c = await f.stopped('Gate B could not run: the disk is full');
  assert.match(c.waiting.questions[0].text, /reply "rerun"/);
  fs.writeFileSync(`${dir}/freed`, '');
  await f.answer('rerun');
  const card = await f.until((x) => x.ci === 'passing');
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(card.fixRounds, 0);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'no fix round');
});
