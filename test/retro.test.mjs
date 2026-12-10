// Retros (PLAN-09, src/retro.ts): `factory retro <slug>` gathers what an epic left behind (specs with their review
// logs, evidence, deferred work, cost and time) for the retro skill, and `factory actions` lists every retro's action
// items, which `factory idea` reads before it plans the next epic. Run on the docs/format examples.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { formatExample, writeEpicExamples } from './fakes/examples.mjs';

const { actionsOf, renderInputs, retroInputs, storyRows } = await import('../dist/retro.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-'));
writeEpicExamples(root);
const put = (f, text) => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), text);
};
// PAY-03 (#21) has the spec example, with its two review rounds; its evidence is the evidence example.
put('docs/specs/issue-21-payout-schedule.md', formatExample('spec'));
put('.factory/evidence/21/evidence.json', formatExample('evidence'));
put(
  'docs/deferred/DW-7.md',
  '---\nformat: factory/deferred@1\nid: DW-7\nkind: pre-existing\nstatus: open\nfound: "#21"\nround: 1\ncreated: 2026-12-07\nupdated: 2026-12-07\n---\n# Currency\n',
);
put(
  'docs/deferred/DW-8.md',
  '---\nformat: factory/deferred@1\nid: DW-8\nkind: deferred\nstatus: open\nfound: "#99"\nround: 1\ncreated: 2026-12-07\nupdated: 2026-12-07\n---\n# Another epic\n',
);
put(
  '.factory/state.json',
  JSON.stringify({
    cards: {
      21: {
        cost: 4.5,
        timeline: [
          { start: 0, end: 30 * 60000 },
          { start: 0, end: 15 * 60000 },
        ],
      },
    },
  }),
);

test('the stories table gives each story its code, issue and title', () => {
  const rows = storyRows(fs.readFileSync(path.join(root, 'docs/epics/pay.md'), 'utf8'));
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[2], { code: 'PAY-03', issue: 21, title: 'Payout schedule' });
});

test('a retro reads each story’s spec, review log, evidence, deferred work and cost, each with its file', () => {
  const x = retroInputs(root, 'pay');
  assert.equal(x.code, 'PAY');
  const s = x.stories.find((y) => y.issue === 21);
  assert.equal(s.spec, 'docs/specs/issue-21-payout-schedule.md');
  assert.equal(s.status, 'done');
  assert.equal(s.rounds, 2);
  assert.equal(s.fixRounds, 1);
  assert.deepEqual(s.findings, { blocker: 1, nit: 1, 'pre-existing': 1 });
  assert.equal(s.evidence.file, '.factory/evidence/21/evidence.json');
  assert.ok(s.evidence.passed > 0);
  assert.equal(s.cost, 4.5);
  assert.equal(s.minutes, 45);
  assert.equal(x.stories.find((y) => y.issue === 19).spec, null);
  assert.deepEqual(
    x.deferred.map((d) => d.id),
    ['DW-7'],
    'only the work this epic’s stories found or resolved',
  );
  const text = renderInputs(x);
  assert.match(
    text,
    /- PAY-03 #21 Payout schedule: docs\/specs\/issue-21-payout-schedule\.md, \.factory\/evidence\/21/,
  );
  assert.match(text, /- PAY-01 #19 Card charge: no spec found, no evidence/);
  assert.match(text, /Review findings: 1 blocker, 1 nit, 1 pre-existing\./);
  assert.match(text, /\$4\.50 and 45 min of agent time/);
  assert.equal(x.retro, null);
});

test('every retro’s action items, with the issue each became', () => {
  assert.deepEqual(actionsOf(root), []);
  put('docs/epics/payments/retro.md', formatExample('retro'));
  assert.deepEqual(
    actionsOf(root).map((a) => [a.retro, a.status, a.id, a.issue]),
    [
      ['docs/epics/payments/retro.md', 'approved', 'A1', 41],
      ['docs/epics/payments/retro.md', 'approved', 'A2', 42],
    ],
  );
  assert.match(
    actionsOf(root)[0].text,
    /^The plan skill adds an `I` row .* Changes `plugin\/skills\/plan\/SKILL\.md`\./,
  );
});

test('`factory retro <slug>` and `factory actions` print them, and refuse a missing epic', () => {
  const cli = (...args) =>
    spawnSync('node', [path.resolve('dist/server.js'), ...args], { cwd: root, encoding: 'utf8' });
  const r = cli('retro', 'pay');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^# Retro inputs: PAY/);
  assert.equal(JSON.parse(cli('retro', 'pay', '--json').stdout).stories.length, 5);
  assert.equal(cli('retro', 'nope').status, 2);
  assert.equal(cli('retro').status, 2);
  assert.match(cli('actions').stdout, /docs\/epics\/payments\/retro\.md A1 #41: The plan skill/);
});

test('the epic’s page offers the retro once every story is merged, then links it', async (t) => {
  const { factory } = await import('./fakes/factory.mjs');
  const f = await factory(
    {},
    {
      issues: [
        {
          number: 1,
          title: 'PAY: Payments',
          labels: ['epic'],
          body: 'Brief: docs/epics/pay.md',
          subIssues: [{ number: 2, title: 'PAY-01: Card charge', state: 'CLOSED' }],
        },
      ],
    },
  );
  t.after(f.close);
  const epic = async () => (await f.api('GET', '/api/board')).epics?.find((e) => e.number === 1);
  await f.eventually(async () => (await epic())?.slug === 'pay');
  assert.equal((await epic()).retro, null);
  fs.mkdirSync(path.join(f.proj, 'docs/epics/pay'), { recursive: true });
  fs.writeFileSync(path.join(f.proj, 'docs/epics/pay/retro.md'), formatExample('retro'));
  assert.equal((await epic()).retro, 'docs/epics/pay/retro.md');
});
