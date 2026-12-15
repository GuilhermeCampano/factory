// Local CI (src/localci.ts): when GitHub Actions can't run, the factory runs the project's CI command for each
// handed-over head and counts only the commit statuses it posts. Actions marks a job it refused as skipped, and a
// skipped check must not pass a PR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { ciProblems, ciState } from '../dist/cifix.js';
import { expand, isStatus, needsRun, unreported } from '../dist/localci.js';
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
