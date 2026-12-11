// Screenshots on the evidence page (src/evidence.ts): pictures in the folder that no case names still show, apart,
// and a case checked by screenshot that names none is sent back to the Verifier once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { otherShots, shotless } from '../dist/evidence.js';
import { factory } from './fakes/factory.mjs';

test('the folder’s pictures that no case names are the other screenshots', () => {
  const cases = [{ shots: ['h1-phone.png'] }, { shots: 'not a list' }, {}];
  assert.deepEqual(
    otherShots(['h1-phone.png', 'evidence.json', 'index.html', 'z-old.PNG', 'a-old.webp', 'notes.txt'], cases),
    ['a-old.webp', 'z-old.PNG'],
  );
  assert.deepEqual(otherShots([], cases), []);
});

test('a passing screenshot case with no shots is weak proof; other checks and results are not', () => {
  assert.deepEqual(
    shotless([
      { id: 'H1', check: 'screenshot', result: 'pass' },
      { id: 'H2', check: 'screenshot', result: 'pass', shots: [] },
      { id: 'H3', check: 'screenshot', result: 'pass', shots: ['h3.png'] },
      { id: 'F1', check: 'screenshot', result: 'fail' },
      { id: 'E1', check: 'e2e', result: 'pass' },
    ]),
    ['H1', 'H2'],
  );
});

const answer = (shots) => ({
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'the list', check: 'screenshot', result: 'pass', proof: 'seen', ...shots }],
});

test('the Verifier is asked once for a screenshot case’s shots, and the static page carries the unnamed ones', async (t) => {
  const f = await factory({
    planner: [{ status: 'ready', summary: 'A list.', impact: 'low' }],
    builder: [{ status: 'built', summary: 'Built it.', pr: 7 }],
    reviewer: [{ status: 'clean', summary: 'No blockers.' }],
    verifier: [answer({}), answer({ shots: ['h1-phone.png'] })],
  });
  t.after(f.close);
  // An earlier round's picture, which this round's cases don't name.
  const dir = path.join(f.proj, '.factory', 'evidence', '1');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['old-round.png', 'h1-phone.png']) fs.writeFileSync(path.join(dir, name), 'png');
  await f.run();
  await f.until('merge');
  const verifiers = f.sessions().filter((s) => s.agent === 'verifier');
  assert.equal(verifiers.length, 2);
  assert.match(verifiers[1].prompt, /^H1 is checked by `screenshot` and passed, but names no `shots`/);
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'evidence.json'), 'utf8'));
  assert.deepEqual(record.cases[0].shots, ['h1-phone.png']);
  assert.equal(record.otherShots, undefined, 'the record file keeps its format');
  const page = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(page, /"otherShots":\["old-round\.png"\]/);
  assert.match(page, /"old-round\.png":"data:image\/png;base64,/);
});
