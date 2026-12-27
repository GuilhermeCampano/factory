// The board in a terminal (src/tui.ts, docs/terminal.md): the render at 80 and 120 columns, what needs the owner, the
// status line, and the fallback to .factory/state.json when the board is off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import {
  boardFromState,
  canRunCi,
  ciSays,
  confirmLines,
  deployConfirm,
  deployKeys,
  deployLines,
  deployRows,
  ownerCommands,
  boxed,
  commandsFor,
  helpLines,
  keyLine,
  matchCommands,
  overlay,
  paletteLines,
  rowKeys,
  screen,
  splitKeys,
  settingsChange,
  settingsLines,
  settingKey,
  stepSetting,
  pickTakeOver,
  chain,
  epicProgress,
  inboxGroups,
  fit,
  needs,
  order,
  portOf,
  readBoard,
  renderBoard,
  renderCard,
  statusLine,
  sparkLine,
  watchLines,
  watcherSays,
  wrap,
} from '../dist/tui.js';
import { busyBoard, gatedBoard, watchedBoard } from './fakes/busy-board.mjs';

const live = { live: true, at: 0 };
const width = (l) => Array.from(l).length;

test('fit and wrap keep to the width', () => {
  assert.equal(fit('abcdef', 4), 'abc…');
  assert.equal(fit('ab', 4), 'ab  ');
  assert.deepEqual(wrap('Settings in two panes on desktop', 12, 2), ['Settings in', 'two panes o…']);
  assert.deepEqual(wrap('Supercalifragilistic', 8, 2), ['Supercal', 'ifragil…']);
  assert.deepEqual(wrap('Short', 8, 2), ['Short']);
});

for (const w of [80, 120]) {
  test(`at ${w} columns no line is wider than the terminal, and every group shows`, () => {
    for (const board of [busyBoard, gatedBoard]) {
      const lines = renderBoard(board, { width: w, source: live, now: 0 });
      for (const l of lines) assert.ok(width(l) <= w, `${width(l)} > ${w}: ${l}`);
      const text = lines.join('\n');
      for (const g of ['Working · ', 'Needs you · 5', 'In progress', 'Waiting', 'Inbox · 5', 'Done · 4'])
        assert.ok(text.includes(g), g);
      assert.ok(!lines.some((l) => l.includes('\x1b[')), 'no colour unless asked');
      assert.doesNotMatch(text, /│/, 'no columns');
    }
  });
}

