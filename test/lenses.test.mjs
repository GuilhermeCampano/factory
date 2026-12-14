// The Reviewer's depth (DLV-09, src/lenses.ts): the lenses factory.json turns off or adds, and the backstop that keeps
// a finding an earlier round settled from being raised again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { awsGuidanceApplies, awsPlanPrompt, lensPrompt, lensesFor, settledIn, unknownLenses } from '../dist/lenses.js';
import { factory } from './fakes/factory.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.join(HERE, '..', 'plugin', 'skills', 'review');

test('every shipped lens has its reviewer file, and the skill names it', () => {
  const skill = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  for (const l of lensesFor(undefined)) {
    assert.ok(fs.existsSync(path.join(SKILL, 'reviewers', l.file)), `${l.file} exists`);
    assert.ok(skill.includes(`\`${l.file}\``), `the skill names ${l.file}`);
  }
  assert.match(skill, /## 6\. The walkthrough for the owner/);
  assert.match(skill, /<!-- factory:walkthrough -->/, 'one walkthrough per PR, found by its marker');
  assert.match(skill, /edit it in place/);
  assert.match(skill, /Mermaid/);
  for (const part of [
    'What it is for',
    'Walk through it',
    'Look closely here',
    'How to test it by hand',
    'Left for later',
  ])
    assert.ok(skill.includes(`**${part}.**`), part);
});

test('factory.json turns lenses off and adds the repo’s own', () => {
  assert.equal(lensPrompt(undefined), '', 'nothing to say when the repo keeps the defaults');
  assert.equal(lensesFor({}).length, 5);
  const review = { off: ['structure', 'blind'], add: [{ name: 'i18n', file: 'docs/review/i18n.md' }] };
  assert.deepEqual(
    lensesFor(review).map((l) => l.name),
    ['edge cases', 'verification gap', 'acceptance', 'i18n'],
  );
  const p = lensPrompt(review);
  assert.match(p, /- i18n: `docs\/review\/i18n\.md` \(from the repo root\), always/);
  assert.match(p, /- edge cases: `reviewers\/edge-cases\.md`/);
  assert.match(p, /Turned off: structure, blind\./);
  assert.deepEqual(unknownLenses({ off: ['blind', 'vibes'] }), ['vibes']);
});

test('a finding is settled only by the same place and claim, with an outcome', () => {
  const rounds = [
    {
      round: 1,
      date: '2026-12-01',
      reviewers: 'solo',
      fixed: 'x',
      findings: [
        {
          id: 'B1',
          bucket: 'blocker',
          text: 'Empty list throws.',
          where: 'src/a.js:3',
          verdict: 'rejected: guarded upstream',
        },
        { id: 'N1', bucket: 'nit', text: 'Typo.', where: 'src/a.js:9', verdict: 'posted' },
      ],
    },
  ];
  assert.deepEqual(settledIn(rounds, { text: 'empty  list `throws`.', where: 'src/a.js:3' }), {
    round: 1,
    verdict: 'rejected: guarded upstream',
  });
  assert.equal(settledIn(rounds, { text: 'Empty list throws.', where: 'src/a.js:4' }), null, 'another line');
  assert.equal(settledIn(rounds, { text: 'Empty list throws.' }), null, 'no place, no match');
  assert.equal(settledIn(rounds, { text: 'Typo.', where: 'src/a.js:9' }), null, 'a posted nit settles nothing');
});

const plan = { status: 'ready', summary: 'Sort.', impact: 'low' };
const pass = {
  status: 'pass',
  summary: 'Passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};

test('a blocker an earlier round rejected is not sent to the Builder again', async (t) => {
  const blocker = { bucket: 'blocker', text: 'Empty list throws.', where: 'src/a.js:3' };
  const f = await factory(
    {
      planner: [plan],
      builder: [
        { status: 'built', summary: 'Built.', pr: 7 },
        { status: 'fixed', summary: 'Kept it.', rejected: [{ id: 'B1', why: 'guarded upstream' }] },
      ],
      reviewer: [
        { status: 'blockers', summary: 'One.', reviewers: ['blind'], findings: [blocker] },
        // Round 2 raises the same finding again: the factory leaves it out, and with nothing left the card goes on.
        { status: 'blockers', summary: 'Again.', reviewers: ['blind'], findings: [blocker] },
      ],
      verifier: [pass],
    },
    { config: { review: { off: ['structure'] } } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 2, 'one build, one fix');
  const reviews = f.sessions().filter((s) => s.agent === 'reviewer');
  assert.match(reviews[0].prompt, /Turned off: structure\./);
  assert.match(reviews[0].prompt, /Evidence page, once the Verifier has run: http:\/\/localhost:\d+\/evidence\?n=1/);
  const log = await f.api('GET', '/api/activity');
  assert.ok(log.some((e) => /Left out 1 finding an earlier round settled: src\/a\.js:3\./.test(e.text)));
});

test('AWS guidance: a lens that runs only when the diff touches the repo’s paths (awsGuidance.paths)', () => {
  const aws = { paths: ['apps/api/**', 'infra/**'] };
  assert.equal(awsGuidanceApplies(undefined, ['apps/api/x.py']), false, 'off when unset');
  assert.equal(awsGuidanceApplies({ paths: [] }, ['apps/api/x.py']), false, 'off when empty');
  assert.equal(awsGuidanceApplies(aws, ['apps/web/src/a.ts', 'README.md']), false, 'no path matches');
  assert.equal(awsGuidanceApplies(aws, ['apps/web/a.ts', 'infra/terraform/main.tf']), true);
  assert.equal(awsGuidanceApplies(aws, ['apps/api/src/x/y.py']), true);
  assert.equal(
    lensesFor(undefined).some((l) => l.name === 'aws guidance'),
    false,
    'never in the default list',
  );
  assert.equal(lensPrompt(undefined, false), '', 'a repo without the feature hears nothing');
  assert.equal(lensesFor(undefined, true).at(-1).name, 'aws guidance');
  assert.match(lensPrompt(undefined, true), /aws guidance: `reviewers\/aws-guidance\.md`/);
  assert.match(lensPrompt({ off: ['structure'] }, true), /Turned off: structure/);
  const skill = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.ok(fs.existsSync(path.join(SKILL, 'reviewers', 'aws-guidance.md')));
  assert.ok(skill.includes('`aws-guidance.md`'), 'the skill names the lens file');
  assert.equal(awsPlanPrompt(undefined), '');
  assert.match(awsPlanPrompt(aws), /apps\/api\/\*\*, infra\/\*\*/);
});

test('the lens and the prompts treat AWS text as data and never touch an account', () => {
  const read = (f) => fs.readFileSync(path.join(HERE, '..', f), 'utf8');
  for (const f of [
    'plugin/skills/review/reviewers/aws-guidance.md',
    'plugin/skills/plan/SKILL.md',
    'plugin/skills/architecture/SKILL.md',
    'agents/planner.md',
    'agents/reviewer.md',
  ]) {
    const t = read(f);
    assert.match(t, /reference data/i, `${f} says guidance is data`);
    assert.match(t, /never (call|follow)[^.]*(instruction|account)/i, f);
    assert.match(t, /CLAUDE\.md/, `${f} weighs it against the repo`);
  }
  assert.match(read('plugin/skills/review/reviewers/aws-guidance.md'), /blocker.*clearly says/s);
  assert.match(read('plugin/skills/plan/SKILL.md'), /AWS guidance consulted:/);
});
