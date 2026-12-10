import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TRANSITIONS, IllegalTransition, allowed, move } from '../dist/transitions.js';
import { file, render } from '../scripts/pipeline-doc.mjs';

const card = (stage) => ({ number: 7, stage });

test('a move in the table changes the stage', () => {
  const c = card('verify');
  move(c, 'handoff');
  assert.equal(c.stage, 'handoff');
});

test('a move not in the table throws and leaves the card where it was', () => {
  for (const [from, to] of [
    ['plan', 'merge'],
    ['build', 'handoff'],
    ['done', 'plan'],
    ['merge', 'build'],
  ]) {
    const c = card(from);
    assert.throws(() => move(c, to), IllegalTransition);
    assert.equal(c.stage, from);
  }
});

test('every stage but done has a way out, and done has none but a journey run again', () => {
  for (const s of ['plan', 'build', 'review', 'verify', 'handoff', 'merge', 'journey'])
    assert.ok(
      TRANSITIONS.some((t) => t.from === s),
      `${s} has no transition out`,
    );
  // A feature's journey card runs again once its fix cards merge (src/journey.ts); a story's card never leaves Done.
  assert.deepEqual(
    TRANSITIONS.filter((t) => t.from === 'done').map((t) => t.to),
    ['journey'],
  );
  assert.ok(!allowed('done', 'done'));
});

test('docs/pipeline.md is generated from the table (run npm run docs:pipeline)', () => {
  assert.equal(fs.readFileSync(file, 'utf8'), render());
});
