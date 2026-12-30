// Leftovers of finished cards (#289, src/cleanup.ts): a closed card's worktree, a merged card's local branch and the
// Local CI folders a crash left go, but nothing uncommitted or unpushed ever does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { factory } from './fakes/factory.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const plan = { status: 'ready', summary: 'Sort by title.', impact: 'low' };
const question = {
  status: 'questions',
  summary: '?',
  impact: 'medium',
  questions: [{ type: 'scope', text: 'Which order?', options: ['title', 'date'], recommended: 0 }],
};
const push = (msg) => `echo ${msg} >> README.md && git commit -qam ${msg} && git push -q origin HEAD`;
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
const saved = (f, n = 1) => JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[n];
const branches = (f) => git(f.proj, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean);
const activity = async (f) => JSON.stringify(await f.api('GET', '/api/activity'));
// Ticks again (Auto off and on, rather than waiting for the minute's tick) until `ok` holds.
async function readsUntil(f, ok) {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await f.api('POST', '/api/auto', { on: false });
    await f.api('POST', '/api/auto', { on: true });
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(await ok());
}

// A card that stops in Plan with its worktree made, then has its issue closed on GitHub.
async function closedInPlan(t) {
  const f = await factory({ planner: [question] });
  t.after(f.close);
  await f.run();
  await f.stopped('plan questions');
  const c = saved(f);
  assert.ok(fs.existsSync(c.worktree), 'the card has a worktree');
  return { f, c };
}

test('a closed card’s clean worktree and its empty branch go at the next read', async (t) => {
  const { f, c } = await closedInPlan(t);
  assert.ok(branches(f).includes(c.branch));
  f.setGh((s) => (s.issues[0].closed = true));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(() => !fs.existsSync(c.worktree));
  await f.api('POST', '/api/auto', { on: false });
  await f.eventually(() => !!saved(f).leftovers?.cleared);
  assert.ok(!branches(f).includes(c.branch), 'its branch held nothing beyond main');
  assert.ok(!git(f.proj, 'worktree', 'list').includes(c.worktree), 'git forgot it too');
  assert.match(await activity(f), /Removed its worktree and branch .* \(closed\)/);
});

test('a closed card with uncommitted or unpushed work keeps its worktree, says why once, and goes once it is safe', async (t) => {
  const { f, c } = await closedInPlan(t);
  fs.writeFileSync(path.join(c.worktree, 'notes.txt'), 'mine\n');
  f.setGh((s) => (s.issues[0].closed = true));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () => /Kept its worktree .*1 uncommitted file \(notes\.txt\)/.test(await activity(f)));
  // Committed but not pushed: still kept, and the new reason is said.
  git(c.worktree, 'add', 'notes.txt');
  git(c.worktree, 'commit', '-qm', 'notes');
  await readsUntil(f, async () => /1 commit not pushed/.test(await activity(f)));
  assert.ok(fs.existsSync(path.join(c.worktree, 'notes.txt')), 'nothing was removed');
  const said = (await f.api('GET', '/api/activity')).filter((e) => /uncommitted file/.test(e.text));
  assert.equal(said.length, 1, 'each reason is said once');
  // Pushed: the worktree goes; the branch, with a commit beyond main, stays for a reopened issue to carry on from.
  git(c.worktree, 'push', '-q', 'origin', `HEAD:refs/heads/${c.branch}`);
  git(f.proj, 'fetch', '-q', 'origin');
  await readsUntil(f, () => !fs.existsSync(c.worktree));
  await f.api('POST', '/api/auto', { on: false });
  assert.ok(branches(f).includes(c.branch), 'a pushed branch with commits is kept');
});

test('a merged card’s worktree and branch go after a squash merge, even once the remote branch is deleted', async (t) => {
  const f = await factory(
    {
      planner: [plan],
      builder: [{ status: 'built', summary: 'Built it.', pr: 7, run: [push('built')] }],
      reviewer: [{ status: 'clean', summary: 'No blockers.' }],
      verifier: [pass],
    },
    { env: { FACTORY_MERGE_POLL_MS: '200' } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const c = saved(f);
  const head = git(c.worktree, 'rev-parse', 'HEAD');
  // GitHub squashed it into main and deleted the branch: no remote ref holds the branch's commits any more.
  git(f.origin, 'update-ref', '-d', `refs/heads/${c.branch}`);
  git(f.proj, 'fetch', '-q', '--prune', 'origin');
  f.setGh((s) => Object.assign(s.prs['7'], { state: 'MERGED', head }));
  await f.until('done');
  await f.eventually(() => !fs.existsSync(c.worktree));
  await f.eventually(() => !branches(f).includes(c.branch));
  assert.equal(saved(f).mergedHead, head);
  assert.match(await activity(f), /Removed its worktree and branch .* \(merged\)/);
});

test('Local CI folders a crash left are removed when the board starts', async (t) => {
  const f = await factory({});
  t.after(f.close);
  await f.down();
  const ci = path.join(f.proj, '.factory', 'ci');
  // One a real run made (a detached worktree git knows), one git no longer knows.
  git(f.proj, 'worktree', 'add', '-q', '--detach', path.join(ci, 'aaa111'), 'HEAD');
  fs.mkdirSync(path.join(ci, 'bbb222', 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(ci, 'bbb222', 'node_modules', 'x.js'), '');
  await f.up();
  await f.eventually(() => fs.readdirSync(ci).length === 0);
  assert.ok(!git(f.proj, 'worktree', 'list').includes('aaa111'));
  assert.match(await activity(f), /Removed 2 Local CI folders left by a stop/);
});
