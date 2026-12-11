// Hand-off workflows (DLV-04, src/workflows.ts): at hand-off the factory runs each `handoff.workflows` entry whose
// paths the branch touches (Saolora: Refresh e2e baselines when the web app changed), waits for its run, names the
// files it committed, and stops the card when one fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { ciStart, describeResults, listensToReady, workflowsFor } from '../dist/handoffs.js';
import { factory } from './fakes/factory.mjs';

test('only the workflows whose paths the change touches run', () => {
  const list = [
    { workflow: 'baselines.yml', paths: ['public/**'] },
    { workflow: 'api.yml', paths: ['api/**'] },
    { workflow: 'always.yml' },
  ];
  assert.deepEqual(
    workflowsFor(list, ['public/index.html']).map((w) => w.workflow),
    ['baselines.yml', 'always.yml'],
  );
  assert.equal(
    describeResults([
      { workflow: 'b.yml', url: 'https://x/1', conclusion: 'success', files: ['e2e/a.png'] },
      { workflow: 'c.yml', url: '', conclusion: 'success', files: [] },
    ]),
    '- [b.yml](https://x/1): success; changed `e2e/a.png`\n- [c.yml](#): success; changed no files',
  );
});

const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'page', result: 'pass' }],
};
const push =
  'mkdir -p public && echo x > public/page.html && git add -A && git commit -qm page && git push -q origin HEAD';
const script = (verifiers = 1) => ({
  planner: [{ status: 'ready', summary: 'A page.', impact: 'low' }],
  builder: [{ status: 'built', summary: 'Built it.', pr: 7, run: [push] }],
  reviewer: [{ status: 'clean', summary: 'No blockers.' }],
  verifier: Array(verifiers).fill(pass),
});
const config = {
  handoff: {
    workflows: [
      { workflow: 'baselines.yml', paths: ['public/**'], inputs: { why: 'ui' } },
      { workflow: 'api.yml', paths: ['api/**'] },
    ],
  },
};
// What the baselines workflow does on GitHub: commits refreshed images to the branch.
const refresh = (proj) => {
  const origin = path.join(path.dirname(proj), 'origin.git');
  return `d=$(mktemp -d) && git clone -q ${origin} $d && cd $d && git checkout -q $REF && mkdir -p e2e && echo png > e2e/page.png && git add -A && git -c user.name=bot -c user.email=b@b commit -qm "Refresh e2e baselines" && git push -q origin HEAD`;
};

// The repo's CI, as the seed writes it: `types` decides whether marking a draft ready starts it.
const ciFile = (types) =>
  `mkdir -p .github/workflows && printf 'name: CI\\non:\\n  pull_request:\\n    types: [${types}]\\n  workflow_dispatch:\\njobs: {}\\n' > .github/workflows/ci.yml`;
const listens = ciFile('opened, synchronize, reopened, ready_for_review');
const deaf = ciFile('opened, synchronize, reopened');

test('a workflow runs on the branch at hand-off, the factory waits, and the hand-off names what it changed', async (t) => {
  const f = await factory(script(), { config, seed: [listens], env: { FACTORY_WORKFLOW_POLL_MS: '50' } });
  t.after(f.close);
  f.setGh((s) => (s.workflows = { 'baselines.yml': { run: refresh(f.proj), polls: 2 } }));
  await f.run();
  const c = await f.until('merge');
  const calls = f.ghCalls().filter((a) => a[0] === 'api' && a.join(' ').includes('/actions/workflows/'));
  const dispatch = calls.find((a) => a.some((x) => x.endsWith('/dispatches')));
  assert.ok(dispatch.includes(`ref=${c.branch}`));
  assert.ok(dispatch.includes('inputs[why]=ui'));
  assert.ok(!calls.some((a) => a.join(' ').includes('api.yml')), 'api.yml is for api/** only');
  assert.ok(
    calls.filter((a) => a.some((x) => x.includes('/runs?'))).length >= 3,
    'it waited while the run was in progress',
  );
  const body = f.ghState().prs[7].body;
  assert.match(
    body,
    /### Hand-off workflows\n\n- \[baselines\.yml\]\(https:\/\/github\.com\/me\/app\/actions\/runs\/1\): success; changed `e2e\/page\.png`/,
  );
  assert.match(f.comments().at(-1), /Hand-off workflows:\n- \[baselines\.yml\]/);
});

test('a failing workflow stops the card; "retry" runs it again and hands over', async (t) => {
  const f = await factory(script(), { config, env: { FACTORY_WORKFLOW_POLL_MS: '50' } });
  t.after(f.close);
  f.setGh((s) => (s.workflows = { 'baselines.yml': { conclusion: 'failure' } }));
  await f.run();
  const c = await f.stopped('hand-off workflow failed: baselines.yml');
  assert.match(
    c.waiting.questions[0].text,
    /baselines\.yml ended failure: https:\/\/github\.com\/me\/app\/actions\/runs\/1/,
  );
  assert.equal(c.stage, 'handoff');
  f.setGh((s) => (s.workflows['baselines.yml'] = { conclusion: 'success' }));
  await f.answer('retry');
  await f.until('merge');
  assert.match(f.ghState().prs[7].body, /runs\/2\): success; changed no files/);
});

