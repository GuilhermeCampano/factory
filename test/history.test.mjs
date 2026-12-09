// The spec's history (FMT-02): the factory writes status, review_round, the Review log and the Run result as a card
// moves, as commits on its branch, pushed at hand-off. The result must pass the spec schema.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { factory } from './fakes/factory.mjs';
import { checkText } from '../dist/format.js';
import { readSpecLog } from '../dist/speclog.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const SPEC = 'docs/specs/issue-1-sort-the-list.md';
const BRANCH = 'feature/issue-1-sort-the-list';

function v1Spec() {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-spec-')), 'spec.md');
  fs.writeFileSync(
    f,
    [
      '---',
      'format: factory/spec@1',
      "issue: '#1'",
      'title: Sort the list',
      'impact: low',
      'impact_reason: Only the order changes.',
      'status: planned',
      "baseline: '0000000'",
      'review_round: 0',
      'updated: 2026-12-01',
      '---',
      '# Sort the list (#1)',
      '',
      '## Why',
      'The list is hard to scan.',
      '',
      '## QA matrix',
      '- [ ] H1 sorted → by title (check: unit)',
      '',
    ].join('\n'),
  );
  return f;
}

const push = (msg) => `echo ${msg} >> README.md && git commit -qam ${msg} && git push -q origin HEAD`;
const planWith = (src) => ({
  status: 'ready',
  summary: 'Sort by title.',
  impact: 'low',
  run: [`mkdir -p docs/specs && cp ${src} ${SPEC} && git add -A && git commit -qm spec`],
});
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', check: 'unit', result: 'pass', proof: 'test ok' }],
};

