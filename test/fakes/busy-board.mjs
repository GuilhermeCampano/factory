// A busy day on the board, as /api/board gives it: a card in every station, agents at work, four things for the owner.
// test/tui.test.mjs renders it; `node test/fakes/busy-board.mjs [width]` prints it, for the docs' captures.
const card = (c) => ({
  code: '',
  url: `https://github.com/me/app/issues/${c.number}`,
  agent: null,
  working: false,
  queued: false,
  waiting: null,
  paused: false,
  error: null,
  pr: null,
  ci: null,
  ready: false,
  conflicting: false,
  progress: null,
  doneAt: 0,
  waitsFor: [],
  ...c,
});
const ask = (title, kind, questions = []) => ({ title, kind, questions });

export const busyBoard = {
  repo: 'me/app',
  auto: true,
  spentToday: 18.4,
  budget: 30,
  inFlight: 7,
  maxInFlight: 8,
  loadError: null,
  deployStops: [{ targetName: 'Web', env: 'production', status: 'failed' }],
  crew: [
    { name: 'planner', cards: [12] },
    { name: 'builder', cards: [3, 14] },
    { name: 'reviewer', cards: [7] },
    { name: 'verifier', cards: [] },
  ],
  cards: [
    card({ number: 2, code: 'BOOK-01', title: 'Catalogue page', column: 'Inbox' }),
    card({ number: 15, code: 'BOOK-05', title: 'Gift wrapping at checkout', column: 'Inbox', waitsFor: [3] }),
    card({ number: 16, code: 'PAY-06', title: 'Receipts by email', column: 'Inbox' }),
    card({ number: 17, code: 'PAY-07', title: 'Currency per shop', column: 'Inbox' }),
    card({ number: 18, code: 'PAY-08', title: 'Tax lines on invoices', column: 'Inbox' }),
    card({
      number: 9,
      code: 'PAY-04',
      title: 'Split payouts between two shop owners',
      column: 'Plan',
      waiting: ask('approve the plan', 'approve'),
    }),
    card({
      number: 12,
      code: 'BOOK-03',
      title: 'Order history',
      column: 'Plan',
      agent: 'planner',
      working: true,
      waiting: null,
      line: { agent: 'planner', text: 'Reading docs/epics/book.md' },
    }),
    card({
      number: 3,
      code: 'BOOK-02',
      title: 'Checkout flow with saved addresses',
      column: 'Build',
      agent: 'builder',
      working: true,
      pr: 14,
      progress: { done: 2, total: 5 },
    }),
    card({
      number: 14,
      code: 'PAY-05',
      title: 'Payout schedule settings page',
      column: 'Build',
      agent: 'builder',
      working: true,
      progress: { done: 0, total: 3 },
    }),
    card({
      number: 13,
      code: 'BOOK-04',
      title: 'Wishlist',
      column: 'Build',
      error: 'npm test exits 1',
      pr: 19,
    }),
    card({
      number: 7,
      code: 'PAY-02',
      title: 'Refunds',
      column: 'Review',
      agent: 'reviewer',
      working: true,
      pr: 12,
      ci: 'passing',
    }),
    card({
      number: 10,
      code: 'PAY-09',
      title: 'Payouts journey',
      column: 'Verify',
      agent: 'verifier',
      queued: true,
      pr: 20,
    }),
    card({
      number: 11,
      code: 'BOOK-06',
      title: 'Search by author',
      column: 'Verify',
      pr: 21,
      waiting: ask('answer 2 questions', 'questions', [
        { text: 'Match partial names?', options: ['Yes', 'No'], recommended: 0 },
        { text: 'Sort by?', options: ['Relevance', 'Title'] },
      ]),
    }),
    card({ number: 8, code: 'PAY-03', title: 'Payout schedule', column: 'Merge', pr: 13, ci: 'passing', ready: true }),
    card({ number: 19, code: 'PAY-10', title: 'Payout emails', column: 'Merge', pr: 22, ci: 'failing' }),
    card({ number: 6, code: 'PAY-01', title: 'Card charge', column: 'Done', pr: 11, doneAt: 3 }),
    card({ number: 20, code: 'BOOK-00', title: 'Shop skeleton', column: 'Done', pr: 9, doneAt: 2 }),
    card({ number: 21, code: 'PAY-00', title: 'Stripe keys', column: 'Done', pr: 8, doneAt: 1 }),
    card({ number: 22, code: 'OPS-01', title: 'Deploy pipeline', column: 'Done', pr: 7, doneAt: 0 }),
  ],
};

// The same day with the gates on (ADR 0009): Gate A between Build and Review, Gate B before Merge.
export const gatedBoard = {
  ...busyBoard,
  columns: ['Inbox', 'Plan', 'Build', 'Gate A', 'Review', 'Verify', 'Gate B', 'Merge', 'Done'],
  cards: [
    ...busyBoard.cards.filter((c) => c.code !== 'PAY-10'),
    card({ number: 23, code: 'PAY-11', title: 'Payout receipts', column: 'Gate A', pr: 24, gate: { state: 'fail' } }),
    card({
      number: 19,
      code: 'PAY-10',
      title: 'Payout emails',
      column: 'Gate B',
      pr: 22,
      ci: 'failing',
      checks: [{ name: 'e2e', status: 'failure' }],
    }),
    card({ number: 24, code: 'PAY-12', title: 'Payout limits', column: 'Plan', heldBy: [3] }),
  ],
};

// The same day with the watcher at work: API r9 flagged (yours to roll back or keep), Web r14 being read now.
const release = (r) => ({
  deployId: r.targetName,
  env: 'production',
  sha: 'abcdef1234',
  rollback: false,
  at: 0,
  ships: [],
  partial: false,
  reason: '',
  summary: '',
  checks: [],
  next: null,
  ...r,
});
export const watchedBoard = {
  ...busyBoard,
  // API r9's 24 h window stopped the line: the board lists it with the deploy stops.
  deployStops: [...busyBoard.deployStops, { targetName: 'API', env: 'production', watch: true }],
  releases: [
    release({
      targetName: 'API',
      release: 9,
      at: Date.now() - 26 * 3600_000,
      state: 'problem',
      windows: [
        { hours: 1, status: 'done', result: 'ok', to: 0 },
        { hours: 24, status: 'done', result: 'problem', to: 0 },
        { hours: 72, status: 'waiting', to: 0 },
      ],
      summary: 'Errors rose on POST /v1/charges.',
      checks: [
        { source: 'AWS', name: 'Lambda errors', before: 3, after: 41, status: 'problem' },
        { source: 'AWS', name: 'p95', before: 410, after: 430, unit: ' ms', status: 'ok' },
      ],
      next: { hours: 72, to: 0 },
    }),
    release({
      targetName: 'Web',
      release: 14,
      at: Date.now() - 50 * 60_000,
      state: 'reading',
      windows: [
        { hours: 1, status: 'running', to: 0 },
        { hours: 24, status: 'waiting', to: 0 },
        { hours: 72, status: 'waiting', to: 0 },
      ],
      next: { hours: 1, to: 0 },
    }),
  ],
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const { renderBoard } = await import('../../dist/tui.js');
  const width = Number(process.argv[2]) || 120;
  const color = !process.env.NO_COLOR && process.stdout.isTTY;
  console.log(renderBoard(busyBoard, { width, color, source: { live: true, at: 0 }, now: Date.now() }).join('\n'));
}
