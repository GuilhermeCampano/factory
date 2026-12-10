// The stop policy (DLV-06, src/policy.ts): a low-impact plan with only ambiguity questions goes on with the
// recommended answers, posted as decisions taken; a contradiction, risk or scope question stops on any impact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidable } from '../dist/policy.js';
import { factory } from './fakes/factory.mjs';

const amb = (text, rec = 0) => ({
  type: 'ambiguity',
  text,
  options: ['newest first', 'oldest first'],
  recommended: rec,
});

test('only low impact, only ambiguities, each with a recommendation', () => {
  assert.deepEqual(decidable('low', [amb('Which order?'), amb('Empty state copy?', 1)]), [
    '1. Which order?\n   → a) newest first',
    '2. Empty state copy?\n   → b) oldest first',
  ]);
  assert.equal(decidable('medium', [amb('Which order?')]), null);
  assert.equal(decidable(undefined, [amb('Which order?')]), null);
  assert.equal(decidable('low', []), null);
  for (const type of ['contradiction', 'risk', 'scope', 'design', undefined])
    assert.equal(decidable('low', [amb('a'), { ...amb('b'), type }]), null, String(type));
  assert.equal(decidable('low', [{ ...amb('a'), recommended: undefined }]), null);
  assert.equal(decidable('low', [{ ...amb('a'), recommended: 5 }]), null);
  assert.equal(decidable('low', [{ ...amb('a'), options: [] }]), null);
});

test('a low-impact plan with only ambiguities is built on the recommended answers', async (t) => {
  const f = await factory({
    // The Planner wrote the spec on its recommended answers, as the skill says, and returned the questions.
    planner: [
      { status: 'questions', summary: 'Sort it.', impact: 'low', spec: true, questions: [amb('Which order?')] },
    ],
    builder: [{ status: 'question', summary: 'Stop here.', pr: 3, questions: [{ text: 'x', options: ['y'] }] }],
  });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('build question');
  assert.equal(c.stage, 'build');
  assert.match(
    f.comments().find((m) => m.startsWith('Factory · decisions taken')),
    /only ambiguities were open[\s\S]*1\. Which order\?\n {3}→ a\) newest first/,
  );
  const act = await f.api('GET', '/api/activity');
  assert.ok(act.some((e) => /Took 1 recommended answer on a low-impact plan/.test(e.text)));
});

test('a scope question stops even a low-impact plan', async (t) => {
  const f = await factory({
    planner: [
      {
        status: 'questions',
        summary: 'Sort it.',
        impact: 'low',
        questions: [amb('Which order?'), { ...amb('Add an API route?'), type: 'scope' }],
      },
    ],
  });
  t.after(f.close);
  await f.run();
  const c = await f.stopped('plan questions');
  assert.equal(c.waiting.questions.length, 2);
  assert.ok(!f.comments().some((m) => m.startsWith('Factory · decisions taken')));
});