test('what needs the owner: stops, a card stopped on an error, a merge and a failed deploy, nothing the crew is fixing', () => {
  const ns = needs(busyBoard).map((n) => `${n.card?.code ?? '-'} ${n.text}`);
  assert.deepEqual(ns, [
    'PAY-04 approve the plan',
    'BOOK-04 stopped: npm test exits 1',
    'BOOK-06 answer 2 questions',
    'PAY-03 merge PR #13',
    '- Web production: deploy failed, roll back or keep it',
  ]);
  const text = renderBoard(busyBoard, { width: 120, source: live, now: 0 }).join('\n');
  // Working opens on its Needs you band: each card's whole pipeline, then what you do.
  assert.match(
    text,
    /Working · 10\n Needs you · 5\n PAY-04 +Split payouts between two shop owners +!P─○─○─○─◇ +Approve the plan/,
  );
  assert.match(text, /PAY-03 +Payout schedule +✓─✓─✓─✓─!M +Merge PR #13/);
  assert.match(text, /BOOK-04 +Wishlist +✓─✕B─○─○─◇ +Stopped: npm test exits 1/);
  assert.match(text, / ! Web production: deploy failed, roll back or keep it/);
  // The red check on PAY-10 is the crew's to fix: an In progress row, not one that needs you.
  assert.match(text, /In progress · 5\n(.*\n)*? PAY-10 +Payout emails +✓─✓─✓─✓─◇M +PR #22 · CI red, the crew is on it/);
});

test('with the gates on, the pipeline has Gate A and Gate B as squares, a failed gate a cross, a held card a bar', () => {
  const text = renderBoard(gatedBoard, { width: 120, source: live, now: 0 }).join('\n');
  // Plan, Build, Gate A, Review, Verify, Gate B, Merge.
  assert.match(text, /PAY-11 +Payout receipts +✓─✓─✕GA─○─○─□─◇ +Gate A failed: back to the Builder/);
  assert.match(text, /PAY-10 +Payout emails +✓─✓─✓─✓─✓─✕GB─◇ +CI red/);
  assert.match(text, /Waiting · 2\n(.*\n)*? PAY-12 +Payout limits +‖P─○─□─○─○─□─◇ +Waits for BOOK-02 Checkout flow/);
  assert.match(text, /○ an agent {2}□ a gate \(\$0\) {2}◇ you/);
  const done = gatedBoard.cards.find((c) => c.code === 'PAY-01');
  assert.equal(chain(gatedBoard, done).marks.join(''), '✓✓✓✓✓✓✓');
  // The letter marks only the step the card is at or stuck on, at any width; the spinner turns on a running step only when a frame is given.
  assert.match(renderBoard(gatedBoard, { width: 80, source: live, now: 0 }).join('\n'), /PAY-11 .*✓─✓─✕GA─○─○─□─◇/);
  const working = gatedBoard.cards.find((c) => c.code === 'BOOK-02');
  assert.equal(chain(gatedBoard, working).marks[1], '●');
  assert.match(chain(gatedBoard, working, 3).marks[1], /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]$/);
});

test('who works on what: ● on the step an agent is at, the queued in Waiting, and no crew line', () => {
  const text = renderBoard(busyBoard, { width: 120, source: live, now: 0 }).join('\n');
  assert.match(text, /BOOK-02 +Checkout flow with saved addresses +✓─●B─○─○─◇ +Tasks 2 of 5/);
  assert.match(text, /Waiting · 1\n PAY-09 +Payouts journey +✓─✓─✓─○V─◇ +In line for the verifier/);
  assert.doesNotMatch(text, /Crew:/);
});

test('Done is one line of its newest three; the Inbox its next five in board order, and what each waits for', () => {
  const text = renderBoard(busyBoard, { width: 120, source: live, now: 0 }).join('\n');
  assert.match(text, /Done · 4\n ✓ PAY-01 [^\n]*, [^\n]* and 1 more\n/);
  assert.doesNotMatch(text, /OPS-01/);
  assert.match(
    text,
    /Inbox · 5\n BOOK-01 +Catalogue page +Next up\n BOOK-05 +Gift wrapping at checkout +Waits for BOOK-02 Checkout flow wit…\n PAY-06/,
  );
});

test('the selected row is drawn in inverse, and the keys move down the rows', () => {
  const lines = renderBoard(busyBoard, { width: 120, color: true, selected: 3, source: live, now: 0 });
  assert.ok(lines.some((l) => l.includes('\x1b[7m BOOK-02')));
  assert.deepEqual(
    order(busyBoard)
      .map((c) => c.code)
      .slice(0, 5),
    ['PAY-04', 'BOOK-04', 'BOOK-06', 'PAY-03', 'BOOK-03'],
  );
  // Done is one line: the keys end on the Inbox.
  assert.equal(order(busyBoard).at(-1)?.column, 'Inbox');
  // Each card is in one group only: needing you wins over in progress.
  for (const b of [busyBoard, gatedBoard]) {
    const ns = order(b).map((c) => c.number);
    assert.equal(new Set(ns).size, ns.length);
  }
});

test('the status line counts what runs, what needs you and the Inbox', () => {
  assert.equal(statusLine(busyBoard, false), 'factory: 4 running · 5 need you · 5 in inbox');
  assert.equal(
    statusLine({ ...busyBoard, auto: false, cards: [], deployStops: [] }, false),
    'factory: 0 running · 0 need you · 0 in inbox · Auto off',
  );
  assert.equal(statusLine(null, false), 'factory: board off');
});

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-tui-'));
  fs.mkdirSync(path.join(dir, '.factory'));
  fs.writeFileSync(path.join(dir, 'factory.json'), JSON.stringify({ repo: 'me/app', port: 4999 }));
  const day = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(
    path.join(dir, '.factory/state.json'),
    JSON.stringify({
      auto: true,
      spend: { [day]: 4.5 },
      cards: {
        7: { number: 7, title: 'Refunds', code: 'PAY-02', url: 'u', stage: 'review', pr: 12, running: 'reviewer' },
        9: {
          number: 9,
          title: 'Split payouts',
          code: 'PAY-04',
          url: 'u',
          stage: 'plan',
          waiting: { title: 'approve the plan', kind: 'approve' },
        },
        8: { number: 8, title: 'Payout schedule', code: 'PAY-03', url: 'u', stage: 'merge', pr: 13, ci: 'passing' },
        6: { number: 6, title: 'Card charge', code: 'PAY-01', url: 'u', stage: 'done', doneAt: 5 },
      },
    }),
  );
  return dir;
}

test('the port: FACTORY_PORT, else factory.json, else 4400', () => {
  const dir = repo();
  assert.equal(portOf(dir), 4999);
  assert.equal(portOf(os.tmpdir()), Number(process.env.FACTORY_PORT) || 4400);
});

