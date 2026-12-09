// The whole pipeline on fakes: a scripted Agent SDK (test/fakes/sdk.mjs) and a fake `gh` (test/fakes/gh.mjs),
// in a real git repo with a bare origin. Every stage transition, stop, answer and fix round, and no real model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const FAKES = path.join(import.meta.dirname, 'fakes');
const SERVER = path.join(import.meta.dirname, '../dist/server.js');
let nextPort = 4600;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

// A repo with one open issue per entry of `issues`, the crew scripted by `script`, and the factory serving it.
async function factory(
  script,
  { issues = [{ number: 1, title: 'Sort the list', labels: [] }], maxFixRounds = 2 } = {},
) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-pipe-'));
  const origin = path.join(tmp, 'origin.git'),
    proj = path.join(tmp, 'proj'),
    bin = path.join(tmp, 'bin');
  const ghDir = path.join(tmp, 'gh');
  for (const d of [bin, ghDir]) fs.mkdirSync(d);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, proj);
  for (const [k, v] of [
    ['user.email', 'test@example.com'],
    ['user.name', 'Test'],
  ])
    git(proj, 'config', k, v);
  fs.writeFileSync(path.join(proj, 'README.md'), '# app\n');
  fs.writeFileSync(path.join(proj, '.gitignore'), '.factory/\n');
  fs.writeFileSync(
    path.join(proj, 'factory.json'),
    JSON.stringify({ repo: 'me/app', base: 'main', verify: ['npm test'], maxFixRounds }),
  );
  git(proj, 'add', '.');
  git(proj, 'commit', '-q', '-m', 'init');
  git(proj, 'push', '-q', 'origin', 'main');
  fs.symlinkSync(path.join(FAKES, 'gh.mjs'), path.join(bin, 'gh'));
  fs.writeFileSync(
    path.join(ghDir, 'state.json'),
    JSON.stringify({ repo: 'me/app', issues: issues.map((i) => ({ body: '', comments: [], ...i })), prs: {} }),
  );
  const scriptFile = path.join(tmp, 'script.json'),
    agentLog = path.join(tmp, 'agents.jsonl');
  fs.writeFileSync(scriptFile, JSON.stringify(script));
  fs.writeFileSync(agentLog, '');
  const port = nextPort++;
  const server = spawn(process.execPath, ['--import', path.join(FAKES, 'register.mjs'), SERVER, proj], {
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      FACTORY_PORT: String(port),
      FAKE_GH: ghDir,
      FAKE_AGENT_SCRIPT: scriptFile,
      FAKE_AGENT_LOG: agentLog,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', (d) => (stderr += d));
  await new Promise((ok, fail) => {
    server.stdout.on('data', (d) => String(d).includes('http://') && ok());
    server.on('exit', () => fail(new Error(`server exited: ${stderr}`)));
  });
  const api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return r.json();
  };
  const ghState = () => JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8'));
  const f = {
    api,
    ghState,
    setGh: (fn) => {
      const s = ghState();
      fn(s);
      fs.writeFileSync(path.join(ghDir, 'state.json'), JSON.stringify(s));
    },
    sessions: () =>
      fs
        .readFileSync(agentLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    left: () => JSON.parse(fs.readFileSync(scriptFile, 'utf8')),
    card: (n = 1) => api('GET', `/api/card?n=${n}`),
    run: (n = 1) => api('POST', `/api/run?n=${n}`, {}),
    answer: (text, n = 1) => api('POST', `/api/answer?n=${n}`, { text }),
    // Wait until the card reaches `want` (a stage name, or a predicate on the card), failing on an error.
    until: async (want, n = 1) => {
      const ok = typeof want === 'function' ? want : (c) => c.stage === want && !c.working;
      for (let i = 0; i < 200; i++) {
        const c = await f.card(n);
        if (ok(c)) return c;
        if (c.error) throw new Error(`card #${n} failed: ${c.error}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`card #${n} never got there: ${JSON.stringify(await f.card(n))}`);
    },
    // A stop shows on the board before its comment and label reach GitHub: wait for those too.
    stopped: async (title, n = 1) => {
      const c = await f.until((c) => c.waiting?.title === title && !c.working, n);
      await f.eventually(() =>
        ghState()
          .issues.find((i) => i.number === n)
          .labels.includes('factory:needs-human'),
      );
      return c;
    },
    eventually: async (ok) => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(ok());
    },
    comments: (n = 1) =>
      ghState()
        .issues.find((i) => i.number === n)
        .comments.map((c) => c.body),
    close: () => {
      server.kill();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
  return f;
}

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
  assert.match(pr.body, /^The builder wrote this\.\n\n## Evidence\n\nH1 passed\./);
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

test('a reply on the GitHub issue releases a stop', async (t) => {
  const q = { status: 'questions', summary: '?', questions: [{ text: 'Which order?', options: ['title', 'date'] }] };
  const f = await factory({ planner: [q, plan()], builder: [built], reviewer: [clean], verifier: [pass] });
  t.after(f.close);
  await f.run();
  await f.stopped('plan questions');
  f.setGh((s) => s.issues[0].comments.push({ body: '1b', createdAt: new Date(Date.now() + 1000).toISOString() }));
  await f.api('POST', '/api/auto', { on: true }); // turning Auto on runs a tick now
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
  assert.match(f.sessions().filter((s) => s.agent === 'builder')[1].prompt, /- B1: an empty cart pays/);
  assert.equal(c.fixRounds, 1);
  assert.deepEqual(
    f.left(),
    { planner: [], builder: [], reviewer: [], verifier: [] },
    'every scripted answer was used',
  );
});
