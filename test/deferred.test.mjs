// Deferred-work items (FMT-07): the place a reviewer gives is written as the format's `path:line`, so the factory never
// writes an item its own validator rejects (the live playground run wrote `where: e2e/books.spec.ts P1`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeOf } from '../dist/places.js';

test('a place already in path:line form is kept as it is', () => {
  assert.deepEqual(placeOf('src/money.js:12'), { where: 'src/money.js:12', note: '' });
});

test('a looser place keeps its first path:line and the rest goes in the Problem text', () => {
  assert.deepEqual(placeOf('e2e/books.spec.ts:40 (P1)'), {
    where: 'e2e/books.spec.ts:40',
    note: '\n\nWhere: e2e/books.spec.ts:40 (P1)',
  });
  assert.deepEqual(placeOf('`src/a.ts:3-9`'), { where: 'src/a.ts:3', note: '\n\nWhere: `src/a.ts:3-9`' });
});

test('a place with no line leaves `where` out and keeps the words', () => {
  assert.deepEqual(placeOf('e2e/books.spec.ts P1'), { where: '', note: '\n\nWhere: e2e/books.spec.ts P1' });
  assert.deepEqual(placeOf(''), { where: '', note: '' });
  assert.deepEqual(placeOf(undefined), { where: '', note: '' });
});

// A wrapped `## Deferred items` entry (Prettier, an editor) may break between "taken" and "in": the hand-off read each
// line alone, missed it, and stopped the card on "DW-121 is open … list it" with the item listed (saolora GLD-11/12).
test('a deferred item wrapped onto the next line still counts as listed, taken in or left', async () => {
  const { listed, missingFromSpec } = await import('../dist/deferredlist.js');
  const spec = [
    '## Code map',
    '- apps/web/e2e/glossary.spec.ts',
    '',
    '## Deferred items',
    '- DW-65 A short one: taken in, task 11 covers it.',
    '- DW-121 The `e2e` status was red on a one-shot focus read: taken',
    '  in, that read is now an `expect.poll`.',
    '- DW-66 Machine suggested strings:',
    '  left, they wait for the native-speaker review.',
    '',
    '## Next',
    '  in, an indented line in another section is not part of the list',
  ].join('\n');
  const { all, takenIn } = listed(spec);
  assert.deepEqual([...all].sort(), ['DW-121', 'DW-65', 'DW-66']);
  assert.deepEqual(takenIn, ['DW-65', 'DW-121']);
  const open = {
    id: 'DW-121',
    file: 'docs/deferred/DW-121.md',
    status: 'open',
    where: 'apps/web/e2e/glossary.spec.ts:384',
  };
  assert.deepEqual(missingFromSpec(spec, [open]), []);
});
