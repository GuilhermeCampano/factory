// Correct course (PLAN-10): the change step (`factory idea <slug> --change`) lists what a change to an epic in flight
// touches (`factory impact`, src/impact.ts), and stops each card in flight with the change named (src/change.ts): the
// owner plans it again against the new docs, and the Builder brings the old branch and PR to the new spec, or lets it
// carry on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { headingsOf, impactOf, nextDecision, renderImpact, standingOf } from '../dist/impact.js';
import { factory } from './fakes/factory.mjs';

const EPIC = `---
format: factory/epic@1
code: PAY
title: Payments
status: building
impact: high
issue: '#1'
created: 2026-12-02
updated: 2026-12-07
---
# Payments

## Idea

Sellers get paid on time.

## Decisions

- D1. Weekly payouts first? Yes (owner).
- D2. One ledger table? Yes (recommended, accepted).

## Stories

| Code | Issue | Title | Layer | Serves | Depends on |
| --- | --- | --- | --- | --- | --- |
| PAY-01 | #2 | Payout list | ui | FR-14 | |
| PAY-02 | #3 | Payout job | api | FR-15 | PAY-01 |
| PAY-03 | #4 | Payout email | api | FR-16 | PAY-02 |
| PAY-04 | #5 | Payout export | ui | FR-17 | PAY-01 |

## Open questions

None.
`;

const spec = (status) => `---\nformat: factory/spec@1\nstatus: ${status}\n---\n# Spec\n`;

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('docs/epics/pay.md', EPIC);
  put('docs/epics/pay/forge.md', '# Forge\n\n## Verdict\n\nGo.\n');
  put('docs/product/PRD.md', '# PRD\n\n## Payments\n\n### FR-14\n\n```md\n## not a heading\n```\n');
  put('docs/specs/issue-2-payout-list.md', spec('done'));
  put('docs/specs/issue-4-payout-email.md', spec('planned'));
  put('.factory/state.json', JSON.stringify({ cards: { 3: { stage: 'review' }, 2: { stage: 'done' } } }));
  return root;
}

test('headings, the next decision and where a story stands', () => {
  assert.deepEqual(headingsOf('---\na: 1\n---\n# T\n## A\n### B\n```\n## C\n```\n## D\n'), ['A', '  B', 'D']);
  assert.equal(nextDecision(EPIC), 'D3');
  assert.equal(nextDecision('## Decisions\n\nNone yet.\n'), 'D1');
  assert.equal(standingOf('done', ''), 'built');
  assert.equal(standingOf('', 'done'), 'built');
  assert.equal(standingOf('review', 'in-review'), 'in flight');
  assert.equal(standingOf('', 'building'), 'in flight');
  assert.equal(standingOf('split', ''), 'not built');
  assert.equal(standingOf('', 'planned'), 'not built');
  assert.equal(standingOf('', ''), 'not built');
});

