// Holding a card that shares files (src/hold.ts, ADR 0009): with `holdSharedFiles`, a card waits before Build while a
// card further on changes a file its code map names, and builds once that card merged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdLine, samePath, sharedWith } from '../dist/hold.js';
import { factory } from './fakes/factory.mjs';

test('paths match when equal, when one is a folder of the other, or by glob', () => {
  assert.ok(samePath('src/list.js', './src/list.js'));
  assert.ok(samePath('src/', 'src/list.js'));
  assert.ok(samePath('web/**/*.tsx', 'web/a/b.tsx'));
  assert.ok(!samePath('src/list.js', 'src/list.jsx'));
  assert.ok(!samePath('', 'a'));
});

test('a shared file a conflicts rule settles does not hold the card', () => {
  const rules = [{ paths: ['CHANGELOG.md'], take: 'both' }];
  assert.deepEqual(
    sharedWith(
      ['src/list.js', 'CHANGELOG.md'],
      [
        { number: 3, files: ['CHANGELOG.md', 'src/list.js', 'src/other.js'] },
        { number: 4, files: ['CHANGELOG.md'] },
      ],
      rules,
    ),
    [{ number: 3, files: ['src/list.js'] }],
  );
  assert.equal(
    holdLine([{ number: 3, files: ['src/list.js'] }]),
    "Waiting to build: it changes `src/list.js` with #3. It builds once that card is merged, so neither has to merge the other's changes.",
  );
});

const plan = { status: 'ready', summary: 'Sort.', impact: 'low', codeMap: ['src/list.js'] };
const clean = { status: 'clean', summary: 'Clean.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};

test('a card sharing a file with one in flight waits before Build, and builds once that one merged', async (t) => {
  const f = await factory(
    {
      planner: [plan, plan],
      builder: [
        { status: 'built', summary: 'Built.', pr: 7 },
        { status: 'built', summary: 'Built.', pr: 8 },
      ],
      reviewer: [clean, clean],
      verifier: [pass, pass],
    },
    {
      issues: [
        { number: 1, title: 'Sort the list', labels: [] },
        { number: 2, title: 'Filter the list', labels: [] },
      ],
      config: { holdSharedFiles: true },
      env: { FACTORY_HOLD_POLL_MS: '200' },
    },
  );
  t.after(f.close);
  await f.run(1);
  await f.until('merge', 1);
  await f.run(2);
  const held = await f.until((c) => c.stage === 'build' && c.heldBy?.includes(1), 2);
  assert.equal(held.pr, null);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'the second card has not been built');
  assert.ok(
    (await f.api('GET', '/api/activity')).some((e) =>
      /^Waiting to build: it changes `src\/list\.js` with #1\./.test(e.text),
    ),
  );
  f.setGh((s) => (s.prs['7'].state = 'MERGED'));
  await f.api('POST', '/api/auto', { on: true });
  await f.until('merge', 2);
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 2);
});
