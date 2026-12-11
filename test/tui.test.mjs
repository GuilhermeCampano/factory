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
  columnWidths,
  fit,
  needs,
  order,
  portOf,
  readBoard,
  renderBoard,
  renderCard,
  statusLine,
  wrap,
} from '../dist/tui.js';
import { busyBoard } from './fakes/busy-board.mjs';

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
  test(`at ${w} columns no line is wider than the terminal, and every station shows`, () => {
    const lines = renderBoard(busyBoard, { width: w, source: live, now: 0 });
    for (const l of lines) assert.ok(width(l) <= w, `${width(l)} > ${w}: ${l}`);
    const head = lines.find((l) => l.includes('Plan') && l.includes('Done'));
    for (const col of ['Plan 2', 'Build 3', 'Review 1', 'Verify 2', 'Merge 2', 'Done 4'])
      assert.ok(head?.includes(col), col);
    assert.ok(!lines.some((l) => l.includes('\x1b[')), 'no colour unless asked');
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
  assert.match(text, /5 things need you/);
  assert.match(text, /! PAY-04 Split payouts between two shop owners → approve the plan/);
  // The red check on PAY-10 is the crew's to fix: on the card, not under Needs you.
  assert.match(text, /PR#22 CI red/);
  assert.doesNotMatch(text, /PAY-10 Payout emails →/);
});

test('who works on what: ● for an agent at work, ○ for one queued, and the crew line', () => {
  const text = renderBoard(busyBoard, { width: 120, source: live, now: 0 }).join('\n');
  assert.match(text, /BOOK-02 +●B/);
  assert.match(text, /PAY-09 +○V/);
  assert.match(text, /Crew: planner ● BOOK-03 · builder ● BOOK-02, PAY-05 · reviewer ● PAY-02 · verifier idle/);
});

test('Done shows its newest three; the Inbox its next three in board order, and what each waits for', () => {
  const text = renderBoard(busyBoard, { width: 120, source: live, now: 0 }).join('\n');
  assert.match(text, /PAY-01/);
  assert.doesNotMatch(text, /OPS-01/);
  assert.match(text, /\+1 more/);
  assert.match(
    text,
    /Inbox 5, next up\n {2}BOOK-01 Catalogue page\n {2}BOOK-05 Gift wrapping at checkout \(waits for #3\)\n {2}PAY-06/,
  );
  assert.match(text, /and 2 more/);
});

test('an empty station is only as wide as its name, so the others get the room', () => {
  const quiet = { ...busyBoard, cards: busyBoard.cards.filter((c) => ['Plan', 'Done', 'Inbox'].includes(c.column)) };
  const ws = columnWidths(quiet, 115);
  assert.deepEqual(ws.slice(1, 5), [7, 8, 8, 7]);
  assert.equal(
    ws.reduce((a, b) => a + b, 0),
    115,
  );
  assert.equal(columnWidths({ ...busyBoard, cards: [] }, 114).join(), '19,19,19,19,19,19');
});

test('the selected card is drawn in inverse, and the keys move through the stations then the Inbox', () => {
  const lines = renderBoard(busyBoard, { width: 120, color: true, selected: 3, source: live, now: 0 });
  assert.ok(lines.some((l) => l.includes('\x1b[7;36m BOOK-02')));
  assert.deepEqual(
    order(busyBoard)
      .map((c) => c.code)
      .slice(0, 4),
    ['PAY-04', 'BOOK-03', 'BOOK-02', 'PAY-05'],
  );
  assert.equal(order(busyBoard).at(-1)?.code, 'PAY-08');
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
  assert.ok(s?.board.cards.every((c) => !c.working));
  const r = await readBoard(dir, 1); // nothing listens on port 1
  assert.equal(r?.source.live, false);
  const text = renderBoard(r.board, { width: 80, source: r.source }).join('\n');
  assert.match(text, /board off · saved \d\d:\d\d/);
  assert.match(text, /not running: this is the last state it saved/);
  assert.match(text, /! PAY-04 Split payouts → approve the plan/);
  assert.match(text, /! PAY-03 Payout schedule → merge PR #13/);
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
    assert.match(out, /me\/app · Auto on/);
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

test('a station cell keeps the title to one line, cut with an ellipsis', () => {
  const long = 'Lookup evaluation passes: combined answers, kinship pronouns, unreadable replies';
  const card = busyBoard.cards.find((c) => c.column === 'Review');
  const b = { ...busyBoard, cards: busyBoard.cards.map((c) => (c === card ? { ...c, title: long } : c)) };
  const rows = renderBoard(b, { width: 120, source: live, now: 0 }).filter((l) => l.includes(' Look'));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /Look[^│]*…/);
  assert.ok(rows.every((l) => !l.includes('kinship')));
});
