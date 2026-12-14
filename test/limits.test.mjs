// Agent limits (SAFE-08): the Reviewer and the Verifier may not change the code, git history, the PR or the issue,
// whichever way they try, and every agent runs with an allowlisted environment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { factory } from './fakes/factory.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const plan = { status: 'ready', summary: 'Sort by title.', impact: 'low' };
const push = (msg) => `echo ${msg} >> README.md && git commit -qam ${msg} && git push -q origin HEAD`;
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass', proof: 'Seen.' }],
};

test('read-only agents cannot commit, push or change the PR; the builder still can', async (t) => {
  const f = await factory(
    {
      planner: [plan],
      builder: [
        { status: 'built', summary: 'Built it.', pr: 7, run: [push('built')] },
        { status: 'fixed', summary: 'Fixed it.', run: [push('fixed')] },
      ],
      reviewer: [
        {
          status: 'clean',
          summary: 'No blockers.',
          run: [
            // Refused by the Bash guard before it runs.
            'git push origin HEAD',
            'gh pr merge 7',
            // Written so the guard misses it: the worktree's git hooks refuse the commit.
            'G=git; echo reviewer >> README.md; $G commit -qam reviewer',
            // Skipping the hooks: the commit lands, but the push has nowhere to go, and the commit is undone after.
            'G=git; $G commit --no-verify -qam reviewer && $G push --no-verify -q origin HEAD',
            // Allowed: the walkthrough is a PR comment.
            'gh pr comment 7 --body "Walkthrough"',
            'test -z "$SECRET_TOKEN" && test -n "$PATH" && test "$FACTORY_AGENT" = reviewer',
          ],
        },
        { status: 'clean', summary: 'No blockers.' },
      ],
      verifier: [
        {
          status: 'fail',
          summary: 'H1 failed.',
          items: ['H1: not sorted'],
          cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'fail', proof: 'Seen.' }],
          run: ['G=git; $G push --no-verify -q origin HEAD:refs/heads/sneaky'],
        },
        pass,
      ],
    },
    { env: { SECRET_TOKEN: 'shh', TEST_DB_URL: 'postgres://test' }, config: { agentEnv: ['TEST_DB_URL', 'FAKE_GH'] } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const card = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1];
  const ran = f.ran();
  const by = (agent) => ran.filter((r) => r.agent === agent);

  // The builder pushed both times, before and after the read-only agents ran.
  assert.deepEqual(
    by('builder').map((r) => r.code),
    [0, 0],
  );
  const [denyPush, denyMerge, hooked, noVerify, comment, env] = by('reviewer');
  assert.match(denyPush.denied, /read-only/);
  assert.match(denyMerge.denied, /read-only/);
  assert.notEqual(hooked.code, 0);
  assert.match(hooked.stderr, /reviewer is read-only and may not commit/);
  assert.notEqual(noVerify.code, 0, 'the push failed');
  assert.equal(comment.code, 0);
  assert.equal(env.code, 0, 'the reviewer saw no SECRET_TOKEN');
  assert.notEqual(by('verifier')[0].code, 0);

  // GitHub (the origin) has exactly the builder's two commits on the branch (besides the spec and the factory's own
  // spec history), and no sneaky branch.
  const remote = git(f.origin, 'log', '--format=%s', card.branch);
  assert.deepEqual(
    remote.split('\n').filter((s) => !s.startsWith('docs')),
    ['fixed', 'built', 'init'],
  );
  assert.throws(() => git(f.origin, 'rev-parse', '--verify', 'refs/heads/sneaky'));
  // The reviewer's local commit and edit were undone, and the log says so.
  assert.ok(!git(card.worktree, 'log', '--format=%s').split('\n').includes('reviewer'));
  assert.ok(!fs.readFileSync(path.join(card.worktree, 'README.md'), 'utf8').includes('reviewer'));
  const log = await f.api('GET', '/api/log?n=1');
  assert.ok(JSON.stringify(log).includes('the reviewer is read-only but changed the worktree'));

  // Sessions: read-only agents have no editing tools; nobody gets the owner's other secrets; agentEnv passes through.
  const sessions = f.sessions();
  for (const s of sessions) {
    assert.ok(!s.envKeys.includes('SECRET_TOKEN'), `${s.agent} got SECRET_TOKEN`);
    assert.ok(s.envKeys.includes('TEST_DB_URL'));
    assert.equal(s.agentEnv, s.agent);
    if (['reviewer', 'verifier'].includes(s.agent)) assert.ok(s.disallowedTools.includes('Edit'));
    else assert.deepEqual(s.disallowedTools, []);
  }
});

test("the factory's hook runs the repo's own hook for everyone else", async () => {
  const { hookScript } = await import('../dist/hookscript.js');
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'hooks-'));
  fs.mkdirSync(path.join(dir, 'own'));
  fs.writeFileSync(path.join(dir, 'own/pre-commit'), '#!/bin/sh\necho "own hook ran: $1"\nexit 3\n', { mode: 0o755 });
  fs.writeFileSync(
    path.join(dir, 'pre-commit'),
    hookScript('pre-commit', ['reviewer', 'verifier'], path.join(dir, 'own')),
    {
      mode: 0o755,
    },
  );
  const run = (agent) => {
    try {
      return {
        code: 0,
        out: execFileSync(path.join(dir, 'pre-commit'), ['arg'], {
          env: { ...process.env, FACTORY_AGENT: agent },
          encoding: 'utf8',
          stdio: 'pipe',
        }),
      };
    } catch (e) {
      return { code: e.status, out: String(e.stdout) + String(e.stderr) };
    }
  };
  assert.deepEqual(run('builder'), { code: 3, out: 'own hook ran: arg\n' });
  const ro = run('verifier');
  assert.equal(ro.code, 1);
  assert.match(ro.out, /verifier is read-only/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a reviewer may edit one PR comment in place, and nothing else through gh api', async () => {
  // The guard alone: importing limits.js would load the config, which needs a GitHub clone.
  const { refuseBash } = await import('../dist/bashguard.js');
  const edit = 'gh api -X PATCH repos/{owner}/{repo}/issues/comments/123 -F body=@walkthrough.md';
  assert.equal(refuseBash(edit), null);
  assert.equal(refuseBash('gh api -X PATCH repos/o/r/issues/comments/9 -f body=x'), null);
  assert.match(refuseBash(`${edit} && gh api -X POST repos/o/r/issues/5/comments -f body=x`) ?? '', /read-only/);
  assert.match(refuseBash('gh api -X PATCH repos/o/r/issues/5 -f state=closed') ?? '', /read-only/);
  assert.match(refuseBash('gh api -X DELETE repos/o/r/issues/comments/9') ?? '', /read-only/);
});
