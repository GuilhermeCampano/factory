// The readiness check before an epic's hand-off (src/readiness.ts, `factory ready <slug>`), on the docs/format
// examples: ready as written, then one gap at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { writeEpicExamples } from './fakes/examples.mjs';

const { featuresOf, readiness, requirementsOf, screensOf, storiesOf } = await import('../dist/readiness.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-'));
writeEpicExamples(dir);
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const docs = {
  epic: read('docs/epics/pay.md'),
  prd: read('docs/product/PRD.md'),
  experience: read('docs/product/EXPERIENCE.md'),
  architecture: read('docs/product/architecture.md'),
};

test('the examples are ready: every requirement served, every UI story drawn, the decisions recorded', () => {
  assert.deepEqual(requirementsOf(docs.prd, 'PAY'), ['FR-14', 'FR-15', 'FR-16', 'FR-17', 'FR-18', 'FR-19', 'NFR-6']);
  assert.deepEqual(storiesOf(docs.epic)[1], {
    code: 'PAY-02',
    serves: ['FR-15', 'FR-16'],
    layer: 'ui',
    depends: ['PAY-01'],
  });
  assert.ok(screensOf(docs.experience).some((s) => s.name === 'Refund an order' && s.stories.includes('PAY-02')));
  assert.deepEqual(readiness(docs), []);
});

test('each gap is named', () => {
  const gaps = (patch) => readiness({ ...docs, ...patch });
  assert.deepEqual(
    gaps({
      epic: docs.epic.replace(
        '| PAY-05 | #23 | Payout emails | ui | FR-19 |',
        '| PAY-05 | #23 | Payout emails | ui | |',
      ),
    }),
    ['FR-19 is served by no story.', 'PAY-05 serves no requirement.'],
  );
  assert.deepEqual(gaps({ epic: docs.epic.replace('| ui | FR-18 |', '| ui | FR-18, FR-99 |') }), [
    'PAY-04 serves FR-99, which the PRD does not have.',
  ]);
  assert.deepEqual(gaps({ experience: docs.experience.replace('Stories: PAY-02', 'Stories: PAY-01') }), [
    'PAY-02 is a UI story that no screen names.',
  ]);
  assert.deepEqual(gaps({ epic: docs.epic.replace('| Payout emails | ui |', '| Payout emails | |') }), [
    'PAY-05 has no layer (ui, api, data, infra or docs).',
  ]);
  assert.deepEqual(gaps({ architecture: docs.architecture.replace(/^Epic: PAY$/gm, 'Epic: BOOK') }), [
    'The architecture doc has no decision record for PAY.',
  ]);
  assert.deepEqual(gaps({ epic: docs.epic.replace('| PRD | done |', '| PRD | stale |') }), ['PRD is stale.']);
  assert.deepEqual(gaps({ epic: docs.epic.replace('## Open questions\n\nNone.', '## Open questions\n\n- Fees?') }), [
    'Open questions are not settled.',
  ]);
  assert.deepEqual(
    gaps({
      epic: docs.epic.replace(
        '| PAY-03 | #21 | Payout schedule | ui | FR-17 | PAY-01 |',
        '| PAY-03 | #21 | Payout schedule | ui | FR-17 | PAY-09 |',
      ),
    }),
    ['PAY-03 depends on PAY-09, which is not a story of the epic.'],
  );
});

test('a feature groups two or more of the epic stories, none twice, with its journey', () => {
  assert.deepEqual(featuresOf(docs.epic), [
    {
      name: 'Payouts',
      stories: ['PAY-03', 'PAY-04', 'PAY-05'],
      journey: 'Two shop owners set a weekly schedule, each gets their share on Monday and reads the payout email',
    },
  ]);
  const row = '| Payouts | #24 | PAY-03, PAY-04, PAY-05 |';
  const gaps = (to, extra = '') =>
    readiness({ ...docs, epic: docs.epic.replace(row, to).replace(/(\| Payouts \|[^\n]*\n)/, `$1${extra}`) });
  assert.deepEqual(gaps('| Payouts | #24 | PAY-03 |'), [
    'Payouts has fewer than two stories: a story that stands alone needs no feature.',
  ]);
  assert.deepEqual(gaps('| Payouts | #24 | PAY-03, PAY-08 |'), [
    'Payouts lists PAY-08, which is not a story of the epic.',
  ]);
  assert.deepEqual(gaps(row, '| Refunds | #25 | PAY-02, PAY-05 | A buyer asks for a refund and gets it back |\n'), [
    'PAY-05 is in two features, Payouts and Refunds.',
  ]);
  assert.deepEqual(readiness({ ...docs, epic: docs.epic.replace(/(PAY-05 \|) Two shop owners[^|]*\|/, '$1 |') }), [
    'Payouts has no journey.',
  ]);
  // An epic without a features table has none to check.
  assert.deepEqual(featuresOf(docs.epic.replace(/## Features[\s\S]*?(?=## Open questions)/, '')), []);
});

test('a skipped step needs its reason, and a skipped UX step asks for no screens', () => {
  const noUx = docs.epic.replace(/\| UX \| done \|[^\n]*/, '| UX | skipped | | no screens change |');
  assert.deepEqual(readiness({ ...docs, epic: noUx, experience: '' }), []);
  const bare = docs.epic.replace(/\| UX \| done \|[^\n]*/, '| UX | skipped | | |');
  assert.deepEqual(readiness({ ...docs, epic: bare }), ['UX is skipped without a reason.']);
});

test('`factory ready <slug>` prints the gaps and exits 1, or exits 0', () => {
  const bin = path.resolve('dist/server.js');
  const ok = spawnSync('node', [bin, 'ready', 'pay'], { cwd: dir, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /pay is ready for its hand-off/);
  fs.writeFileSync(path.join(dir, 'docs/epics/pay.md'), docs.epic.replace('| PRD | done |', '| PRD | stale |'));
  const bad = spawnSync('node', [bin, 'ready', 'pay'], { cwd: dir, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /pay is not ready: 1 gap\.\n- PRD is stale\./);
  assert.equal(spawnSync('node', [bin, 'ready'], { cwd: dir }).status, 2);
  assert.equal(spawnSync('node', [bin, 'ready', 'nope'], { cwd: dir }).status, 2);
});
