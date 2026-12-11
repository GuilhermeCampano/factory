// Verify again (src/http.ts): the owner sends a card waiting in Merge back to the Verifier on the same PR, instead of
// hand-editing state.json (AIS-13 in the Saolora run). A pass hands it over again with the new evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const pass = (summary) => ({
  status: 'pass',
  summary,
  evidence: `${summary} H1 passed.`,
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', check: 'unit', result: 'pass', proof: 'test H1' }],
});

test('a card in Merge is verified again on the same PR and handed over with the new evidence', async (t) => {
  const f = await factory({
    planner: [{ status: 'ready', summary: 'Sort.', impact: 'low' }],
    builder: [{ status: 'built', summary: 'Built.', pr: 7 }],
    reviewer: [{ status: 'clean', summary: 'Clean.' }],
    verifier: [pass('First run.'), pass('Second run.')],
  });
  t.after(f.close);
  // Nothing to verify again before the card is handed over.
  assert.match((await f.api('POST', '/api/verify-again?n=1')).error, /Only a card waiting in Merge/);
  await f.run();
  await f.until('merge');
  assert.deepEqual(await f.api('POST', '/api/verify-again?n=1'), { ok: true });
  await f.until((c) => c.stage === 'merge' && f.sessions().filter((s) => s.agent === 'verifier').length === 2);
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'no new build');
  assert.match(f.ghState().prs[7].body, /Second run\./);
  assert.doesNotMatch(f.ghState().prs[7].body, /First run\./);
});