test('factory impact lists every doc section and every story by where it stands', () => {
  const root = repo();
  const x = impactOf(root, 'pay');
  assert.equal(x.code, 'PAY');
  assert.equal(x.issue, '#1');
  assert.equal(x.nextDecision, 'D3');
  assert.deepEqual(
    x.docs.map((d) => [d.kind, d.path]),
    [
      ['epic', 'docs/epics/pay.md'],
      ['forge', 'docs/epics/pay/forge.md'],
      ['prd', 'docs/product/PRD.md'],
    ],
  );
  assert.deepEqual(x.docs[2].sections, ['Payments', '  FR-14']);
  assert.deepEqual(
    x.stories.map((s) => [s.code, s.standing, s.spec]),
    [
      ['PAY-01', 'built', 'docs/specs/issue-2-payout-list.md'],
      ['PAY-02', 'in flight', null],
      ['PAY-03', 'not built', 'docs/specs/issue-4-payout-email.md'],
      ['PAY-04', 'not built', null],
    ],
  );
  const text = renderImpact(x);
  assert.match(text, /recorded as D3/);
  assert.match(
    text,
    /## Not built \(2\)[\s\S]*PAY-03 #4 Payout email: docs\/specs\/issue-4-payout-email\.md \(planned\)/,
  );
  assert.match(text, /## In flight \(1\)[\s\S]*PAY-02 #3 Payout job: no spec yet, card in review/);
  assert.match(text, /## Built \(1\)[\s\S]*PAY-01 #2/);
  assert.equal(impactOf(root, 'nope'), null);
});

test('the impact CLI', () => {
  const root = repo();
  const cli = (...a) =>
    spawnSync('node', [path.resolve('dist/server.js'), 'impact', ...a], { cwd: root, encoding: 'utf8' });
  const r = cli('pay');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /What a change to PAY can touch/);
  assert.equal(JSON.parse(cli('pay', '--json').stdout).stories.length, 4);
  assert.equal(cli('nope').status, 2);
  assert.equal(cli().status, 2);
});

const changed = (by) => (s) => {
  const i = s.issues.find((x) => x.number === 1);
  i.body += '\n\nSpec changed: D3 payouts go out daily, not weekly (PR #40)';
  i.labels.push('factory:change');
  i.events = [...(i.events ?? []), { event: 'labeled', label: { name: 'factory:change' }, actor: { login: by } }];
};

test('a change stops the card in flight, naming it, and a replan rebuilds its branch and PR', async (t) => {
  const f = await factory({
    planner: [
      { status: 'ready', summary: 'Weekly payouts.', impact: 'low' },
      { status: 'ready', summary: 'Daily payouts.', impact: 'low' },
    ],
    builder: [
      { status: 'question', pr: 5, summary: 'Half built.', questions: [{ text: 'Which day?', options: ['Mon'] }] },
      { status: 'built', pr: 5, summary: 'Rebuilt for daily payouts.' },
    ],
  });
  t.after(f.close);
  await f.run(1);
  await f.stopped('build question');
  // Someone who is not an owner adds the label: nothing happens.
  f.setGh(changed('stranger'));
  await f.api('POST', '/api/auto', { on: true });
  await f.api('POST', '/api/auto', { on: false });
  assert.equal((await f.card()).waiting.title, 'build question');
  // The change step, run by the owner, labels it: the card stops on the change instead.
  f.setGh(
    (s) => (s.issues[0].events = [{ event: 'labeled', label: { name: 'factory:change' }, actor: { login: 'me' } }]),
  );
  await f.api('POST', '/api/auto', { on: true });
  const c = await f.stopped('the plan changed: D3 payouts go out daily, not weekly (PR #40)');
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(c.waiting.kind, 'change');
  assert.equal(c.stage, 'build');
  assert.match(c.waiting.questions[0].text, /while this card was in build/);
  // The stop's comment goes up right after the stop.
  await f.eventually(() => /^Factory · needs you · the plan changed: D3/.test(f.comments(1).at(-1) ?? ''));
  // Plan it again: back to Plan with the change, then the Builder rebuilds the same PR.
  await f.answer('a');
  await f.until((x) => x.stage === 'review' || x.error);
  const [, , replan, rebuild] = f.sessions();
  assert.equal(replan.agent, 'planner');
  assert.match(replan.prompt, /Job: replan[\s\S]*plan changed: D3 payouts go out daily[\s\S]*Merge the base branch/);
  assert.equal(rebuild.agent, 'builder');
  assert.match(rebuild.prompt, /Job: rebuild\. The plan changed after you built: PR #5/);
  assert.ok(!f.ghState().issues[0].labels.includes('factory:change'), 'the label comes off once answered');
  const saved = () => JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1];
  await f.eventually(() => saved().rebuild === false); // the next build is a plain one again
  assert.equal(saved().approved, false);
});

test('a change interrupts the agent at work, and the owner can let the card carry on', async (t) => {
  const f = await factory({
    planner: [{ status: 'ready', summary: 'Weekly payouts.', impact: 'low' }],
    builder: [{ hang: true }, { status: 'built', pr: 6, summary: 'Built as planned.' }],
  });
  t.after(f.close);
  await f.run(1);
  await f.until((x) => x.stage === 'build' && x.working);
  f.setGh(changed('me'));
  await f.api('POST', '/api/auto', { on: true });
  await f.api('POST', '/api/auto', { on: false });
  const c = await f.stopped('the plan changed: D3 payouts go out daily, not weekly (PR #40)');
  assert.equal(c.stage, 'build');
  await f.answer('b');
  await f.until((x) => x.stage === 'review' || x.error);
  // The Reviewer may already have started by now: look at the Builder's sessions only.
  const builds = f.sessions().filter((s) => s.agent === 'builder');
  assert.equal(builds.length, 2, 'the Builder carried on in a second session');
  assert.doesNotMatch(builds[1].prompt, /Job: rebuild/);
  // Stopped once per change: the same line does not stop it again.
  const saved = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1];
  assert.equal(saved.changeSeen, 'D3 payouts go out daily, not weekly (PR #40)');
});
