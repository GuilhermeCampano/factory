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
