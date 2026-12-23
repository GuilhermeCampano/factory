// Gate A's rules (src/gate.ts, ADR 0009): which checks run, which lines of a failing log the Builder gets, and the
// text it is sent. Pure: no repo, no agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failingLines, gateItems, gateOf, passLine, passedOn, plain, shareOf, straysOf } from '../dist/gate.js';

test('no gate in factory.json, or one with no checks, means no gate: Build goes to Review as before', () => {
  assert.equal(gateOf(undefined), null);
  assert.equal(gateOf({ checks: [] }), null);
  assert.equal(gateOf({ checks: ['  '] }), null);
});

test('a gate gets its defaults, and refuses nonsense numbers', () => {
  const g = gateOf({ checks: ['npm test', { run: 'uv run pytest', paths: ['apps/api/**'] }] });
  assert.deepEqual(
    { retries: g.retries, maxLines: g.maxLines, maxRounds: g.maxRounds, timeoutMin: g.timeoutMin, strays: g.strays },
    { retries: 2, maxLines: 150, maxRounds: 2, timeoutMin: 20, strays: true },
  );
  assert.deepEqual(g.checks[1], { run: 'uv run pytest', paths: ['apps/api/**'] });
  const odd = gateOf({ checks: ['x'], retries: -1, maxLines: 3, maxRounds: 0, strays: false });
  assert.deepEqual([odd.retries, odd.maxLines, odd.maxRounds, odd.strays], [2, 150, 2, false]);
});

test('a short log is sent whole', () => {
  assert.deepEqual(failingLines('a\nb\n\n', 10), ['a', 'b']);
  assert.deepEqual(failingLines('', 10), []);
});

test('a long log is cut to the lines that failed, with context, gaps marked and the summary kept', () => {
  const noise = Array.from({ length: 400 }, (_, i) => `  ✓ passes case ${i}`);
  const log = [
    ...noise.slice(0, 200),
    ' FAIL  src/cart.test.ts > totals',
    'AssertionError: expected 3 to be 4',
    ' ❯ src/cart.test.ts:12:5',
    ...noise.slice(200),
    'Test Files  1 failed | 40 passed',
    'Tests  1 failed | 399 passed',
  ].join('\n');
  const out = failingLines(log, 60);
  assert.ok(out.length <= 60, `${out.length} lines`);
  assert.ok(out.includes('AssertionError: expected 3 to be 4'));
  assert.ok(out.includes(' ❯ src/cart.test.ts:12:5'));
  assert.ok(out.at(-1).startsWith('Tests  1 failed'));
  assert.match(out[0], /^… \d+ lines left out$/);
  assert.ok(!out.some((l) => l === '  ✓ passes case 100'), 'passing lines far from the failure are left out');
});

test('"0 errors" is not a failure, and a log with nothing that looks like one sends its tail', () => {
  const log = [...Array.from({ length: 300 }, (_, i) => `step ${i}`), 'Found 0 errors.', 'Segmentation fault'].join(
    '\n',
  );
  const out = failingLines(log, 20);
  assert.equal(out.length, 20);
  assert.match(out[0], /^… 283 earlier lines left out$/);
  assert.equal(out.at(-1), 'Segmentation fault');
});

test('many failures stop at the cap: the first ones and the summary', () => {
  const log = Array.from({ length: 1000 }, (_, i) => (i % 10 === 0 ? `src/a.ts:${i}:1 - error TS2322: bad` : `ok ${i}`))
    .concat(['Found 100 errors.'])
    .join('\n');
  const out = failingLines(log, 50);
  assert.equal(out.length, 50);
  assert.match(out.join('\n'), /src\/a\.ts:0:1 - error/);
  assert.equal(out.at(-1), 'Found 100 errors.');
  assert.ok(out.some((l) => /more lines left out/.test(l)));
});

test('terminal colours and progress redraws are taken out', () => {
  assert.equal(plain('\x1b[31mred\x1b[0m\n10%\r50%\r100%'), 'red\n100%');
});

test('the line budget is shared between failing checks, at least 20 each', () => {
  assert.equal(shareOf(150, 1), 150);
  assert.equal(shareOf(150, 2), 75);
  assert.equal(shareOf(150, 10), 20);
});

