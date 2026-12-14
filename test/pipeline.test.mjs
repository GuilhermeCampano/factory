// The whole pipeline on fakes: a scripted Agent SDK (test/fakes/sdk.mjs) and a fake `gh` (test/fakes/gh.mjs),
// in a real git repo with a bare origin. Every stage transition, stop, answer and fix round, and no real model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { factory } from './fakes/factory.mjs';

const plan = (extra = {}) => ({ status: 'ready', summary: 'Sort by title.', impact: 'low', ...extra });
const built = { status: 'built', summary: 'Built it.', pr: 7 };
const clean = { status: 'clean', summary: 'No blockers.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};

test('a card goes from plan to merge, then to done once its PR merges', async (t) => {
  const f = await factory({ planner: [plan()], builder: [built], reviewer: [clean], verifier: [pass] });
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  assert.equal(c.column, 'Merge');
  assert.equal(c.pr, 7);
  assert.deepEqual(
    f.sessions().map((s) => s.agent),
    ['planner', 'builder', 'reviewer', 'verifier'],
  );
  assert.match(f.sessions()[0].prompt, /Job: plan\./);
  const pr = f.ghState().prs['7'];
  assert.ok(pr.ready, 'the PR is marked ready');
  assert.match(pr.body, /^The builder wrote this\.\n\nCloses #1\n\n## Evidence\n\nH1 passed\./); // SYNC-05: Closes added
  assert.ok(f.comments().some((b) => b.startsWith('Factory · ready for you · PR #7')));
  assert.equal((await f.api('GET', '/api/evidence?n=1')).cases[0].id, 'H1');
  // The PR merges on GitHub: the next tick moves the card to Done.
  f.setGh((s) => (s.prs['7'].state = 'MERGED'));
  await f.api('POST', '/api/auto', { on: true });
  await f.until('done');
  await f.api('POST', '/api/auto', { on: false });
});

test('a high-impact plan stops for approval, and "approve" sends it to build', async (t) => {
  const f = await factory({
    planner: [plan({ impact: 'high', impactReason: 'money moves' })],
    builder: [built],
    reviewer: [clean],
    verifier: [pass],
  });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('approve the plan');
  assert.equal(c.waiting.kind, 'approve');
  assert.ok(f.ghState().issues[0].labels.includes('factory:needs-human'));
  assert.match(f.comments().at(-1), /^Factory · needs you · approve the plan/);
  await f.answer('approve');
  await f.until('merge');
  assert.ok(!f.ghState().issues[0].labels.includes('factory:needs-human'), 'the label comes off once answered');
  assert.equal(f.sessions().filter((s) => s.agent === 'planner').length, 1, 'an approval does not replan');
});

test("the planner's questions stop the card; the answer replans in the same session", async (t) => {
  const q = {
    status: 'questions',
    summary: 'Two ways.',
    questions: [{ text: 'Which order?', options: ['(a) title', '(b) date'], recommended: 0 }],
  };
  const f = await factory({ planner: [q, plan()], builder: [built], reviewer: [clean], verifier: [pass] });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('plan questions');
  assert.deepEqual(c.waiting.questions[0].options, ['title', 'date'], "the agent's own letters are dropped");
  await f.answer('1a');
  await f.until('merge');
  const [first, second] = f.sessions().filter((s) => s.agent === 'planner');
  assert.match(second.prompt, /Job: replan\. The owner answered:\n\n1a/);
  assert.equal(second.resume, 'fake-planner-1');
  assert.ok(!first.resume);
});

test("only an owner's reply on the GitHub issue releases a stop", async (t) => {
  const q = { status: 'questions', summary: '?', questions: [{ text: 'Which order?', options: ['title', 'date'] }] };
  const f = await factory({ planner: [q, plan()], builder: [built], reviewer: [clean], verifier: [pass] });
  t.after(f.close);
  await f.run();
  await f.stopped('plan questions');
  const later = (s) => new Date(Date.now() + s * 1000).toISOString();
  // A stranger's reply is logged once and leaves the stop in place.
  f.setGh((s) => s.issues[0].comments.push({ body: '1a', createdAt: later(1), author: { login: 'stranger' } }));
  await f.api('POST', '/api/auto', { on: true }); // turning Auto on runs a tick now
  const ignored = () =>
    f.api('GET', '/api/log?n=1').then((l) => l.filter((e) => /ignored a reply from @stranger/.test(e.text)));
  await f.eventually(async () => (await ignored()).length === 1);
  await f.api('POST', '/api/auto', { on: false });
  await f.api('POST', '/api/auto', { on: true }); // a second tick does not log it again
  await new Promise((r) => setTimeout(r, 500));
  await f.api('POST', '/api/auto', { on: false });
  assert.equal((await ignored()).length, 1);
  assert.equal((await f.card()).waiting?.title, 'plan questions');
  assert.equal(f.sessions().filter((s) => s.agent === 'planner').length, 1);
  // The owner's reply releases it (logins match without regard to case).
  f.setGh((s) => s.issues[0].comments.push({ body: '1b', createdAt: later(2), author: { login: 'Me' } }));
  await f.api('POST', '/api/auto', { on: true });
  await f.until('merge');
  await f.api('POST', '/api/auto', { on: false });
  assert.match(f.sessions().filter((s) => s.agent === 'planner')[1].prompt, /The owner answered:\n\n1b/);
});

test("the builder's question stops the card; the answer resumes the builder", async (t) => {
  const f = await factory({
    planner: [plan()],
    builder: [
      { status: 'question', summary: '?', questions: [{ text: 'Keep the old route?', options: ['yes', 'no'] }] },
      built,
    ],
    reviewer: [clean],
    verifier: [pass],
  });
  t.after(f.close);
  await f.run();
  await f.stopped('build question');
  await f.answer('1a');
  await f.until('merge');
  const b = f.sessions().filter((s) => s.agent === 'builder');
  assert.match(b[1].prompt, /Job: answer\. The owner answered:\n\n1a/);
  assert.equal(b[1].resume, b[0].resume ?? 'fake-builder-2');
});

test('review blockers go to the builder as a fix round, then back to review', async (t) => {
  const f = await factory({
    planner: [plan()],
    builder: [built, { status: 'fixed', summary: 'Fixed.' }],
    reviewer: [{ status: 'blockers', summary: 'One blocker.', items: ['Refund above the charge is accepted'] }, clean],
    verifier: [pass],
  });
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  assert.equal(c.fixRounds, 1);
  const fix = f.sessions().filter((s) => s.agent === 'builder')[1];
  assert.match(fix.prompt, /PR #7\. Job: fix\.\n\n- Refund above the charge is accepted/);
  assert.equal(c.reviews, 2);
});

test("after the last fix round the card stops as stuck; the owner's answer buys one more round", async (t) => {
  const blockers = { status: 'blockers', summary: 'Still wrong.', items: ['Totals are off'] };
  const fixed = { status: 'fixed', summary: 'Fixed.' };
  const f = await factory({
    planner: [plan()],
    builder: [built, fixed, fixed, fixed],
    reviewer: [blockers, blockers, blockers, clean],
    verifier: [pass],
  });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('stuck after 2 fix rounds');
  assert.match(c.waiting.questions[0].text, /Still failing:\nTotals are off/);
  await f.answer('Round the totals to cents');
  const done = await f.until('merge');
  assert.match(
    f
      .sessions()
      .filter((s) => s.agent === 'builder')
      .at(-1).prompt,
    /- The owner decided: Round the totals to cents/,
  );
  assert.equal(done.fixRounds, 2);
});

test('a verdict without cases is asked again; a failing verify goes back to the builder', async (t) => {
  const f = await factory({
    planner: [plan()],
    builder: [built, { status: 'fixed', summary: 'Fixed.' }],
    reviewer: [clean, clean],
    verifier: [
      { status: 'fail', summary: 'No cases.' },
      {
        status: 'fail',
        summary: 'B1 failed.',
        items: ['B1: an empty cart pays'],
        cases: [{ id: 'B1', kind: 'bad', text: 'empty cart', result: 'fail' }],
      },
      pass,
    ],
  });
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  const v = f.sessions().filter((s) => s.agent === 'verifier');
  assert.match(v[1].prompt, /Your answer had no `cases`/);
  assert.equal(v[1].resume, 'fake-verifier-4');
  assert.match(f.sessions().filter((s) => s.agent === 'builder')[1].prompt, /- V1: B1: an empty cart pays/);
  assert.equal(c.fixRounds, 1);
  assert.deepEqual(
    f.left(),
    { planner: [], builder: [], reviewer: [], verifier: [] },
    'every scripted answer was used',
  );
});

test("a stranger's issue reaches the Inbox only once an owner labels it", async (t) => {
  const labelled = (login) => ({ event: 'labeled', label: { name: 'ready' }, actor: { login } });
  // Auto takes #1 when the test turns it on to refresh; its planner stops on a question, so nothing else runs.
  const q = { status: 'questions', summary: '?', questions: [{ text: 'Which order?', options: ['a', 'b'] }] };
  const f = await factory(
    { planner: [q] },
    {
      inboxLabel: 'ready',
      issues: [
        { number: 1, title: 'Mine', labels: ['ready'] },
        { number: 2, title: 'Not labelled', labels: [], author: 'stranger' },
        {
          number: 3,
          title: 'Labelled by its author',
          labels: ['ready'],
          author: 'stranger',
          events: [labelled('stranger')],
        },
        // The owner labelled it, then the stranger removed and re-added the label: the latest event decides.
        {
          number: 4,
          title: 'Relabelled by its author',
          labels: ['ready'],
          author: 'stranger',
          events: [
            labelled('me'),
            { event: 'unlabeled', label: { name: 'ready' }, actor: { login: 'stranger' } },
            labelled('stranger'),
          ],
        },
        { number: 5, title: 'Labelled by the owner', labels: ['ready'], author: 'stranger', events: [labelled('ME')] },
      ],
    },
  );
  t.after(f.close);
  const inbox = async () =>
    (await f.api('GET', '/api/board')).cards
      .filter((c) => c.column === 'Inbox')
      .map((c) => c.number)
      .sort();
  assert.deepEqual(await inbox(), [1, 5]);
  // The owner removes the label from #5: it leaves the Inbox at the next refresh, and a stranger re-adding it is not enough.
  f.setGh((s) => {
    const i = s.issues.find((x) => x.number === 5);
    i.labels = [];
    i.events.push({ event: 'unlabeled', label: { name: 'ready' }, actor: { login: 'me' } });
  });
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(async () => !(await inbox()).includes(5));
  await f.api('POST', '/api/auto', { on: false });
  f.setGh((s) => {
    const i = s.issues.find((x) => x.number === 5);
    i.labels = ['ready'];
    i.events.push(labelled('stranger'));
  });
  await f.api('POST', '/api/auto', { on: true });
  await new Promise((r) => setTimeout(r, 500));
  await f.api('POST', '/api/auto', { on: false });
  assert.ok(!(await inbox()).includes(5));
  assert.ok(
    f.sessions().every((s) => !/#[2345]\b/.test(s.prompt)),
    'no agent saw an untrusted issue',
  );
});

test('a server killed mid-build resumes the saved session, and posts nothing twice', async (t) => {
  const f = await factory({ planner: [plan()], builder: [{ hang: true }, built], reviewer: [clean], verifier: [pass] });
  t.after(f.close);
  await f.run();
  // Kill it once the builder is mid-session: its session id saved and its (hanging) turn under way. Killing it any
  // earlier tests a different case (no session to resume), which CI hit when the server was slow to save.
  await f.eventually(
    () =>
      f.left().builder.length === 1 &&
      JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1]?.sessions?.builder === 'fake-builder-2',
  );
  await f.restart();
  await f.until('merge');
  const builders = f.sessions().filter((s) => s.agent === 'builder');
  assert.equal(builders.length, 2);
  assert.equal(builders[1].resume, 'fake-builder-2', 'resumed the cut-off session (planner was 1, builder 2)');
  assert.match(builders[1].prompt, /The factory restarted while you were working on this/);
  assert.equal(f.comments().filter((b) => b.startsWith('Factory · ready for you')).length, 1);
});

test('after a restart, a stop is on GitHub exactly once', async (t) => {
  const q = { status: 'questions', summary: '?', questions: [{ text: 'Which order?', options: ['title', 'date'] }] };
  const f = await factory({ planner: [q, plan()], builder: [built], reviewer: [clean], verifier: [pass] });
  t.after(f.close);
  await f.run();
  await f.stopped('plan questions');
  const asks = () => f.comments().filter((b) => b.startsWith('Factory · needs you'));
  await f.restart(); // the stop's comment is there already: not posted again
  await f.eventually(() => f.ghState().issues[0].labels.includes('factory:needs-human'));
  assert.equal(asks().length, 1);
  // As if the server died between saving the stop and posting it: the comment and label are missing.
  f.setGh((s) => {
    s.issues[0].comments = s.issues[0].comments.filter((m) => !m.body.startsWith('Factory · needs you'));
    s.issues[0].labels = [];
  });
  await f.restart();
  await f.eventually(() => asks().length === 1 && f.ghState().issues[0].labels.includes('factory:needs-human'));
  await f.restart();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(asks().length, 1);
  await f.answer('1a');
  await f.until('merge');
});

test('a Builder that sends prBody gets the PR description in the layout, with the QA matrix counted from the cases', async (t) => {
  const notes = {
    does: 'Sorts the list by title.',
    major: ['`list.ts`: sort by title'],
    risk: { touches: ['UI'], rollback: 'Revert the PR.' },
    verified: [{ command: 'npm test', result: '12 passed' }],
    rules: undefined,
  };
  const f = await factory({
    planner: [plan()],
    builder: [{ ...built, prBody: notes }],
    reviewer: [clean],
    verifier: [pass],
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const body = f.ghState().prs['7'].body;
  assert.match(body, /^Closes #1\n\n\*\*What this does\.\*\* Sorts the list by title\./);
  assert.match(body, /## Changes\n\n\*\*Major\*\*\n\n- `list\.ts`: sort by title/);
  assert.match(body, /## Risk and rollout\n\n\*\*Touches:\*\* UI\./);
  assert.match(body, /## Checks\n\nVerify commands:\n\n- `npm test`: 12 passed/);
  assert.match(body, /## QA matrix\n\n\*\*1 pass · 0 partial · 0 for you · 0 fail of 1\*\*/);
  assert.doesNotMatch(body, /## Evidence|The builder wrote this|\n## [^\n]+\n\n(?=## )/);
});
