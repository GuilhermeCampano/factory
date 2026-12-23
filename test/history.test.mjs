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
import { lensCounts, plainReview } from '../dist/lenses.js';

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
          {
            bucket: 'pre-existing',
            text: 'No test for empty lists.',
            where: 'src/list.js:9',
            settle: 'Add a test for an empty list.',
          },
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
      ['B1 fixed', 'B2 rejected: out of scope', 'N1 posted', 'P1 logged as DW-1'],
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
  // The pre-existing finding is now an open item in the deferred-work log, on the branch, and it validates.
  const item = git(f.origin, 'show', `${BRANCH}:docs/deferred/DW-1.md`) + '\n';
  assert.deepEqual(checkText(item).problems, []);
  assert.match(item, /^kind: pre-existing\nstatus: open\nfound: '#7'\nround: 1\nwhere: src\/list\.js:9$/m);
  assert.match(
    item,
    /^# DW-1: No test for empty lists\n\n## Problem\nNo test for empty lists\.\n\n## Settles it\nAdd a test for an empty list\.\n$/m,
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

test('an open deferred item the code map touches must be listed; one taken in is resolved at hand-off (FMT-07)', async (t) => {
  const item = (n, where) =>
    [
      '---',
      'format: factory/deferred@1',
      `id: DW-${n}`,
      'kind: deferred',
      'status: open',
      "found: '#3'",
      'round: 1',
      `where: ${where}`,
      'created: 2026-12-01',
      'updated: 2026-12-01',
      '---',
      `# DW-${n}: Old problem`,
      '',
      '## Problem',
      'It rounds.',
      '',
      '## Settles it',
      'Integer cents.',
      '',
    ].join('\n');
  const withMap = (extra) =>
    fs.readFileSync(v1Spec(), 'utf8') + `\n## Code map\n- \`src/money.js\` – the sums\n${extra}`;
  const write = (text) => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-spec-')), 'spec.md');
    fs.writeFileSync(f, text);
    return f;
  };
  // The base branch already holds DW-4 (open, in src/money.js) and DW-9 (elsewhere).
  const seed = [
    'mkdir -p docs/deferred',
    `printf '%s' "$(cat ${write(item(4, 'src/money.js:3'))})" > docs/deferred/DW-4.md`,
    `printf '%s' "$(cat ${write(item(9, 'src/other.js:1'))})" > docs/deferred/DW-9.md`,
  ];
  const f = await factory(
    {
      planner: [
        {
          status: 'ready',
          summary: 'Sums.',
          impact: 'low',
          run: [`mkdir -p docs/specs && cp ${write(withMap(''))} ${SPEC} && git add -A && git commit -qm spec`],
        },
        {
          status: 'ready',
          summary: 'Sums.',
          impact: 'low',
          run: [
            `cp ${write(withMap('\n## Deferred items\n- DW-4 rounding in JavaScript: taken in, sums are integer cents.\n'))} ${SPEC} && git commit -qam listed`,
          ],
        },
      ],
      builder: [{ status: 'built', summary: 'Built it.', pr: 7, run: [push('built')] }],
      reviewer: [
        {
          status: 'clean',
          summary: 'Clean.',
          findings: [{ bucket: 'deferred', text: 'The currency is assumed.', where: 'src/money.js:12' }],
        },
      ],
      verifier: [pass],
    },
    { seed },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const second = f.sessions().filter((s) => s.agent === 'planner')[1];
  assert.match(
    second.prompt,
    /format\/deferred-items: DW-4 \(src\/money\.js:3\) is open and the code map names its file/,
  );
  assert.doesNotMatch(second.prompt, /DW-9/);
  // At hand-off DW-4 is resolved by PR #7; the new finding got DW-10, after the highest on the base branch.
  const dw4 = git(f.origin, 'show', `${BRANCH}:docs/deferred/DW-4.md`);
  assert.match(dw4, /^status: resolved$/m);
  assert.match(dw4, /^resolved: ['"]#7['"]$/m);
  assert.deepEqual(checkText(dw4 + '\n').problems, []);
  assert.match(git(f.origin, 'show', `${BRANCH}:docs/deferred/DW-10.md`), /^# DW-10: The currency is assumed$/m);
  assert.match(
    git(f.origin, 'show', `${BRANCH}:${SPEC}`),
    /- D1 \[deferred\] The currency is assumed\. \(src\/money\.js:12\) → logged as DW-10/,
  );
});

test('the merge box says the review in one plain line, from the findings', () => {
  const f = (bucket) => ({ bucket });
  assert.equal(plainReview(true, 'solo', []), 'One reviewer found no blockers.');
  assert.equal(
    plainReview(true, ['blind', 'edge cases', 'structure'], [f('nit'), f('nit'), f('deferred'), f('pre-existing')]),
    '3 reviewers in parallel found no blockers; 2 small suggestions left on the PR, 1 item noted for later, 1 older problem noted, not from this change.',
  );
  assert.equal(
    plainReview(false, 'solo', [f('blocker'), f('question'), f('nit')]),
    'One reviewer found 1 problem to fix and 1 question for you.',
  );
  assert.equal(plainReview(false, ['blind'], [f('blocker'), f('blocker')]), 'One reviewer found 2 problems to fix.');
});

test("the board's Review step counts each lens's findings, solo as one", () => {
  const f = (bucket, lens) => ({ bucket, lens });
  assert.deepEqual(lensCounts('solo', [f('blocker', 'solo'), f('nit')]), [{ name: 'solo', findings: 2, blockers: 1 }]);
  assert.deepEqual(
    lensCounts(
      ['blind', 'edge cases', 'acceptance'],
      [f('blocker', 'edge cases'), f('nit', 'edge cases'), f('nit', 'aws guidance'), f('nit')],
    ),
    [
      { name: 'blind', findings: 0, blockers: 0 },
      { name: 'edge cases', findings: 2, blockers: 1 },
      { name: 'acceptance', findings: 0, blockers: 0 },
      { name: 'aws guidance', findings: 1, blockers: 0 },
      { name: 'other', findings: 1, blockers: 0 },
    ],
  );
});

test('the hand-off sends back what `factory validate` rejects on the branch, then marks it ready once fixed', async (t) => {
  // The live playground run marked PRs ready whose deferred note and spec failed the repo's own validate job.
  const bad = [
    '---',
    'format: factory/deferred@1',
    'id: DW-3',
    'kind: deferred',
    'status: open',
    "found: '#7'",
    'round: 1',
    'where: e2e/books.spec.ts P1',
    'created: 2026-12-01',
    'updated: 2026-12-01',
    '---',
    '# DW-3: A loose place',
    '',
    '## Problem',
    'It has no line.',
    '',
    '## Settles it',
    'Name the line.',
    '',
  ].join('\n');
  const f0 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-dw-')), 'DW-3.md');
  fs.writeFileSync(f0, bad);
  const f = await factory({
    planner: [planWith(v1Spec())],
    builder: [
      {
        status: 'built',
        summary: 'Built it.',
        pr: 7,
        run: [`mkdir -p docs/deferred && cp ${f0} docs/deferred/DW-3.md && git add -A && ${push('built')}`],
      },
      {
        status: 'fixed',
        summary: 'Named the line.',
        run: [
          `sed -i 's#^where: .*#where: e2e/books.spec.ts:12#' docs/deferred/DW-3.md && git commit -qam line && git push -q origin HEAD`,
        ],
      },
    ],
    reviewer: [
      { status: 'clean', summary: 'Clean.' },
      { status: 'clean', summary: 'Clean.' },
    ],
    verifier: [pass, pass],
  });
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  const fix = f.sessions().filter((s) => s.agent === 'builder')[1];
  assert.match(fix.prompt, /Job: fix/);
  assert.match(fix.prompt, /F1: factory validate: docs\/deferred\/DW-3\.md:\d+: .*where/);
  assert.equal(c.fixRounds, 1);
  const spec = git(f.origin, 'show', `${BRANCH}:${SPEC}`);
  assert.match(spec, /Reviewers: factory validate/);
  assert.match(spec, /^status: done$/m);
});

test('a resumed card whose spec is from before v1 is carried up to v1 at the hand-off', async (t) => {
  const old = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-spec-')), 'spec.md');
  fs.writeFileSync(
    old,
    '# Sort the list (#1)\n\nImpact: low. Only the order changes.\n\n## Why\nThe list is hard to scan.\n',
  );
  const f = await factory({
    planner: [{ status: 'ready', summary: 'Sort.', impact: 'low', run: [] }],
    builder: [
      {
        status: 'built',
        summary: 'Built it.',
        pr: 7,
        run: [`mkdir -p docs/specs && cp ${old} ${SPEC} && git add -A && ${push('built')}`],
      },
    ],
    reviewer: [{ status: 'clean', summary: 'Clean.' }],
    verifier: [pass],
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const spec = git(f.origin, 'show', `${BRANCH}:${SPEC}`);
  assert.match(spec, /^format: factory\/spec@1$/m);
  assert.match(spec, /^status: done$/m);
});

// Seen on saolora GLD-11/12: a card stuck at the hand-off ignored the owner's instructions (only "skip" and "retry" were
// read there), and `factory say` resumed the Verifier, the last agent, instead of the Builder the stop names.
test('stuck at the hand-off: a message goes to the Builder, and an answer in words is a fix for the Builder', async (t) => {
  const bad = [
    '---',
    'format: factory/deferred@1',
    'id: DW-3',
    'kind: deferred',
    'status: open',
    "found: '#7'",
    'round: 1',
    'where: e2e/books.spec.ts P1',
    'created: 2026-12-01',
    'updated: 2026-12-01',
    '---',
    '# DW-3: A loose place',
    '',
    '## Problem',
    'It has no line.',
    '',
    '## Settles it',
    'Name the line.',
    '',
  ].join('\n');
  const f0 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-dw-')), 'DW-3.md');
  fs.writeFileSync(f0, bad);
  const f = await factory(
    {
      planner: [planWith(v1Spec())],
      builder: [
        {
          status: 'built',
          summary: 'Built it.',
          pr: 7,
          run: [`mkdir -p docs/deferred && cp ${f0} docs/deferred/DW-3.md && git add -A && ${push('built')}`],
        },
        { talk: 'I will name the line.' },
        {
          status: 'fixed',
          summary: 'Named the line.',
          run: [
            `sed -i 's#^where: .*#where: e2e/books.spec.ts:12#' docs/deferred/DW-3.md && git commit -qam line && git push -q origin HEAD`,
          ],
        },
      ],
      reviewer: [
        { status: 'clean', summary: 'Clean.' },
        { status: 'clean', summary: 'Clean.' },
      ],
      verifier: [pass, pass],
    },
    { maxFixRounds: 0 },
  );
  t.after(f.close);
  await f.run();
  const c = await f.stopped('stuck after 0 fix rounds');
  assert.equal(c.stage, 'handoff');
  assert.match(c.waiting.questions[0].text, /F1: factory validate: docs\/deferred\/DW-3\.md/);
  // A message while no agent runs reaches the Builder, not the Verifier that ran last.
  // The stop shows before the stage has let go of the card; until then the board answers 409 "try again" (as the owner
  // would, the test sends it again). Sent once and ignored, the message was lost and the test failed on CI.
  let sent = null;
  for (let i = 0; i < 100 && sent?.ok !== true; i++) {
    if (i) await new Promise((r) => setTimeout(r, 50));
    sent = await f.api('POST', `/api/message?n=${String(c.number)}`, { text: 'Name the line in DW-3' });
  }
  assert.deepEqual(sent, { ok: true });
  // 20 s like the other pipeline waits: under the full suite's load on CI the resumed session took over 5 s to start.
  await f.eventually(() => f.sessions().filter((s) => s.agent === 'builder').length === 2, 20000);
  assert.equal(f.sessions().at(-1).agent, 'builder');
  // The answer in words is sent to the Builder as a fix, with one more round allowed.
  await f.answer('Give DW-3 the line e2e/books.spec.ts:12');
  const done = await f.until('merge');
  const fix = f
    .sessions()
    .filter((s) => s.agent === 'builder')
    .at(-1);
  assert.match(fix.prompt, /Job: fix/);
  assert.match(fix.prompt, /- The owner decided: Give DW-3 the line e2e\/books\.spec\.ts:12/);
  assert.equal(done.fixRounds, 0);
});