test('with the board off it reads .factory/state.json, says so, and shows nothing as running', async () => {
  const dir = repo();
  const s = boardFromState(dir);
  assert.equal(s?.board.spentToday, 4.5);
  assert.deepEqual(
    s?.board.cards.map((c) => `${c.code} ${c.column}`),
    ['PAY-01 Done', 'PAY-02 Review', 'PAY-03 Merge', 'PAY-04 Plan'],
  );
  assert.deepEqual(s?.board.columns, ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done']);
  assert.ok(s?.board.cards.every((c) => !c.working));
  const r = await readBoard(dir, 1); // nothing listens on port 1
  assert.equal(r?.source.live, false);
  const text = renderBoard(r.board, { width: 80, source: r.source }).join('\n');
  assert.match(text, /board off · saved \d\d:\d\d/);
  assert.match(text, /Not live: the board is off/);
  assert.match(text, /PAY-04 +Split payouts +!P─○─○─○─◇ +Approve the plan/);
  assert.match(text, /PAY-03 +Payout schedule +✓─✓─✓─✓─!M +Merge PR #13/);
  assert.equal(boardFromState(os.tmpdir()), null);
});

test('it reads the live board when one answers, and the CLI prints it', async () => {
  const srv = http.createServer((q, r) => r.end(q.url === '/api/board' ? JSON.stringify(busyBoard) : '{}'));
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const port = srv.address().port;
  try {
    const r = await readBoard(os.tmpdir(), port);
    assert.equal(r?.source.live, true);
    assert.equal(r?.board.repo, 'me/app');
    const out = await new Promise((ok, no) =>
      import('node:child_process').then(({ execFile }) =>
        execFile('node', ['dist/server.js', 'board', '--port', String(port), '--width', '80'], (e, so) =>
          e ? no(e) : ok(so),
        ),
      ),
    );
    assert.match(out, /me\/app · Auto on · \$18.40 of \$30 today/);
    assert.ok(out.split('\n').every((l) => width(l) <= 80));
  } finally {
    srv.close();
  }
});

test('the status line is empty in a repo without the factory, and reads the folder Claude Code gives', () => {
  const run = (input, cwd) =>
    execFileSync('node', [path.resolve('dist/server.js'), 'statusline'], {
      input,
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
    }).toString();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-tui-none-'));
  assert.equal(run('{}', empty), '');
  const dir = repo();
  assert.equal(run(JSON.stringify({ workspace: { current_dir: dir } }), empty), 'factory: board off');
});

test('--watch refuses without a terminal', () => {
  assert.throws(
    () => execFileSync('node', ['dist/server.js', 'board', '--watch'], { stdio: 'pipe' }),
    /needs a terminal/,
  );
});

test('a card opened: its stop with lettered options, PR and CI, tasks, QA and the latest log lines', () => {
  const c = {
    ...busyBoard.cards.find((x) => x.code === 'BOOK-06'),
    epic: { code: 'BOOK', title: 'Online bookstore' },
    branch: 'feature/book-06-search-by-author',
    spec: 'docs/specs/book-06-search-by-author.md',
    ci: 'failing',
    checks: [
      { name: 'e2e', status: 'failure' },
      { name: 'lint', status: 'success' },
    ],
    tasks: [
      { done: true, text: '1 the search route' },
      { done: false, text: '2 partial names' },
    ],
    qa: [{ id: 'H1', text: 'a full name finds the book', check: 'e2e', done: true }],
  };
  const log = [
    { at: 0, kind: 'progress', agent: 'verifier', text: 'hidden' },
    { at: Date.now(), kind: 'tool', agent: 'verifier', text: 'Bash · npm run e2e', about: 'Run the e2e tests' },
  ];
  for (const w of [80, 120]) {
    const lines = renderCard(c, log, { width: w });
    for (const l of lines) assert.ok(width(l) <= w, `${width(l)} > ${w}: ${l}`);
    const text = lines.join('\n');
    assert.match(text, /^BOOK-06 Search by author +#11 · Verify/);
    assert.match(text, /Epic BOOK Online bookstore · branch feature\/book-06-search-by-author/);
    assert.match(
      text,
      /! Waiting on you: answer 2 questions\n {2}1\. Match partial names\?\n {5}a\) Yes \(recommended\)\n {5}b\) No\n {2}2\. Sort by\?/,
    );
    assert.match(text, /PR #21 · CI red\n {2}✗ e2e\n/);
    assert.match(text, /Tasks 1\/2\n {2}✓ 1 the search route\n {2}○ 2 partial names/);
    assert.match(text, /QA 1\/1\n {2}✓ H1 a full name finds the book \(e2e\)/);
    assert.match(text, /Log\n {2}\d\d:\d\d verifier +Run the e2e tests$/);
    assert.doesNotMatch(text, /hidden|lint/);
  }
});

test('a row keeps the title to one line, cut with an ellipsis', () => {
  const long = 'Lookup evaluation passes: combined answers, kinship pronouns, unreadable replies';
  const card = busyBoard.cards.find((c) => c.column === 'Review');
  const b = { ...busyBoard, cards: busyBoard.cards.map((c) => (c === card ? { ...c, title: long } : c)) };
  const rows = renderBoard(b, { width: 120, source: live, now: 0 }).filter((l) => l.includes(' Look'));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /Look[^─]*… ✓─✓─●R/);
  assert.ok(rows.every((l) => !l.includes('unreadable')));
});

// An epic of 9 stories: 2 merged, 1 in flight, 6 in the Inbox; one of 2 with 1 in the Inbox; one story with no epic.
const epicBoard = () => {
  const inbox = (number, code, title) => ({
    ...busyBoard.cards[0],
    number,
    code,
    title,
    column: 'Inbox',
    waitsFor: [],
  });
  const cards = [
    inbox(40, 'PLAY-03', 'Star meter'),
    inbox(41, 'PLAY-04', 'Streak freeze'),
    inbox(50, 'PAY-06', 'Receipts by email'),
    inbox(42, 'PLAY-05', 'Sound on a right answer'),
    inbox(43, 'PLAY-06', 'Daily goal'),
    inbox(44, 'PLAY-07', 'Badges'),
    inbox(60, '', 'Bump Node to 24'),
    inbox(45, 'PLAY-08', 'Leaderboard'),
  ];
  const st = (number, column, closed = false) => ({ number, column, closed });
  return {
    ...busyBoard,
    deployStops: [],
    cards,
    epics: [
      {
        number: 30,
        code: 'PLAY',
        title: 'Play mode',
        stories: [
          st(31, 'Closed', true),
          st(32, 'Done'),
          st(33, 'Build'),
          ...[40, 41, 42, 43, 44, 45].map((n) => st(n, 'Inbox')),
        ],
      },
      { number: 35, code: 'PAY', title: 'Payouts', stories: [st(36, 'Done'), st(50, 'Inbox')] },
    ],
  };
};

test('the Inbox groups its cards by epic in run order, each epic with its progress, a big one folded', () => {
  const b = epicBoard();
  assert.deepEqual(epicProgress(b.epics[0]), { merged: 2, flight: 1, total: 9 });
  const groups = inboxGroups(b, b.cards);
  assert.deepEqual(
    groups.map((g) => [g.epic?.code ?? null, g.cards.length, g.shown.map((c) => c.number)]),
    [
      ['PLAY', 6, [40, 41, 42]],
      ['PAY', 1, [50]],
      [null, 1, [60]],
    ],
  );
  const text = renderBoard(b, { width: 120, source: live, now: 0 }).join('\n');
  assert.match(text, /Inbox · 8\n PLAY +Play mode +█+░+ +2 of 9 merged · 1 in flight\n PLAY-03 +Star meter +Next up\n/);
  assert.match(
    text,
    / +\+ 3 more in PLAY\n PAY +Payouts +█+░+ +1 of 2 merged\n PAY-06 +Receipts by email\n +No epic\n #60 +Bump Node to 24/,
  );
  // The keys move only through the rows drawn.
  assert.deepEqual(
    order(b).map((c) => c.number),
    [40, 41, 42, 50, 60],
  );
});

test('an Inbox with no epics is one list, its next five, as before', () => {
  const b = { ...epicBoard(), epics: [] };
  const text = renderBoard(b, { width: 120, source: live, now: 0 }).join('\n');
  assert.doesNotMatch(text, /No epic|merged/);
  assert.match(text, /and 3 more/);
});

test('the release watch: one line with a pill per release; w opens a row per release, a problem with its numbers', () => {
  const rel = (extra) => ({
    deployId: 'd',
    targetName: 'API',
    env: 'production',
    sha: 'abcdef1234',
    release: 3,
    rollback: false,
    at: Date.now(),
    ships: [{ code: 'PAY-01', title: 'Card charge' }],
    windows: [
      { hours: 1, status: 'done', result: 'ok', to: 0 },
      { hours: 24, status: 'done', result: 'problem', to: 0 },
      { hours: 72, status: 'waiting', to: 0 },
    ],
    state: 'problem',
    partial: false,
    reason: '',
    summary: 'Errors rose on POST /v1/charges.',
    checks: [
      { source: 'AWS', name: 'Lambda errors', before: 3, after: 41, status: 'problem' },
      { source: 'AWS', name: 'p95', before: 410, after: 430, unit: ' ms', status: 'ok' },
    ],
    next: { hours: 72, to: 0 },
    ...extra,
  });
  const rs = [
    rel(),
    rel({
      deployId: 'w',
      targetName: 'Web',
      release: 13,
      state: 'replaced',
      reason: 'A newer release replaced it.',
      windows: [{ hours: 1, status: 'skipped', to: 0 }],
      checks: [],
      next: null,
    }),
  ];
  const shut = watchLines(rs, 120, false, false).join('\n');
  assert.match(shut, /^W Watching 1 release +API r3 · Lambda errors 3 → 41 +w ▾$/);
  assert.doesNotMatch(shut, /Web r13/); // a replaced release has no pill
  const open = watchLines(rs, 120, false, true).join('\n');
  assert.match(open, /API r3 +abcdef1 +✓1h─!24h─○72h +Lambda errors 3 → 41/);
  assert.match(open, /PAY-01 Card charge · out \d\d:\d\d/);
  assert.match(open, /Watcher: Errors rose on POST \/v1\/charges\./);
  assert.match(open, /AWS · Lambda errors +3 → 41/);
  assert.match(open, /AWS · p95 +410 ms → 430 ms/); // every number the sources read
  assert.match(open, /Web r13 +abcdef1 +·1h +A newer release replaced it\./);
  assert.deepEqual(watchLines([], 120, false, true), []);
});

test('a sparkline in blocks: before and after on one scale from zero', () => {
  assert.equal(sparkLine(undefined), null);
  assert.deepEqual(sparkLine({ before: [0, 0], after: [7, 7] }), ['▁▁', '██']);
  assert.deepEqual(sparkLine({ before: [0, 7], after: [] }), ['▁█', '']);
});

// eslint-disable-next-line no-control-regex -- the colour codes paint() writes
const plainText = (l) => l.replace(/\x1b\[[0-9;]*m/g, '');
const keysOf = (c, x) => rowKeys(c, x).map((k) => `${k.key} ${k.word}`);
const byCode = (code) => busyBoard.cards.find((c) => c.code === code);

test('the footer shows only the keys the selected row can use, then : and ?', () => {
  const ctx = { live: true, opened: false };
  // A stop: answer it; no PR yet, so o opens the issue.
  assert.deepEqual(keysOf(byCode('PAY-04'), ctx), ['a answer', '⏎ open', 'o issue', ': commands', '? help']);
  // Working with a PR: message, pause or take over its agent; o opens the PR.
  const pr = busyBoard.cards.find((c) => c.pr && !c.waiting && !c.paused && !c.error && c.column !== 'Done');
  assert.deepEqual(keysOf(pr, ctx), ['m message', 'p pause', 't take over', '⏎ open', 'o PR', ': commands', '? help']);
  // The Inbox: start it. Paused or stopped on an error: carry it on.
  assert.deepEqual(keysOf(byCode('BOOK-01'), ctx).slice(0, 2), ['s start', '⏎ open']);
  assert.ok(keysOf({ ...pr, paused: true }, ctx).includes('s continue'));
  assert.ok(!keysOf({ ...pr, paused: true }, ctx).includes('p pause'));
  assert.ok(keysOf(byCode('BOOK-04'), ctx).includes('s continue'), 'stopped on an error');
  // With the board off a stop cannot be answered.
  assert.ok(!keysOf(byCode('PAY-04'), { live: false, opened: false }).includes('a answer'));
  // A card open in full: back and next card first.
  assert.deepEqual(keysOf(byCode('PAY-04'), { live: true, opened: true }).slice(0, 3), [
    'esc back',
    '↑↓ next card',
    'a answer',
  ]);
  // Gate A stopped on a failed check: r reruns it.
  const ga = gatedBoard.cards.find((c) => c.column === 'Gate A' && c.gate?.state === 'fail' && c.waiting);
  if (ga) assert.ok(keysOf(ga, ctx).includes('r rerun failed'));
  // No card at all: only : and ?.
  assert.deepEqual(keysOf(null, ctx), [': commands', '? help']);
});

test('the key line fits the width and keeps : and ? when it must drop some', () => {
  const keys = rowKeys(byCode('PAY-04'), { live: true, opened: true });
  for (const w of [30, 60, 100]) {
    const l = plainText(keyLine(keys, w, true));
    assert.ok(width(l) <= w, `${width(l)} > ${w}: ${l}`);
    assert.match(l, /: commands {2}\? help$/);
  }
  assert.ok(!keyLine(keys, 100, false).includes('\x1b['), 'no colour unless asked');
});

test('? help: every key and the marks, in a frame that fits at 60 and 100 columns', () => {
  for (const W of [60, 100]) {
    const bw = Math.min(W - 2, 80);
    const box = boxed('Keys', helpLines(bw, true), bw, true);
    for (const l of box) assert.equal(width(plainText(l)), bw, plainText(l));
    const text = box.map(plainText).join('\n');
    for (const want of ['select a row', 'answer its stop', 'commands', 'Marks', '✓ done', '□ a gate ($0)'])
      assert.ok(text.includes(want), want);
    assert.match(box[0], /╭─/);
    assert.match(plainText(box.at(-1)), /^╰─+╯$/);
  }
  assert.match(helpLines(80, false, true).join('\n'), /P B GA R V GB M/);
  assert.match(helpLines(80, false, false).join('\n'), /P B R V M/);
});

test('a box over the board: centred, the rest of each line kept, nothing wider than the terminal', () => {
  const W = 100;
  const bg = renderBoard(busyBoard, { width: W, color: true, source: live, now: 0, legend: false });
  const box = boxed('Keys', helpLines(80, true), 80, true);
  const out = overlay(bg, box, W, 2, true);
  assert.equal(out.length, bg.length);
  for (const l of out) assert.ok(width(plainText(l)) <= W);
  assert.equal(plainText(out[2]).indexOf('╭'), 10);
  assert.equal(plainText(out[0]), plainText(bg[0]), 'the header stays');
});

test('without the legend the board ends on its last group: the live view moves it into ? help', () => {
  const lines = renderBoard(busyBoard, { width: 100, source: live, now: 0, legend: false });
  assert.ok(!lines.join('\n').includes('✓ done  ● now'));
  assert.match(lines.at(-1), /PAY-01 Card charge/);
  assert.ok(renderBoard(busyBoard, { width: 100, source: live, now: 0 }).at(-1).includes('✓ done'));
});

test(': commands: only what the row allows, found by any part of the name', () => {
  const ctx = { live: true, opened: false, releases: false };
  const ids = (c) => commandsFor(c, ctx).map((m) => m.id);
  assert.ok(ids(byCode('PAY-04')).includes('answer'));
  assert.ok(!ids(byCode('PAY-04')).includes('pr'), 'no PR yet');
  assert.ok(!ids(byCode('PAY-04')).includes('watch'), 'no releases');
  assert.ok(!ids(byCode('PAY-04')).includes('rerun'));
  assert.ok(ids(byCode('BOOK-01')).includes('start') && !ids(byCode('BOOK-01')).includes('pause'));
  assert.ok(ids(byCode('BOOK-02')).includes('takeover') && ids(byCode('BOOK-02')).includes('interrupt'));
  assert.ok(ids(null).includes('auto'), 'Auto is the board, not a row');
  assert.ok(!commandsFor(byCode('BOOK-02'), { ...ctx, live: false }).some((m) => m.id === 'pause'), 'board off');
  const all = commandsFor(byCode('PAY-04'), ctx);
  assert.equal(matchCommands(all, 'ans')[0].id, 'answer');
  assert.equal(matchCommands(all, 'issue')[0].id, 'issue');
  assert.equal(matchCommands(all, 'web')[0].id, 'web', 'a word that starts with it');
  assert.equal(matchCommands(all, 'rba')[0].id, 'refresh', 'letters in order: Read the Board Again');
  assert.deepEqual(matchCommands(all, 'zzz'), []);
  assert.equal(matchCommands(all, '').length, all.length);
  const body = paletteLines('ans', matchCommands(all, 'ans'), 0, 66, false);
  assert.equal(body[0], ': ans ');
  assert.match(body[2], /^▸ Answer the stop +a$/);
  assert.ok(paletteLines('zzz', [], 0, 66, false).includes('Nothing matches.'));
});

test('one frame of the live view: the board, the row line and its keys; ? and : drawn over it; nothing too wide', () => {
  const base = { board: busyBoard, source: live, width: 100, height: 40, color: true, port: 4400, selected: 9 };
  const text = (f) => f.map(plainText).join('\n');
  const f = screen(base);
  assert.ok(f.length <= 40);
  for (const l of f) assert.ok(width(plainText(l)) <= 100, plainText(l));
  assert.match(plainText(f.at(-2)), /^PAY-04 Split payouts between two shop owners/);
  assert.equal(plainText(f.at(-1)), 'a answer  ⏎ open  o issue  : commands  ? help');
  assert.doesNotMatch(text(f), /✓ done {2}● now/, 'the legend is in ? help');
  assert.doesNotMatch(text(f), /need you · /, 'the header does not repeat the counts');
  const h = screen({ ...base, help: true });
  assert.match(text(h), /╭─ Keys/);
  assert.equal(plainText(h.at(-1)), 'esc close');
  const p = screen({ ...base, palette: { q: 'ans', at: 0 } });
  assert.match(text(p), /╭─ Commands[^]*: ans[^]*▸ Answer the stop/);
  assert.equal(plainText(p.at(-1)), '↑↓ choose  ⏎ run  esc close');
  const n = screen({ ...base, note: 'No PR yet.' });
  assert.equal(plainText(n.at(-1)).trimEnd(), 'No PR yet.');
  // A short window: the board is cut, the footer stays.
  const s = screen({ ...base, height: 12, help: true });
  assert.equal(s.length, 12);
  assert.equal(plainText(s.at(-1)), 'esc close');
  // No board yet: it says where it waits.
  assert.match(text(screen({ ...base, board: null, source: null })), /Waiting for the board on port 4400/);
});

test('the watcher is clear: the header says what it reads or when it reads next, a flagged release needs you', () => {
  const lines = renderBoard(watchedBoard, { width: 120, source: live, now: 0, frame: 1, legend: false });
  const text = lines.join('\n');
  assert.match(lines[0], /· watcher ⠙ reading Web r14/);
  assert.match(text, /Needs you · 6\n[^]* ! API r9: Lambda errors 3 → 41, roll back or keep it\n/);
  assert.deepEqual(
    needs(watchedBoard)
      .map((n) => n.text)
      .slice(-1),
    ['API r9: Lambda errors 3 → 41, roll back or keep it'],
  );
  // Nothing being read: the next check. Nothing to watch: nothing in the header.
  const later = watchedBoard.releases.map((r) => ({ ...r, state: 'watching', next: { hours: 24, to: 0 } }));
  assert.match(watcherSays(later), /^watcher · next API r9 24 h at \d\d:\d\d$/);
  assert.equal(watcherSays([]), null);
  assert.doesNotMatch(renderBoard(busyBoard, { width: 120, source: live, now: 0 })[0], /watcher/);
});

test('a chunk of keys splits into keys, an arrow kept whole (its A is not Auto)', () => {
  assert.deepEqual(splitKeys('jjk'), ['j', 'j', 'k']);
  assert.deepEqual(splitKeys('j\x1b[A'), ['j', '\x1b[A']);
  assert.deepEqual(splitKeys('\x1b[B\x1b[A'), ['\x1b[B', '\x1b[A']);
  assert.deepEqual(splitKeys('\x1b'), ['\x1b']);
});

test('a flagged release is in Needs you only while it stops the line; kept, it leaves', () => {
  const kept = { ...watchedBoard, deployStops: busyBoard.deployStops };
  assert.ok(!needs(kept).some((n) => n.text.startsWith('API r9')), 'kept or rolled back: no stop, no row');
  assert.doesNotMatch(renderBoard(kept, { width: 120, source: live, now: 0 }).join('\n'), /! API r9/);
  // A line stop whose release left the strip still says what to do.
  const gone = { ...watchedBoard, releases: [] };
  assert.ok(needs(gone).some((n) => n.text === 'API production: the watcher stopped the line, roll back or keep it'));
  // Counted once: Web's failed deploy and API's line stop.
  assert.equal(needs(watchedBoard).filter((n) => !n.card).length, 2);
});

test('take over: the latest session, and none while an agent works in the worktree', () => {
  const planner = { agent: 'planner', blocked: null };
  assert.equal(pickTakeOver([planner, { agent: 'builder', blocked: null }])?.agent, 'builder');
  assert.equal(pickTakeOver([planner, { agent: 'builder', blocked: 'running' }]), undefined);
  assert.equal(pickTakeOver([planner, { agent: 'builder', blocked: 'gone' }])?.agent, 'planner');
  assert.equal(pickTakeOver([]), undefined);
});

test('? help on an 80 by 24 terminal: three columns, the marks and the bottom edge all show; a tiny pane does not crash', () => {
  const base = { board: busyBoard, source: live, width: 80, height: 24, color: false, port: 4400, selected: 9 };
  const f = screen({ ...base, help: true }).join('\n');
  assert.match(f, /Move +This row +Board/);
  assert.match(f, /Marks/);
  assert.match(f, /╰─+╯/);
  for (const w of [1, 3, 10]) {
    assert.doesNotThrow(() => screen({ ...base, width: w, help: true }));
    assert.doesNotThrow(() => screen({ ...base, width: w, palette: { q: '', at: 0 } }));
  }
});

test('Settings: the crew as a grid and the limits; ←→ changes a choice into the draft, saved as one change', () => {
  const view = {
    crew: [
      { name: 'planner', model: 'claude-opus-5-6', effort: 'high', limit: 1 },
      { name: 'builder', model: 'claude-opus-5-6', effort: 'medium', limit: 2 },
    ],
    maxInFlight: 8,
    dailyBudgetUsd: null,
    cardBudgetUsd: null,
  };
  let st = { view, draft: {}, row: 1, col: 0 };
  assert.equal(settingKey(st), 'crew.builder.model');
  st = stepSetting(st, 1);
  assert.deepEqual(st.draft, { 'crew.builder.model': 'claude-opus-5-5' });
  st = stepSetting(st, -1);
  assert.deepEqual(st.draft, {}, 'back to the saved choice: no change');
  st = stepSetting({ ...st, col: 1 }, 1);
  st = stepSetting({ ...st, row: 2, col: 0 }, -1);
  assert.equal(settingKey({ ...st, row: 2 }), 'maxInFlight');
  assert.deepEqual(settingsChange(st.draft), { crew: { builder: { effort: 'high' } }, maxInFlight: 6 });
  const text = settingsLines(st, 80, false).join('\n');
  assert.match(text, /Planner +Opus 5\.6 +high +1/);
  assert.match(text, /Cards in flight +‹ 6 ›/);
  assert.match(text, /Daily budget +none/);
  assert.match(text, /2 changes not saved: s saves them to factory.local.json/);
  for (const l of boxed('Settings', settingsLines(st, 78, true), 78, true)) assert.equal(width(plainText(l)), 78);
  // The Opus list wraps round: from Haiku, → goes back to Opus 5.6.
  const last = {
    view: { ...view, crew: [{ name: 'builder', model: 'haiku', effort: 'low', limit: 1 }] },
    draft: {},
    row: 0,
    col: 0,
  };
  assert.equal(stepSetting(last, 1).draft['crew.builder.model'], 'claude-opus-5-6');
});

test('Settings: a saved value the choices lack steps from where it is, never to "none"', () => {
  const view = { crew: [], maxInFlight: 7, dailyBudgetUsd: 25, cardBudgetUsd: 3 };
  const at = (row, d) => stepSetting({ view, draft: {}, row, col: 0 }, d).draft;
  assert.deepEqual(at(1, 1), { dailyBudgetUsd: 30 });
  assert.deepEqual(at(1, -1), { dailyBudgetUsd: 20 });
  assert.deepEqual(at(0, 1), { maxInFlight: 8 });
  assert.deepEqual(at(2, -1), { cardBudgetUsd: 2 });
  const pinned = {
    view: { ...view, crew: [{ name: 'builder', model: 'claude-sonnet-5-5', effort: 'low', limit: 1 }] },
  };
  assert.equal(stepSetting({ ...pinned, draft: {}, row: 0, col: 0 }, 1).draft['crew.builder.model'], 'claude-opus-5-6');
});

// ---------- Deploy (d): CI on main, what ships where, the owner's commands ----------
// eslint-disable-next-line no-control-regex -- the colour codes paint() writes
const strip = (l) => l.replace(/\x1b\[[0-9;]*m/g, '');
const HEAD = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0';
const env = (over = {}) => ({
  name: 'production',
  sha: '0de4239aaaa',
  at: Date.parse('2026-12-24T10:00:00Z'),
  next: HEAD.slice(0, 7),
  source: HEAD,
  pending: [
    { sha: 'b1', pr: 11, code: 'PAY-01', title: 'Card charge', subject: 'Card charge' },
    { sha: 'b2', pr: 10, code: '', title: '', subject: 'Add the payouts table' },
  ],
  migrations: ['api/migrations/003_payouts.sql'],
  running: null,
  failed: null,
  kept: '',
  rollback: { live: 'd9', from: '0de4239aaaa', to: '7179a92bbbb' },
  lineStop: null,
  ...over,
});
const dview = {
  base: 'main',
  targets: [
    { id: 'api', name: 'API', envs: [env()], busy: false, afterNote: '' },
    {
      id: 'web',
      name: 'Web',
      envs: [env({ sha: HEAD, pending: [], migrations: [], rollback: null })],
      busy: false,
      afterNote: '',
    },
  ],
};
const ci = (over = {}) => ({
  base: 'main',
  sha: HEAD,
  state: 'none',
  checks: [],
  running: false,
  via: 'workflow',
  ...over,
});
const terraform = [
  { name: 'plan', run: 'scripts/tf.sh plan', about: 'Terraform plan (asks your MFA code)' },
  {
    name: 'apply',
    run: 'scripts/tf.sh apply',
    about: 'apply the saved plan',
    confirm: 'Apply the saved plan to production?',
  },
];
const dst = (over = {}) => ({ view: dview, ci: ci(), commands: terraform, row: 0, ...over });

test('CI on main says once whether the commit a deploy ships passed, and what c does', () => {
  assert.match(ciSays(ci()).text, /^○ No CI on main a1b2c3d yet · c runs it$/);
  assert.match(ciSays(ci({ state: 'passing' })).text, /^✓ CI passed on main a1b2c3d$/);
  assert.match(
    ciSays(
      ci({
        state: 'failing',
        checks: [
          { name: 'check', status: 'SUCCESS' },
          { name: 'e2e', status: 'FAILURE' },
        ],
      }),
    ).text,
    /^✗ CI failed on main a1b2c3d: e2e · c runs it$/,
  );
  assert.match(ciSays(ci({ running: true })).text, /CI running on main a1b2c3d$/);
  assert.match(ciSays(ci({ via: null })).text, /nothing runs CI here: set localCi or handoff\.ci/);
  assert.match(
    ciSays(ci({ state: 'incomplete', missing: ['e2e'] })).text,
    /^◐ CI on main a1b2c3d: e2e never reported · c runs it$/,
  );
  assert.equal(canRunCi(ci({ state: 'incomplete' })), true);
  assert.equal(canRunCi(ci({ state: 'pending' })), false);
  assert.equal(canRunCi(ci({ state: 'passing' })), false);
  assert.equal(canRunCi(null), false);
});

test('the Deploy screen: CI first, each environment, the chosen one opened with what ships, then the commands', () => {
  const lines = deployLines(dst(), 100, false).map((l) => l.trimEnd());
  assert.equal(lines[0], 'Deploy · main');
  assert.match(lines[1], /No CI on main/);
  const at = lines.findIndex((l) => l.startsWith('▸  production'));
  assert.ok(at > 0, lines.join('\n'));
  assert.match(lines[at], /0de4239 since 24 Dec \d\d:\d\d · 2 to ship/);
  assert.equal(lines[at + 1], '     PAY-01  Card charge');
  assert.equal(lines[at + 2], '     PR 10  Add the payouts table');
  assert.match(lines[at + 3], /Changes the database: api\/migrations\/003_payouts\.sql/);
  assert.ok(
    lines.some((l) => /^ {3}production +a1b2c3d since .* · up to date$/.test(l)),
    'Web is up to date, closed',
  );
  assert.ok(lines.includes('Commands'));
  assert.ok(lines.some((l) => /^ {3}plan +Terraform plan \(asks your MFA code\)$/.test(l)));
  assert.deepEqual(
    deployRows(dst()).map((r) => r.kind),
    ['env', 'env', 'cmd', 'cmd'],
  );
  for (const w of [40, 80]) for (const l of deployLines(dst(), w, true)) assert.ok(strip(l).length <= w);
});

test('Deploy keys follow the row: deploy and roll back on an environment, run on a command, c until CI passes', () => {
  const words = (st) => deployKeys(st).map((k) => `${k.key} ${k.word}`);
  assert.deepEqual(words(dst()), ['↑↓ row', '⏎ deploy a1b2c3d', 'r roll back to 7179a92', 'c run CI', 'esc back']);
  assert.deepEqual(words(dst({ row: 1, ci: ci({ state: 'passing' }) })), ['↑↓ row', 'esc back']);
  assert.deepEqual(words(dst({ row: 3 })), ['↑↓ row', '⏎ run', 'c run CI', 'esc back']);
  assert.ok(!words(dst({ ci: ci({ running: true }) })).includes('c run CI'), 'not while it runs');
});

test('the deploy box says what ships, the database change and CI that has not passed, before the y', () => {
  const c = deployConfirm(dst());
  assert.equal(c.title, 'Deploy a1b2c3d to production?');
  assert.deepEqual(c.act, { kind: 'deploy', target: 'api', env: 'production', sha: HEAD });
  const text = c.lines.join('\n');
  assert.match(text, /API, from 0de4239\./);
  assert.match(text, /What ships \(2\)\n {2}PAY-01 {2}Card charge\n {2}PR 10 {2}Add the payouts table/);
  assert.match(text, /Changes the database/);
  assert.match(text, /CI has not passed on a1b2c3d\./);
  assert.doesNotMatch(deployConfirm(dst({ ci: ci({ state: 'passing' }) })).lines.join('\n'), /CI/);
  assert.match(deployConfirm(dst({ ci: ci({ state: 'failing' }) })).lines.join('\n'), /CI failed on a1b2c3d\./);
  // CI read for another commit, or not read: unknown, and said so.
  assert.match(deployConfirm(dst({ ci: null })).lines.join('\n'), /CI on a1b2c3d is unknown\./);
  assert.match(
    deployConfirm(dst({ ci: ci({ state: 'passing', sha: 'ffff' }) })).lines.join('\n'),
    /CI on a1b2c3d is unknown\./,
  );
  assert.equal(deployConfirm(dst({ row: 1 })), 'Web production is up to date.');
  const busy = { ...dview, targets: [{ ...dview.targets[0], busy: true }] };
  assert.equal(deployConfirm(dst({ view: busy })), 'API is deploying now.');
  const box = confirmLines(c, 60);
  assert.ok(!box.some((l) => /y yes/.test(l)), 'the keys are in the footer only');
});

test('r asks to roll back to the release before; a command asks its own question', () => {
  const r = deployConfirm(dst(), true);
  assert.equal(r.title, 'Roll back API production?');
  assert.deepEqual(r.act, { kind: 'rollback', target: 'api', env: 'production', live: 'd9' });
  assert.equal(deployConfirm(dst({ row: 1 }), true), 'Web production has nothing Factory can roll back to.');
  const apply = deployConfirm(dst({ row: 3 }));
  assert.deepEqual(apply.lines, ['scripts/tf.sh apply', '', 'Apply the saved plan to production?']);
  assert.deepEqual(apply.act, { kind: 'cmd', i: 1 });
});

test('factory.json commands are in the : list by name, so :plan finds the Terraform plan', () => {
  assert.deepEqual(
    ownerCommands({ commands: [...terraform, { name: 1 }, null] }).map((c) => c.name),
    ['plan', 'apply'],
  );
  assert.deepEqual(ownerCommands({}), []);
  const list = commandsFor(null, { live: true, opened: false, commands: terraform });
  assert.equal(matchCommands(list, 'plan')[0].id, 'cmd:plan');
  assert.equal(matchCommands(list, 'apply')[0].id, 'cmd:apply');
  assert.equal(matchCommands(list, 'ci')[0].name, 'Run CI on main');
  assert.equal(matchCommands(list, 'deploy')[0].key, 'd');
});

test('screen() shows the Deploy screen in place of the board, and its box over it', () => {
  const s = {
    board: null,
    source: { live: true },
    width: 90,
    height: 30,
    color: false,
    port: 4400,
    selected: null,
    deploy: dst({ row: 3, confirm: deployConfirm(dst({ row: 3 })) }),
  };
  const out = screen(s).map((l) => l.trimEnd());
  assert.ok(out.length <= 30);
  assert.equal(out[0], 'Deploy · main');
  assert.ok(out.some((l) => l.includes('Apply the saved plan to production?')));
  assert.match(out.at(-1), /y yes/);
  const plain = screen({ ...s, deploy: dst() });
  assert.match(plain.at(-1), /⏎ deploy a1b2c3d/);
});
