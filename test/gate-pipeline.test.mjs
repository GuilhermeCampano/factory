// Gate A in the pipeline (ADR 0009): with `gate` in factory.json the factory runs the checks itself between Build and
// Review. A pass costs no session; a failure sends the Builder only the failing lines, then the gate runs again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { factory } from './fakes/factory.mjs';

const plan = { status: 'ready', summary: 'Sort by title.', impact: 'low' };
const built = { status: 'built', summary: 'Built it.', pr: 7 };
const clean = { status: 'clean', summary: 'No blockers.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
// A check that fails until the branch has ok.txt, printing 300 lines of which one says why.
const check =
  'if [ -f ok.txt ]; then echo all good; else for i in $(seq 1 300); do echo "  ✓ case $i"; done; echo "src/sort.ts:4:2 error: ok.txt is missing"; exit 1; fi';
const commitOk = 'echo ok > ok.txt && git add ok.txt && git commit -qm "fix: ok" --no-verify';
const activity = async (f) => (await f.api('GET', '/api/activity')).map((e) => e.text);

test('a gate that passes costs no session: Build, Gate A, Review, with one line in the activity', async (t) => {
  const f = await factory(
    { planner: [plan], builder: [{ ...built, run: [commitOk] }], reviewer: [clean], verifier: [pass] },
    { config: { gate: { checks: [check, { run: 'exit 1', paths: ['apps/api/**'] }] } } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  assert.deepEqual(
    f.sessions().map((s) => s.agent),
    ['planner', 'builder', 'reviewer', 'verifier'],
  );
  const card = await f.card();
  assert.equal(card.gate.state, 'pass');
  assert.deepEqual(card.gate.skipped, ['exit 1'], 'a check scoped to paths the change does not touch is left out');
  assert.equal(card.gate.sent, 0);
  assert.equal(c.fixRounds, 0);
  assert.ok((await activity(f)).some((x) => /^Gate A passed on \w{7}: 1 check in \d+ s, no tokens spent\.$/.test(x)));
  const [b, , v] = [...f.sessions()].slice(1);
  assert.match(b.prompt, /Gate A runs these checks itself on your pushed head/);
  assert.match(v.prompt, /Gate A already passed on \w{7}, run by the factory/);
  assert.match(
    v.prompt,
    /Verify commands:\nnpm test\n/,
    "factory.json's verify command is not in the gate, so it still runs",
  );
});

test('a failing gate sends the Builder only the failing lines and the log path, then runs again', async (t) => {
  const f = await factory(
    {
      planner: [plan],
      builder: [built, { status: 'fixed', summary: 'Added ok.txt.', run: [commitOk] }],
      reviewer: [clean],
      verifier: [pass],
    },
    { config: { gate: { checks: [check], maxLines: 40 } } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  assert.equal(c.fixRounds, 0, 'a gate round is not a review fix round');
  const fix = f.sessions().filter((s) => s.agent === 'builder')[1];
  assert.match(fix.prompt, /Job: fix\./);
  assert.match(fix.prompt, /Gate A: `if \[ -f ok\.txt \].*` failed \(exit 1\)\. The \d+ failing lines of its 30\d:/);
  assert.match(fix.prompt, /src\/sort\.ts:4:2 error: ok\.txt is missing/);
  assert.ok(!fix.prompt.includes('✓ case 100'), 'passing lines far from the failure stay in the log');
  const log = /The whole log is `([^`]+)`/.exec(fix.prompt)[1];
  assert.ok(fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('✓ case 100'), 'the log keeps every line');
  assert.equal(
    f.sessions().filter((s) => s.agent === 'reviewer').length,
    1,
    'the Reviewer only ever saw the head that passed',
  );
  assert.equal((await f.card()).gate.state, 'pass');
});

test('a check that fails once and then passes is flaky, not sent back', async (t) => {
  // Fails the first time (no marker yet), passes the second: the marker lives outside the worktree.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-flaky-'));
  const f = await factory(
    { planner: [plan], builder: [built], reviewer: [clean], verifier: [pass] },
    {
      config: {
        gate: { checks: ['if [ -f "$GATE_MARK/once" ]; then exit 0; else touch "$GATE_MARK/once"; exit 1; fi'] },
      },
      env: { GATE_MARK: dir },
    },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const card = await f.card();
  assert.equal(card.gate.checks[0].result, 'flaky');
  assert.equal(card.gate.checks[0].runs, 2);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1);
});

test('a gate that keeps failing stops for the owner after maxRounds; "fixed" runs it again', async (t) => {
  const f = await factory(
    {
      planner: [plan],
      builder: [built, { status: 'fixed', summary: 'Tried.' }],
      reviewer: [clean],
      verifier: [pass],
    },
    { config: { gate: { checks: [check], maxRounds: 1 } } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.stopped('Gate A failed 2 times in a row');
  assert.match(c.waiting.questions[0].text, /src\/sort\.ts:4:2 error: ok\.txt is missing/);
  // The owner fixes it on the branch themselves.
  execFileSync('sh', ['-c', commitOk], { cwd: path.join(f.proj, '.factory', 'worktrees', c.change) });
  await f.answer('fixed');
  await f.until('merge');
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 2);
});

test('"rerun" runs only the failed checks again on the same head, with no Builder', async (t) => {
  // Lint counts its runs; the test fails until a service is "up" (a marker outside the worktree).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-rerun-'));
  const f = await factory(
    {
      planner: [plan],
      builder: [built, { status: 'fixed', summary: 'Tried.' }],
      reviewer: [clean],
      verifier: [pass],
    },
    {
      config: {
        gate: {
          checks: [
            { run: 'echo ran >> "$GATE_MARK/lint"', name: 'Lint' },
            {
              run: 'test -f "$GATE_MARK/up" || { echo "src/api.ts:9:1 error: service down"; exit 1; }',
              name: 'API tests',
            },
          ],
          retries: 0,
          maxRounds: 1,
        },
      },
      env: { GATE_MARK: dir },
    },
  );
  t.after(f.close);
  await f.run();
  const c = await f.stopped('Gate A failed 2 times in a row');
  assert.match(c.waiting.questions[0].text, /Reply "rerun"/);
  const lintRuns = () => fs.readFileSync(path.join(dir, 'lint'), 'utf8').trim().split('\n').length;
  assert.equal(lintRuns(), 2);
  fs.writeFileSync(path.join(dir, 'up'), '');
  await f.answer('rerun');
  await f.until('merge');
  const card = await f.card();
  assert.equal(lintRuns(), 2, 'Lint passed on this head and did not run again');
  assert.equal(card.gate.checks[0].kept, true);
  assert.equal(card.gate.checks[1].result, 'pass');
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 2);
});

test('uncommitted files fail the gate', async (t) => {
  const f = await factory(
    {
      planner: [plan],
      builder: [
        { ...built, run: ['echo scratch > notes.tmp'] },
        { status: 'fixed', summary: 'Removed it.', run: ['rm notes.tmp'] },
      ],
      reviewer: [clean],
      verifier: [pass],
    },
    { config: { gate: { checks: ['true'] } } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const fix = f.sessions().filter((s) => s.agent === 'builder')[1];
  assert.match(fix.prompt, /files that are not committed: `notes\.tmp`/);
});

test('after a review fix, Gate A keeps the scoped checks the fix did not touch, and the next review checks only the fix', async (t) => {
  // Each check counts its runs; Types has no paths, so it always runs again.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-keep-'));
  const commit = (file) =>
    `mkdir -p ${path.dirname(file)} && echo $RANDOM >> ${file} && git add -A && git commit -qm "x" --no-verify`;
  const blocker = { bucket: 'blocker', text: 'api/b.ts returns null on an empty list.', where: 'api/b.ts:1' };
  const f = await factory(
    {
      planner: [plan],
      builder: [
        { ...built, run: [commit('web/a.ts'), commit('api/b.ts')] },
        { status: 'fixed', summary: 'Guarded it.', run: [commit('api/b.ts')] },
      ],
      reviewer: [{ status: 'blockers', summary: 'One.', reviewers: ['blind'], findings: [blocker] }, clean],
      verifier: [pass],
    },
    {
      config: {
        gate: {
          checks: [
            { run: 'echo ran >> "$GATE_MARK/web"', name: 'Web tests', paths: ['web/**'] },
            { run: 'echo ran >> "$GATE_MARK/api"', name: 'API tests', paths: ['api/**'] },
            { run: 'echo ran >> "$GATE_MARK/types"', name: 'Types' },
          ],
        },
      },
      env: { GATE_MARK: dir },
    },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const runs = (k) => fs.readFileSync(path.join(dir, k), 'utf8').trim().split('\n').length;
  assert.equal(runs('web'), 1, 'the fix touched no web file: Web tests kept their pass');
  assert.equal(runs('api'), 2);
  assert.equal(runs('types'), 2, 'a check with no paths always runs again');
  const card = await f.card();
  assert.equal(card.gate.checks.find((k) => k.name === 'Web tests').kept, true);
  const reviews = f.sessions().filter((s) => s.agent === 'reviewer');
  assert.doesNotMatch(reviews[0].prompt, /Review only the commits since/);
  assert.match(
    reviews[1].prompt,
    /Review only the commits since [0-9a-f]{7,}.*they fix the blockers the last review sent back/s,
  );
  assert.match(reviews[1].prompt, /api\/b\.ts returns null on an empty list\./);
});

test('a high-impact card gets the whole review again after a review fix', async (t) => {
  const blocker = { bucket: 'blocker', text: 'Empty list throws.', where: 'src/a.js:3' };
  const f = await factory(
    {
      planner: [{ ...plan, impact: 'high' }],
      builder: [built, { status: 'fixed', summary: 'Guarded it.' }],
      reviewer: [{ status: 'blockers', summary: 'One.', reviewers: ['blind'], findings: [blocker] }, clean],
      verifier: [pass],
    },
    { config: { gate: { checks: ['true'] } } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.stopped('approve the plan').catch(() => null);
  if (c) await f.answer('approve');
  await f.until('merge');
  const reviews = f.sessions().filter((s) => s.agent === 'reviewer');
  assert.equal(reviews.length, 2);
  assert.doesNotMatch(reviews[1].prompt, /Review only the commits since/);
});

// Seen on saolora (#1003): a full disk went to the Builder as a code failure and cost a fix round for nothing.
test('a check that fails on a full disk stops for the owner, and "rerun" carries on with no fix round', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-disk-'));
  const f = await factory(
    { planner: [plan], builder: [built], reviewer: [clean], verifier: [pass] },
    {
      config: {
        gate: {
          checks: [
            {
              run: 'test -f "$GATE_MARK/freed" || { echo "Error: ENOSPC: no space left on device, write"; exit 1; }',
              name: 'Unit',
            },
          ],
          retries: 0,
        },
      },
      env: { GATE_MARK: dir },
    },
  );
  t.after(f.close);
  await f.run();
  const c = await f.stopped('Gate A could not run: the disk is full');
  assert.match(c.waiting.questions[0].text, /not because of the code/);
  fs.writeFileSync(path.join(dir, 'freed'), '');
  await f.answer('rerun');
  await f.until('merge');
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'the Builder was never sent the disk');
});
