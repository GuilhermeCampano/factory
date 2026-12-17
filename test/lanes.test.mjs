// Lanes (src/lanes.ts): a change only to docs skips Review and Verify, one only to tests, CI or agent config skips
// Verify, and anything else takes every stage. Judged on the files the branch changes, each time it reaches Review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LANES, laneOf } from '../dist/lanes.js';
import { factory } from './fakes/factory.mjs';

const own = ['docs/specs/sort.md', 'docs/deferred/**'];

test('docs and the factory pin are light; tests, CI and agent config skip only Verify; code takes every stage', () => {
  assert.equal(laneOf(['docs/guide.md', 'README.md', '.factory-version'], undefined, own), 'light');
  assert.equal(laneOf(['docs/screenshots/board.png'], undefined, own), 'light');
  assert.equal(laneOf(['test/sort.test.mjs', 'docs/guide.md'], undefined, own), 'noVerify');
  assert.equal(laneOf(['apps/web/e2e/glossary.spec.ts'], undefined, own), 'noVerify');
  assert.equal(
    laneOf(['.github/workflows/ci.yml', '.claude/settings.json', 'factory.json'], undefined, own),
    'noVerify',
  );
  assert.equal(laneOf(['CLAUDE.md'], undefined, own), 'noVerify', 'agent prompts are reviewed');
  assert.equal(laneOf(['docs/guide.md', 'src/sort.ts'], undefined, own), 'full');
  assert.equal(laneOf(['agents/builder.md'], undefined, own), 'full', 'a Markdown file outside docs/ is not light');
});

test("the card's own spec and deferred items don't decide the lane, and a change with nothing else takes every stage", () => {
  assert.equal(laneOf(['docs/specs/sort.md', 'docs/deferred/DW-3.md', 'test/a.test.mjs'], undefined, own), 'noVerify');
  assert.equal(laneOf(['docs/specs/sort.md'], undefined, own), 'full');
  assert.equal(laneOf([], undefined, own), 'full');
  // A repo whose light list leaves docs/ out still gets the light lane for its own paths: the spec is not counted.
  assert.equal(laneOf(['docs/specs/sort.md', 'site/a.md'], { light: ['site/**'] }, own), 'light');
});

test("factory.json replaces a lane's list, and an empty list turns the lane off", () => {
  assert.equal(laneOf(['docs/guide.md'], { light: [] }, own), 'full');
  assert.equal(laneOf(['test/a.test.mjs'], { noVerify: [] }, own), 'full');
  assert.equal(laneOf(['docs/standards/web.md'], { light: ['docs/guide.md'] }, own), 'full');
  assert.equal(laneOf(['docs/guide.md'], { noVerify: [] }, own), 'light', 'the other list keeps the default');
  assert.ok(DEFAULT_LANES.light.includes('docs/**'));
});

const plan = { status: 'ready', summary: 'Say it plainly.', impact: 'low' };
const clean = { status: 'clean', summary: 'No blockers.' };
const notes = { does: 'Fixes the guide.', risk: { rollback: 'Revert the PR.' }, rules: undefined };
const commit = (file) =>
  `mkdir -p "$(dirname ${file})" && echo changed > ${file} && git add -A && git commit -qm change --no-verify && git push -q origin HEAD`;
const builtWith = (file) => ({ status: 'built', summary: 'Built it.', pr: 7, prBody: notes, run: [commit(file)] });

test('a docs-only change goes from Build to hand-off with no Reviewer or Verifier, and the PR says so', async (t) => {
  const f = await factory({ planner: [plan], builder: [builtWith('docs/guide.md')] }, { config: { lanes: {} } });
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  assert.deepEqual(
    f.sessions().map((s) => s.agent),
    ['planner', 'builder'],
  );
  assert.match(c.review, /Not reviewed or verified/);
  assert.match(
    f.ghState().prs['7'].body,
    /## Checks\n\nNot reviewed or verified: the change touches only `lanes\.light`/,
  );
  assert.ok(f.ghState().prs['7'].ready, 'handed over');
});

test('a tests-only change is reviewed and skips the Verifier', async (t) => {
  const f = await factory(
    { planner: [plan], builder: [builtWith('test/sort.test.mjs')], reviewer: [clean] },
    { config: { lanes: {} } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  assert.deepEqual(
    f.sessions().map((s) => s.agent),
    ['planner', 'builder', 'reviewer'],
  );
  assert.doesNotMatch(f.sessions()[2].prompt, /Evidence page/, 'no evidence page is promised');
  assert.match(c.verified, /Not verified/);
  assert.match(f.ghState().prs['7'].body, /Not verified: the change touches only `lanes\.noVerify`/);
});

test('with the light lane off, a docs change takes every stage', async (t) => {
  const pass = {
    status: 'pass',
    summary: 'Ok.',
    evidence: 'H1 passed.',
    cases: [{ id: 'H1', text: 'a', result: 'pass' }],
  };
  const f = await factory(
    { planner: [plan], builder: [builtWith('docs/guide.md')], reviewer: [clean], verifier: [pass] },
    { config: { lanes: { light: [], noVerify: [] } } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  assert.deepEqual(
    f.sessions().map((s) => s.agent),
    ['planner', 'builder', 'reviewer', 'verifier'],
  );
});