const run = (over = {}) => ({
  sha: 'abc1234def',
  state: 'fail',
  at: 0,
  skipped: [],
  log: 'log/gate-1-abc1234def.log',
  checks: [
    { run: 'npm run lint', result: 'pass', code: 0, ms: 2000, runs: 1 },
    { run: 'npm test', result: 'fail', code: 1, ms: 9000, runs: 3, excerpt: ['x.test.ts:3 expected 1'], lines: 900 },
    { run: 'npm run e2e', result: 'flaky', code: 0, ms: 30000, runs: 2 },
  ],
  ...over,
});

test('the Builder gets one item per failing check with only its lines, then where the whole log is', () => {
  const items = gateItems(run(), '/repo/.factory/log/gate-1-abc.log');
  assert.equal(items.length, 2);
  assert.match(
    items[0],
    /^Gate A: `npm test` failed \(exit 1\)\. The 1 failing lines of its 900:\n\n```\nx\.test\.ts:3 expected 1\n```$/,
  );
  assert.match(items[1], /`\/repo\/\.factory\/log\/gate-1-abc\.log`: read it only if the lines above are not enough/);
  assert.match(items[1], /Passed: `npm run lint`, `npm run e2e`\./);
});

test('uncommitted files are their own item', () => {
  const items = gateItems(run({ checks: [], strays: ['dist/x.js', 'tmp.txt'] }), 'l');
  assert.match(items[0], /files that are not committed: `dist\/x\.js`, `tmp\.txt`/);
});

test('a pass is one line, naming any flaky check', () => {
  const line = passLine(run({ state: 'pass', checks: run().checks.filter((k) => k.result !== 'fail') }));
  assert.equal(
    line,
    'Gate A passed on abc1234: 2 checks in 32 s, no tokens spent; flaky (failed, then passed when run again): `npm run e2e`.',
  );
});

test('a head that passed never runs again; another head or a failure does', () => {
  assert.ok(passedOn(run({ state: 'pass' }), 'abc1234def'));
  assert.ok(!passedOn(run({ state: 'pass' }), 'other'));
  assert.ok(!passedOn(run(), 'abc1234def'));
  assert.ok(!passedOn(undefined, 'abc1234def'));
  assert.ok(!passedOn(run({ state: 'pass' }), ''));
});

test('strays: what git status lists, minus the factory folder', () => {
  assert.deepEqual(
    straysOf(' M src/a.ts\n?? tmp.txt\n?? .factory/x\nR  old.ts -> new.ts\n?? "with space.txt"\n', ['.factory/']),
    ['src/a.ts', 'tmp.txt', 'new.ts', 'with space.txt'],
  );
});

test('with a gate, the Builder is told which checks it runs and to test only what it changes; without, nothing', async () => {
  const { builderNote, verifierNote, notInGate } = await import('../dist/gate.js');
  assert.equal(builderNote(null), '');
  const g = gateOf({ checks: ['npm run lint', { run: 'npm test', paths: ['web/**'] }] });
  const note = builderNote(g);
  assert.match(note, /Gate A runs these checks itself on your pushed head/);
  assert.match(note, /- npm test \(when the change touches web\/\*\*\)/);
  assert.match(note, /Run only the tests for the files you change/);
  // The Verifier: only what the gate did not pass on this very head.
  const passed = run({
    state: 'pass',
    sha: 'h1',
    checks: [{ run: 'npm run lint', result: 'flaky', code: 0, ms: 1, runs: 2 }],
  });
  const verify = [
    { run: 'npm run lint', paths: [] },
    { run: 'npm run e2e', paths: [] },
  ];
  assert.deepEqual(
    notInGate(verify, g, passed, 'h1').map((k) => k.run),
    ['npm run e2e'],
  );
  assert.equal(notInGate(verify, g, passed, 'h2').length, 2, 'a newer head: the gate has not passed it');
  assert.match(
    verifierNote(g, passed, 'h1'),
    /Gate A already passed on h1, run by the factory: `npm run lint` \(flaky: passed when run again\)\. Don't run those again\./,
  );
  assert.equal(verifierNote(g, passed, 'h2'), '');
});

test('a failure on the last line keeps just that and its context, not the tail of passing lines', () => {
  const log = [...Array.from({ length: 200 }, (_, i) => `  ok ${i}`), 'src/a.ts:3:1 error: wrong'].join('\n');
  const out = failingLines(log, 150);
  assert.ok(out.includes('src/a.ts:3:1 error: wrong'));
  assert.ok(!out.includes('  ok 100'));
  assert.ok(out.length < 10, `${out.length} lines`);
});
