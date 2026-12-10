// What the Planner reads as the repo's truth (src/context.ts): `context` from factory.json in its order of precedence,
// archives kept apart, and missing files left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { contextBlock, defaultSources } = await import('../dist/context.js');

test('the sources are listed in their order of precedence, and the earlier one wins', () => {
  const block = contextBlock(
    [
      { path: 'CLAUDE.md' },
      { path: 'docs/EXPERIENCE.md', for: 'behaviour and copy' },
      { path: 'docs/architecture.md', for: 'structural decisions' },
      { path: '_bmad-output/', archive: true, for: 'the old plans' },
    ],
    () => true,
  );
  assert.match(block, /1\. `CLAUDE\.md`\n2\. `docs\/EXPERIENCE\.md`: behaviour and copy\n3\. `docs\/architecture\.md`/);
  assert.match(block, /the one higher in this list wins/);
  assert.match(block, /Archive, for history only[^\n]*\n- `_bmad-output\/`: the old plans/);
});

test('missing files are left out, and with none there is nothing to say', () => {
  const have = new Set(['AGENTS.md', 'docs/product/PRD.md']);
  const block = contextBlock(defaultSources({}), (p) => have.has(p));
  assert.match(block, /1\. `AGENTS\.md`[^\n]*\n2\. `docs\/product\/PRD\.md`: requirements\n/);
  assert.doesNotMatch(block, /CLAUDE|Archive/);
  assert.equal(
    contextBlock(defaultSources({}), () => false),
    '',
  );
});

test('the defaults follow the product doc paths in factory.json', () => {
  const paths = defaultSources({ experience: 'docs/ux/EXPERIENCE.md' }).map((s) => s.path);
  assert.deepEqual(paths, [
    'CLAUDE.md',
    'AGENTS.md',
    'docs/product/PRD.md',
    'docs/ux/EXPERIENCE.md',
    'docs/product/DESIGN.md',
    'docs/product/architecture.md',
  ]);
});

test('the plan prompt lists the sources from factory.json that exist on the branch', async (t) => {
  const { factory } = await import('./fakes/factory.mjs');
  const f = await factory(
    { planner: [{ status: 'ready', summary: 'Sort by title.', impact: 'low' }] },
    {
      seed: ['echo rules > CLAUDE.md', 'mkdir -p docs old && echo ux > docs/EXPERIENCE.md && echo old > old/plan.md'],
      config: {
        context: [
          { path: 'docs/EXPERIENCE.md', for: 'behaviour and copy' },
          { path: 'CLAUDE.md' },
          { path: 'docs/missing.md' },
          { path: 'old/', archive: true },
        ],
      },
    },
  );
  t.after(f.close);
  await f.run();
  await f.until((c) => c.stage !== 'plan' && !c.working);
  const prompt = f.sessions()[0].prompt;
  assert.match(prompt, /1\. `docs\/EXPERIENCE\.md`: behaviour and copy\n2\. `CLAUDE\.md`\n/);
  assert.doesNotMatch(prompt, /missing\.md/);
  assert.match(prompt, /Archive, for history only[^\n]*\n- `old\/`/);
});