test('reviews, fixes and the hand-off are written to the spec, which still passes its schema', async (t) => {
  const f = await factory({
    planner: [planWith(v1Spec())],
    builder: [
      { status: 'built', summary: 'Built it.', pr: 7, run: [push('built')] },
      {
        status: 'fixed',
        summary: 'Fixed the off-by-one.',
        rejected: [{ id: 'B2', why: 'out of scope' }],
        run: [push('f1')],
      },
      { status: 'fixed', summary: 'Sorted   by title\nnow.', run: [push('f2')] },
    ],
    reviewer: [
      {
        status: 'blockers',
        summary: 'Two blockers.',
        reviewers: ['blind', 'acceptance'],
        findings: [
          { bucket: 'blocker', text: 'off by one at the end', where: 'src/list.js:3' },
          { bucket: 'blocker', text: 'rename the helper' },
          { bucket: 'nit', text: 'typo in a comment', where: 'src/list.js:1' },
          { bucket: 'pre-existing', text: 'no test for empty lists' },
        ],
      },
      { status: 'clean', summary: 'Clean.', reviewers: ['solo'] },
      { status: 'clean', summary: 'Clean.' },
    ],
    verifier: [
      { status: 'fail', summary: 'H1 failed.', items: ['build: H1 the list is not sorted'], cases: pass.cases },
      pass,
    ],
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');

  // The builder's first fix got the blockers by id.
  const fixes = f.sessions().filter((s) => s.agent === 'builder' && /Job: fix/.test(s.prompt));
  assert.match(fixes[0].prompt, /- B1: off by one at the end \(src\/list\.js:3\)\n- B2: rename the helper/);
  assert.match(fixes[1].prompt, /- V1: build: H1 the list is not sorted/);

  // What the hand-off pushed.
  const text = git(f.origin, 'show', `${BRANCH}:${SPEC}`) + '\n';
  assert.deepEqual(checkText(text).problems, []);
  assert.match(text, /^status: done$/m);
  assert.match(text, /^review_round: 4$/m);
  const { log } = readSpecLog(text);
  const rounds = log.reviewLog.map((r) => [
    r.round,
    r.reviewers,
    r.findings.map((x) => `${x.id} ${x.verdict}`),
    r.fixed,
  ]);
  assert.deepEqual(rounds, [
    [
      1,
      ['blind', 'acceptance'],
      ['B1 fixed', 'B2 rejected: out of scope', 'N1 posted', 'P1 posted'],
      'Fixed the off-by-one.',
    ],
    [2, 'solo', [], 'nothing'],
    [3, ['verifier'], ['V1 fixed'], 'Sorted by title now.'],
    [4, 'solo', [], 'nothing'],
  ]);
  assert.equal(log.reviewLog[0].findings[0].where, 'src/list.js:3');
  assert.deepEqual(
    { ...log.runResult, line: 0 },
    { line: 0, score: '1 / 1 passed', pr: '#7', evidence: '.factory/evidence/1/evidence.json', fixRounds: 2 },
  );
  // The Run result stays the last section.
  assert.ok(text.indexOf('## Review log') < text.indexOf('## Run result'));
  assert.match(text, /## Run result\n\nScore: 1 \/ 1 passed\n/);

  // One commit per change, in order, on the branch.
  const commits = git(f.origin, 'log', '--format=%s', '--reverse', `main..${BRANCH}`)
    .split('\n')
    .filter((s) => s.startsWith('docs(spec)'));
  assert.deepEqual(commits, [
    'docs(spec): status building',
    'docs(spec): status in-review',
    'docs(spec): review log',
    'docs(spec): review log',
    'docs(spec): status verifying',
    'docs(spec): review log',
    'docs(spec): status in-review',
    'docs(spec): review log',
    'docs(spec): status verifying',
    'docs(spec): run result',
  ]);
});

test("the owner's answer to a reviewer's question is fixed in the same round", async (t) => {
  const f = await factory(
    {
      planner: [planWith(v1Spec())],
      builder: [
        { status: 'built', summary: 'Built it.', pr: 7, run: [push('built')] },
        { status: 'fixed', summary: 'Did what the owner said.', run: [push('owner')] },
      ],
      reviewer: [
        {
          status: 'questions',
          summary: 'Which order?',
          findings: [{ bucket: 'question', text: 'title or date order?' }],
          questions: [{ text: 'Which order?', options: ['title', 'date'], recommended: 0 }],
        },
        { status: 'clean', summary: 'Clean.' },
      ],
      verifier: [pass],
    },
    { maxFixRounds: 2 },
  );
  t.after(f.close);
  await f.run();
  await f.stopped('review questions');
  await f.answer('title');
  await f.until('merge');
  const text = git(f.origin, 'show', `${BRANCH}:${SPEC}`) + '\n';
  const first = readSpecLog(text).log.reviewLog[0];
  assert.equal(first.reviewers, 'solo');
  assert.deepEqual(
    first.findings.map((x) => `${x.id} ${x.bucket} ${x.verdict}`),
    ['Q1 question fixed'],
  );
  const fix = f.sessions().find((s) => s.agent === 'builder' && /Job: fix/.test(s.prompt));
  assert.match(fix.prompt, /- Q1: title or date order\?\n- The owner decided: title/);
  assert.deepEqual(checkText(text).problems, []);
});

test('an invalid spec goes back to the Planner once, then stops the card with the errors (FMT-05)', async (t) => {
  const old = (tag) => ({
    status: 'ready',
    summary: 'Sort by title.',
    impact: 'low',
    spec: false,
    run: [
      `mkdir -p docs/specs && printf '# Old spec ${tag}\\n\\nImpact: low.\\n' > ${SPEC} && git add -A && git commit -qm spec`,
    ],
  });
  const f = await factory({ planner: [old(1), old(2)], builder: [], reviewer: [], verifier: [] });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('spec invalid');
  const [first, second] = f.sessions().filter((s) => s.agent === 'planner');
  assert.match(second.prompt, new RegExp(`^Your spec \`${SPEC}\` fails \`factory validate\``));
  assert.match(second.prompt, new RegExp(`${SPEC}:1: format/frontmatter: no frontmatter`));
  assert.equal(second.resume, first.resume ?? 'fake-planner-1');
  assert.match(c.waiting.questions[0].text, /still fails validation after one fix/);
  assert.match(f.comments().at(-1), /^Factory · needs you · spec invalid/);
  assert.equal(c.stage, 'plan', 'nothing reached Build');
  // A spec from before v1 never gets the factory's history commits.
  const { worktree } = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1];
  assert.equal(git(worktree, 'log', '--format=%s').includes('docs(spec)'), false);
});

test('a Planner that fixes its spec on the second go carries on to Build', async (t) => {
  const bad = {
    status: 'ready',
    summary: 'Sort by title.',
    impact: 'low',
    run: [
      `mkdir -p docs/specs && cp ${v1Spec()} ${SPEC} && sed -i 's/status: planned/status: drafted/' ${SPEC} && git add -A && git commit -qm spec`,
    ],
  };
  const good = {
    status: 'ready',
    summary: 'Sort by title.',
    impact: 'low',
    run: [`sed -i 's/status: drafted/status: planned/' ${SPEC} && git commit -qam fix`],
  };
  const f = await factory({
    planner: [bad, good],
    builder: [{ status: 'built', summary: 'Built it.', pr: 7, run: [push('built')] }],
    reviewer: [{ status: 'clean', summary: 'Clean.' }],
    verifier: [pass],
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const second = f.sessions().filter((s) => s.agent === 'planner')[1];
  assert.match(second.prompt, /spec#\/properties\/status\/enum: `status` must be one of/);
});