test('"skip" hands the PR over without the workflow', async (t) => {
  const f = await factory(script(), { config, env: { FACTORY_WORKFLOW_POLL_MS: '50' } });
  t.after(f.close);
  f.setGh((s) => (s.workflows = { 'baselines.yml': { conclusion: 'cancelled' } }));
  await f.run();
  await f.stopped('hand-off workflow failed: baselines.yml');
  await f.answer('skip');
  await f.until('merge');
  assert.match(f.ghState().prs[7].body, /baselines\.yml\]\([^)]*\): cancelled/);
});

test('CI on a hand-off commit: marking a draft ready, handoff.ci, or a stop when nothing would start it', () => {
  assert.equal(listensToReady('on:\n  pull_request:\n    types: [opened, ready_for_review]\n'), true);
  assert.equal(listensToReady('on:\n  pull_request:\n    types: ready_for_review\n'), true);
  assert.equal(listensToReady('on:\n  pull_request:\n  push:\n'), false, 'the default types leave it out');
  assert.equal(listensToReady('on: [pull_request]\n'), false);
  assert.equal(listensToReady('on: : ['), false, 'a file that does not parse');
  const at = (o) => ciStart({ committed: true, draft: true, readyListens: true, ...o });
  assert.equal(at({ committed: false, readyListens: false }), 'none');
  assert.equal(at({}), 'ready');
  assert.equal(at({ ci: 'ci.yml' }), 'ready', 'no second run when ready starts one');
  assert.equal(at({ draft: false, ci: 'ci.yml' }), 'dispatch');
  assert.equal(at({ readyListens: false, ci: 'ci.yml' }), 'dispatch');
  assert.equal(at({ draft: false }), 'missing');
  assert.equal(at({ readyListens: false }), 'missing');
});

const ciDispatches = (f) =>
  f.ghCalls().filter((a) => a[0] === 'api' && a.some((x) => x.endsWith('/actions/workflows/ci.yml/dispatches')));

test('a draft whose CI listens to ready_for_review gets its run from being marked ready, not a dispatch', async (t) => {
  const withCi = { handoff: { ...config.handoff, ci: 'ci.yml' } };
  const f = await factory(script(), { config: withCi, seed: [listens], env: { FACTORY_WORKFLOW_POLL_MS: '50' } });
  t.after(f.close);
  f.setGh((s) => (s.workflows = { 'baselines.yml': { run: refresh(f.proj) }, 'ci.yml': {} }));
  await f.run();
  await f.until('merge');
  assert.equal(f.ghState().prs[7].ready, true);
  assert.equal(ciDispatches(f).length, 0);
});

test('CI that does not listen to ready_for_review is started with handoff.ci after the PR is marked ready', async (t) => {
  const withCi = { handoff: { ...config.handoff, ci: 'ci.yml' } };
  const f = await factory(script(), { config: withCi, seed: [deaf], env: { FACTORY_WORKFLOW_POLL_MS: '50' } });
  t.after(f.close);
  f.setGh((s) => (s.workflows = { 'baselines.yml': { run: refresh(f.proj) }, 'ci.yml': {} }));
  await f.run();
  const c = await f.until('merge');
  const [dispatch, ...more] = ciDispatches(f);
  assert.ok(dispatch?.includes(`ref=${c.branch}`));
  assert.equal(more.length, 0);
  const calls = f.ghCalls().map((a) => a.join(' '));
  assert.ok(
    calls.findIndex((x) => x.startsWith('pr ready')) < calls.findIndex((x) => x.includes('ci.yml/dispatches')),
    'dispatched after the PR is ready',
  );
});

test('with nothing to start CI on the hand-off commit the card stops; handoff.ci added then "retry" hands over', async (t) => {
  const f = await factory(script(), { config, seed: [deaf], env: { FACTORY_WORKFLOW_POLL_MS: '50' } });
  t.after(f.close);
  f.setGh((s) => (s.workflows = { 'baselines.yml': { run: refresh(f.proj) }, 'ci.yml': {} }));
  await f.run();
  const c = await f.stopped('CI would not run on the hand-off commit');
  assert.match(c.waiting.questions[0].text, /`handoff\.ci`/);
  assert.equal(f.ghState().prs[7].ready, false, 'not handed over while CI cannot run');
  const file = path.join(f.proj, 'factory.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...json, handoff: { ...json.handoff, ci: 'ci.yml' } }));
  await f.answer('retry');
  await f.until('merge');
  assert.equal(ciDispatches(f).length, 1);
  assert.equal(
    f.ghCalls().filter((a) => a.some((x) => x.endsWith('/baselines.yml/dispatches'))).length,
    1,
    'the workflow that passed is not run again',
  );
});

test('"skip" hands over without CI when nothing would start it', async (t) => {
  const f = await factory(script(), { config, seed: [deaf], env: { FACTORY_WORKFLOW_POLL_MS: '50' } });
  t.after(f.close);
  f.setGh((s) => (s.workflows = { 'baselines.yml': { run: refresh(f.proj) } }));
  await f.run();
  await f.stopped('CI would not run on the hand-off commit');
  await f.answer('skip');
  await f.until('merge');
  assert.equal(ciDispatches(f).length, 0);
});
