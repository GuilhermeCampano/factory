// The Builder's depth (DLV-08, src/buildgate.ts): a spec too big to build whole or found wrong goes back to the
// Planner, the Builder's own review is a round in the spec's Review log, and repo rules are reported in the PR.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { rulesSection, sizeProblem, unaddressed, withRules } from '../dist/buildgate.js';
import { factory } from './fakes/factory.mjs';

const plan = (extra = {}) => ({ status: 'ready', summary: 'Sort by title.', impact: 'low', ...extra });
const built = (extra = {}) => ({ status: 'built', summary: 'Built it.', pr: 7, ...extra });
const clean = { status: 'clean', summary: 'No blockers.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
const RULES = ['Check screens at 390x844 and 1280x800.', 'Learner-facing strings are catalog keys.'];

test('the size limit, the rules the Builder did not account for, and the PR section', () => {
  assert.equal(sizeProblem(12, undefined), null, 'the default limit is 12 tasks');
  assert.match(sizeProblem(13, undefined), /13 tasks, over the limit of 12/);
  assert.match(sizeProblem(3, 2), /over the limit of 2/);
  const said = [{ rule: '  check screens at 390x844 and 1280x800. ', how: 'Screenshots at both widths in the PR.' }];
  assert.deepEqual(unaddressed(RULES, said), [RULES[1]], 'matched without regard to case or spacing');
  assert.deepEqual(unaddressed(RULES, [{ rule: RULES[0], how: ' ' }]), RULES, 'an empty how does not count');
  const section = rulesSection(RULES, said);
  assert.match(section, /^## Repo rules\n\n- \*\*Check screens.*\*\* Screenshots at both widths/);
  assert.match(section, /catalog keys\.\*\* _The Builder did not say/);
  const body = withRules('What changed.\n\n## Repo rules\n\n- old\n\n## Evidence\n\nH1', section);
  assert.equal(body.match(/## Repo rules/g).length, 1, 'an earlier section is replaced');
  assert.match(body, /## Evidence\n\nH1\n\n## Repo rules/);
});

test('a spec over maxTasks goes back to the Planner before the Builder starts', async (t) => {
  const f = await factory(
    {
      planner: [
        plan({ tasks: 3 }),
        // The respec: the Planner cuts the spec to one task.
        plan({ run: ["sed -i '/^- \\[ \\] [23] /d' docs/specs/*.md && git commit -qam 'docs: respec' --no-verify"] }),
      ],
      builder: [built()],
      reviewer: [clean],
      verifier: [pass],
    },
    { config: { maxTasks: 2 } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const runs = f.sessions().map((s) => s.agent);
  assert.deepEqual(
    runs,
    ['planner', 'planner', 'builder', 'reviewer', 'verifier'],
    'no Builder session on the big spec',
  );
  const respec = f.sessions()[1];
  assert.match(
    respec.prompt,
    /Job: respec\. The Builder sent the spec back without building it:\n\nThe spec has 3 tasks/,
  );
  assert.equal(respec.resume, 'fake-planner-1', 'in the Planner’s own session');
  const log = await f.api('GET', '/api/activity');
  assert.ok(log.some((e) => /Sent the spec back to the Planner: The spec has 3 tasks/.test(e.text)));
});

test('the Builder sends a wrong spec back; the third time the card stops for the owner', async (t) => {
  const wrong = {
    status: 'respec',
    summary: 'AC2 and task 1 disagree.',
    findings: [{ bucket: 'blocker', text: 'AC2 says A, task 1 says B', where: 'spec' }],
  };
  const f = await factory({ planner: [plan(), plan(), plan()], builder: [wrong, wrong, wrong] });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('spec sent back again');
  assert.match(c.waiting.questions[0].text, /sent this spec back 2 times/);
  const planners = f.sessions().filter((s) => s.agent === 'planner');
  assert.equal(planners.length, 3);
  assert.match(planners[1].prompt, /AC2 and task 1 disagree\.\n\n- AC2 says A, task 1 says B \(spec\)/);
});

test('the Builder’s own review is a round in the Review log, and the PR reports the repo rules', async (t) => {
  const self = built({
    reviewers: ['builder: edge cases', 'builder: verification gaps'],
    findings: [
      { bucket: 'blocker', text: 'An empty list threw.', where: 'src/a.js:3' },
      { bucket: 'deferred', text: 'Sorting is locale-blind.', settle: 'Decide on a collation.' },
    ],
    rules: [{ rule: RULES[0], how: 'Screenshots at both widths.' }],
  });
  const f = await factory(
    { planner: [plan()], builder: [self], reviewer: [clean], verifier: [pass] },
    { config: { persistentFacts: RULES } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  assert.match(f.sessions()[1].prompt, /Repo rules \(factory\.json `persistentFacts`\), follow each:\n- Check screens/);
  assert.match(f.sessions()[2].prompt, /Repo rules/, 'the Reviewer gets them too');
  const body = f.ghState().prs['7'].body;
  assert.match(body, /## Repo rules\n\n- \*\*Check screens at 390x844 and 1280x800\.\*\* Screenshots at both widths\./);
  assert.match(body, /catalog keys\.\*\* _The Builder did not say/);
  const wt = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards['1'].worktree;
  const specs = path.join(wt, 'docs/specs');
  const spec = fs.readFileSync(path.join(specs, fs.readdirSync(specs)[0]), 'utf8');
  assert.match(spec, /### Round 1 · .*\nReviewers: builder: edge cases, builder: verification gaps/);
  assert.match(spec, /B1 .*An empty list threw.*fixed/);
  assert.match(spec, /D1 .*Sorting is locale-blind.*logged as DW-1/);
});

// SYNC-05: the hand-off makes sure the PR closes its issue on merge.
const { closesIssue, withCloses } = await import('../dist/buildgate.js');
test('a PR body gets `Closes #n` unless it already names the issue with a closing keyword', () => {
  assert.equal(closesIssue('Fixes #12', 12), true);
  assert.equal(closesIssue('resolved: #12.', 12), true);
  assert.equal(closesIssue('Closes #123', 12), false);
  assert.equal(closesIssue('See #12', 12), false);
  assert.equal(withCloses('Body.\n', 12), 'Body.\n\nCloses #12');
  assert.equal(withCloses('Body. closes #12', 12), 'Body. closes #12');
});
