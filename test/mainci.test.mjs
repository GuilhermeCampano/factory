// CI on the base branch's head (src/mainci.ts): how it stands, and "Run CI on main" from the terminal's Deploy screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { checksOf, mainCiOf } from '../dist/cifix.js';
import { factory } from './fakes/factory.mjs';

const run = (name, conclusion, status = 'completed', at = '2026-12-26T10:00:00Z') => ({
  name,
  status,
  conclusion,
  started_at: at,
});

test('no check at all on the head is none: nothing ran on it, as a nightly CI leaves every merge', () => {
  assert.deepEqual(mainCiOf(checksOf([], []), ['check'], false), { state: 'none', checks: [] });
});

test('every required check green passes; a failure fails; one still running is pending', () => {
  const ok = checksOf([run('check', 'success'), run('e2e', 'success')], []);
  assert.equal(mainCiOf(ok, ['check', 'e2e'], false).state, 'passing');
  const bad = checksOf([run('check', 'success'), run('e2e', 'failure')], []);
  assert.deepEqual(mainCiOf(bad, ['check', 'e2e'], false), {
    state: 'failing',
    checks: [
      { name: 'check', status: 'SUCCESS' },
      { name: 'e2e', status: 'FAILURE' },
    ],
  });
  const going = checksOf([run('check', 'success'), run('e2e', null, 'in_progress')], []);
  assert.equal(mainCiOf(going, ['check', 'e2e'], false).state, 'pending');
});

test('the newest run of a check counts: a rerun that passed clears the failure before it', () => {
  const checks = checksOf(
    [
      run('e2e', 'failure', 'completed', '2026-12-26T10:00:00Z'),
      run('e2e', 'success', 'completed', '2026-12-26T11:00:00Z'),
    ],
    [],
  );
  assert.equal(mainCiOf(checks, ['e2e'], false).state, 'passing');
});

test('a status posted twice in one second reads as its newest, the first the REST list gives', () => {
  const at = '2026-12-26T10:00:00Z';
  const checks = checksOf(
    [],
    [
      { context: 'check', state: 'success', created_at: at },
      { context: 'check', state: 'pending', created_at: at },
    ],
  );
  assert.equal(mainCiOf(checks, ['check'], true).state, 'passing');
});

test('nothing running but a required check that never reported is incomplete, not running for good', () => {
  const r = mainCiOf(checksOf([run('check', 'success')], []), ['check', 'e2e'], false);
  assert.deepEqual(r, { state: 'incomplete', checks: [{ name: 'check', status: 'SUCCESS' }], missing: ['e2e'] });
});

test('with local CI on, only commit statuses count, as on a PR', () => {
  const checks = checksOf([run('check', 'failure')], [{ context: 'check', state: 'success' }]);
  assert.equal(mainCiOf(checks, ['check'], true).state, 'passing');
  assert.equal(mainCiOf(checksOf([run('check', 'success')], []), ['check'], true).state, 'none');
});

const head = (f) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: f.proj }).toString().trim();

test('Run CI on main dispatches handoff.ci on the base branch, and the head reads as running until it reports', async (t) => {
  const f = await factory(
    {},
    {
      config: { handoff: { ci: 'ci.yml' }, requiredChecks: ['check'] },
      gh: { workflows: { 'ci.yml': {} } },
      env: { FACTORY_CI_MAIN_MS: '1' },
    },
  );
  t.after(f.close);
  const before = await f.api('GET', '/api/ci-main');
  assert.equal(before.sha, head(f));
  assert.equal(before.state, 'none');
  assert.equal(before.via, 'workflow');
  assert.equal(before.running, false);
  const r = await f.api('POST', '/api/ci-main', {});
  assert.equal(r.ok, true);
  assert.equal(r.via, 'workflow');
  const runs = f.ghState().runs;
  assert.deepEqual(
    runs.map((x) => [x.workflow, x.branch]),
    [['ci.yml', 'main']],
  );
  assert.equal((await f.api('GET', '/api/ci-main')).running, true);
  assert.match(
    (await f.api('POST', '/api/ci-main', {})).error,
    /already running/,
    'a second press starts no second run',
  );
  assert.equal(f.ghState().runs.length, 1);
  f.setGh((s) => {
    s.checkRuns = { [head(f)]: [run('check', 'success')] };
  });
  const after = await f.api('GET', '/api/ci-main');
  assert.equal(after.state, 'passing');
  assert.equal(after.running, false);
});

test('with nothing to run CI, Run CI on main says what to set and starts nothing', async (t) => {
  const f = await factory({});
  t.after(f.close);
  assert.equal((await f.api('GET', '/api/ci-main')).via, null);
  const r = await f.api('POST', '/api/ci-main', {});
  assert.match(r.error, /local CI.*handoff\.ci/);
  assert.equal(f.ghState().runs, undefined);
});

test('with local CI on, Run CI on main runs the command on the head, which posts the statuses', async (t) => {
  const f = await factory(
    {},
    {
      config: {
        requiredChecks: ['check'],
        localCi: { run: 'gh api --method POST repos/me/app/statuses/$FACTORY_SHA -f state=success -f context=check' },
      },
      env: { FACTORY_CI_MAIN_MS: '1' },
    },
  );
  t.after(f.close);
  const r = await f.api('POST', '/api/ci-main', {});
  assert.equal(r.via, 'local');
  await f.eventually(async () => (await f.api('GET', '/api/ci-main')).state === 'passing', 15000);
  assert.equal((await f.api('GET', '/api/ci-main')).running, false);
  // Asked again, it runs again: the owner may have fixed what made it fail outside the code.
  assert.equal((await f.api('POST', '/api/ci-main', {})).ok, true);
});
