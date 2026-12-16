// Design conformance (#238, src/designrefs.ts): the spec's mockups reach the Builder and the Verifier, a design
// defect fails Verify, and a story with screens but no mockup is flagged at Plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { designBlock, designDefects, designRefs, mockupFlag, noMockup } from '../dist/designrefs.js';
import { factory } from './fakes/factory.mjs';

const shot = [{ id: 'H1', text: 'list', check: 'screenshot', done: false }];

test('#238 the references are read per line; none or nothing is no mockup, flagged only for a story with screens', () => {
  const section = '- Study list (phone) → .factory/design/study/list-phone.png\n- Study list (desktop) → #board-card\n';
  assert.deepEqual(designRefs(section), [
    'Study list (phone) → .factory/design/study/list-phone.png',
    'Study list (desktop) → #board-card',
  ]);
  assert.equal(noMockup(designRefs(section)), false);
  assert.equal(noMockup(designRefs('- none: the owner confirms the layout')), true);
  assert.equal(mockupFlag(shot, section), '');
  assert.match(mockupFlag(shot, undefined), /No mockup named for its screens/);
  assert.match(mockupFlag(shot, '- none: no design yet'), /the owner confirms the layout/);
  assert.equal(mockupFlag([{ ...shot[0], check: 'unit' }], undefined), '', 'no screens, no flag');
});

test('#238 the Builder builds to the frames, the Verifier compares with them; none gives no block', () => {
  const section = '- Study list (both) → #board-card';
  assert.match(
    designBlock(section, 'builder'),
    /Design references[\s\S]*- Study list \(both\) → #board-card[\s\S]*Build each screen to match its frame/,
  );
  assert.match(designBlock(section, 'verifier'), /put your screenshot next to it[\s\S]*A defect fails the case/);
  assert.equal(designBlock('- none: the owner confirms the layout', 'builder'), '');
  assert.deepEqual(
    designDefects([
      { id: 'H1', design: { ref: '#board-card', differences: [{ text: 'padding 8 not 16', verdict: 'defect' }] } },
      {
        id: 'H2',
        design: { ref: '#board-card', differences: [{ text: 'no avatar', verdict: 'intended', spec: 'AC2' }] },
      },
    ]),
    ['H1: the screen differs from its mockup (#board-card): padding 8 not 16'],
  );
});

test("#238 the spec's references reach the Builder and the Verifier, and a design defect sends the card back", async (t) => {
  const shotCase = { id: 'H1', kind: 'happy', text: 'list', check: 'e2e', result: 'pass', proof: 'e2e passed' };
  const verdict = (differences) => ({
    status: 'pass',
    summary: 'Every case passed.',
    evidence: 'H1 passed.',
    cases: [{ ...shotCase, design: { ref: '#board-card', differences } }],
  });
  const f = await factory({
    planner: [
      { status: 'ready', summary: 'Show the list.', impact: 'low', design: ['Study list (both) → #board-card'] },
    ],
    builder: [
      { status: 'built', summary: 'Built it.', pr: 7 },
      { status: 'fixed', summary: 'Matched the padding.' },
    ],
    reviewer: [
      { status: 'clean', summary: 'No blockers.' },
      { status: 'clean', summary: 'Fine.' },
    ],
    verifier: [verdict([{ text: 'padding 8 not 16', verdict: 'defect' }]), verdict([])],
  });
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const [build, fix] = f.sessions().filter((s) => s.agent === 'builder');
  assert.match(build.prompt, /Design references[\s\S]*#board-card[\s\S]*Build each screen to match its frame/);
  assert.match(fix.prompt, /H1: the screen differs from its mockup \(#board-card\): padding 8 not 16/);
  for (const v of f.sessions().filter((s) => s.agent === 'verifier'))
    assert.match(v.prompt, /Design references[\s\S]*put your screenshot next to it/);
});
