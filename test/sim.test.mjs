// The simulator's crew (test/fakes/sim.mjs, `npm run sim`): cards take the way their scenario says, on the real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { factory } from './fakes/factory.mjs';

test('the simulator moves a code card through every stage and a docs card past Review and Verify', async (t) => {
  const sim = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-simtest-')), 'sim.json');
  fs.writeFileSync(
    sim,
    JSON.stringify({ speed: 50, cards: { 1: { kind: 'code', blockers: true }, 2: { kind: 'docs' } } }),
  );
  const f = await factory(
    {},
    {
      issues: [
        { number: 1, title: 'Sort the list', labels: ['P1', 'size:S', 'type:feature'] },
        { number: 2, title: 'Explain it', labels: ['P1', 'size:S', 'type:task'] },
      ],
      config: { lanes: {} },
      env: { FAKE_SIM: sim },
    },
  );
  t.after(f.close);
  t.after(() => fs.rmSync(path.dirname(sim), { recursive: true, force: true }));
  await f.run(1);
  await f.run(2);
  const one = await f.until('merge', 1);
  const two = await f.until('merge', 2);
  assert.equal(one.pr, 101);
  assert.equal(two.pr, 102);
  const agents = (n) =>
    f
      .sessions()
      .filter((s) => s.prompt.includes(`Issue #${n}.`))
      .map((s) => s.agent);
  assert.deepEqual(agents(1), ['planner', 'builder', 'reviewer', 'builder', 'reviewer', 'verifier']);
  assert.deepEqual(agents(2), ['planner', 'builder']);
  const c = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards['1'];
  const spec = fs.readFileSync(path.join(c.worktree, c.spec || `docs/specs/${c.change}.md`), 'utf8');
  assert.equal((spec.match(/^- \[x\]/gm) ?? []).length, 5, 'the Builder ticked every task of the spec');
});
