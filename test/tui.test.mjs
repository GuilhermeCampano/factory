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
  chain,
  epicProgress,
  inboxGroups,
  keysFor,
  fit,
  needs,
  order,
  portOf,
  readBoard,
  renderBoard,
  renderCard,
  renderHelp,
  statusLine,
  sparkLine,
  watchLines,
  wrap,
} from '../dist/tui.js';
import { busyBoard, gatedBoard } from './fakes/busy-board.mjs';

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
  assert.match(text, /not running: this is the last state it saved/);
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
    assert.match(out, /me\/app · (\d+ need you · )?\d+ working · Auto on/);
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
  assert.match(shut, /^W Watching 1 release · 1 needs you +API r3 · Lambda errors 3 → 41 +w ▾$/);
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

test('the keys under the live board are only those that do something on the selected card', () => {
  const base = { number: 1, url: 'https://github.com/me/app/issues/1', column: 'Plan', waiting: null, pr: null };
  const keys = (c, o = {}) => keysFor(c && { ...base, ...c }, { live: true, width: 120, ...o });
  assert.equal(keys({}), 'Enter steps · c details · o issue · h help · q quit');
  assert.equal(keys({ working: true }), 'm message · Enter steps · c details · o issue · h help · q quit');
  const waiting = { title: 'Approve the plan', kind: 'approve' };
  assert.equal(keys({ waiting }), 'a answer · Enter steps · c details · h help · q quit');
  assert.equal(keys({ pr: 7 }), 'p open PR · Enter steps · c details · h help · q quit');
  const stopped = { column: 'Gate A', gate: { state: 'fail' }, waiting, pr: 7 };
  assert.match(keys(stopped), /^a answer · r rerun failed checks · p open PR · /);
  // With the board off nothing can be answered, rerun or sent; with no card only help and quit are left.
  assert.doesNotMatch(keys({ ...stopped, working: true }, { live: false }), /answer|rerun|message/);
  assert.equal(keys(null), 'h help · q quit');
  assert.match(keys({}, { releases: true }), /w watch/);
  assert.equal(keys({ waiting }, { opened: true }), 'Esc back · a answer · ↑↓ next card · h help · q quit');
  // Too narrow for all of them, help and quit stay.
  const tight = keys({ ...stopped, working: true }, { width: 60, releases: true });
  assert.ok(width(tight) <= 60, tight);
  assert.match(tight, /^a answer .* h help · q quit$/);
});

test('the help screen has every key, the marks and the letters of this board', () => {
  for (const w of [60, 80, 120]) {
    const lines = renderHelp(gatedBoard, { width: w });
    for (const l of lines) assert.ok(width(l) <= w, `${width(l)} > ${w}: ${l}`);
    const text = lines.join('\n');
    for (const k of ['Enter', 'c', 'a', 'm', 'r', 'p', 'o', 'w', 'b', 'q'])
      assert.match(text, new RegExp(`^ ${k} `, 'm'));
    for (const m of '✓●✕!‖○□◇') assert.ok(text.includes(` ${m} `), m);
    assert.match(text, /P Plan · B Build · GA Gate A · R Review/);
  }
  assert.doesNotMatch(renderHelp(busyBoard, { width: 80 }).join('\n'), /GA Gate A/);
});

test('the live board leaves the legend to the help screen; printed once it keeps it', () => {
  const at = { width: 120, source: live, now: 0 };
  assert.match(renderBoard(gatedBoard, at).join('\n'), /✓ done/);
  assert.doesNotMatch(renderBoard(gatedBoard, { ...at, legend: false }).join('\n'), /✓ done/);
});

test('a watch that is on with no release to read says so; one that is off says nothing', () => {
  const at = (watch, w = 120) => renderBoard({ ...busyBoard, releases: [], watch }, { width: w, source: live, now: 0 });
  const on = { on: true, sources: ['PostHog', 'AWS'] };
  assert.match(at(on).join('\n'), /\nW Watch on · PostHog, AWS · starts after the next deploy from the board\n/);
  for (const l of at(on, 80)) assert.ok(width(l) <= 80, l);
  assert.doesNotMatch(at({ on: false, sources: [] }).join('\n'), /Watch on/);
  assert.doesNotMatch(at(undefined).join('\n'), /Watch on/);
});
