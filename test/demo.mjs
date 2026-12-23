// `npm run demo`: the board with sample data, against a fake `gh`, so it can be seen and screenshotted
// without a GitHub repo or Claude. Two epics (BOOK, PAY), a card in every station, a stop waiting on you.
// Usage: npm run demo [-- port]   (default 4410). Nothing runs an agent unless you press Run.
import http from 'node:http';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeEpicExamples } from './fakes/examples.mjs';
import { staticPage } from '../dist/publish.js';

// The demo's "now": the real time, but never before 06:00 local. The data is placed relative to it ("5 h ago",
// "yesterday"), and the board groups by local day: between midnight and 06:00 the morning's events would fall on
// yesterday and the screenshots (e2e/visual.spec.mjs) would change with the hour. Times are masked there.
const NOW = (() => {
  const six = new Date();
  six.setHours(6, 0, 0, 0);
  return Math.max(Date.now(), six.getTime());
})();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-demo-'));
fs.rmSync(root, { recursive: true, force: true });
const proj = path.join(root, 'proj'),
  bin = path.join(root, 'bin'),
  wt = path.join(root, 'wt');
for (const d of [path.join(proj, '.factory/log'), bin, path.join(proj, 'docs/epics')])
  fs.mkdirSync(d, { recursive: true });
// OPS-09: Web production's version URL, answered here (it says it runs #11, which Factory didn't deploy); API's points
// at a port nothing listens on (not a port fetch refuses outright, like 1), so its environments show an unreachable version URL.
let webLive = '';
const vsrv = http.createServer((q, r) => r.end(JSON.stringify({ sha: webLive })));
await new Promise((ok) => vsrv.listen(0, '127.0.0.1', ok));
vsrv.unref();
// This machine's settings, gitignored: the budget and cards in flight (src/localconfig.ts).
fs.writeFileSync(path.join(proj, 'factory.local.json'), JSON.stringify({ dailyBudgetUsd: 30, maxInFlight: 2 }));
fs.writeFileSync(
  path.join(proj, 'factory.json'),
  JSON.stringify({
    repo: 'me/app',
    base: 'main',
    setup: 'npm ci',
    verify: ['npm test', { run: 'npm run e2e', paths: ['public/**', 'e2e/**'] }],
    devServer: 'npm run dev',
    // Gate A and Gate B (ADR 0009): the factory runs the fast checks itself between Build and Review.
    gate: {
      checks: [
        { run: 'npm run typecheck', name: 'Types' },
        { run: 'npm run lint', name: 'Lint' },
        { run: 'npm test -- --coverage', name: 'Unit tests' },
        { run: 'npm run e2e:changed', name: 'e2e', paths: ['public/**', 'e2e/**'] },
      ],
    },
    conflicts: [{ paths: ['CHANGELOG.md'], take: 'both' }],
    holdSharedFiles: true,
    // Saolora's set-up: the owner publishes each evidence page to an artifact (ADR 0005).
    evidence: { publish: ['artifact', 'pr', 'board'], artifact: 'https://claude.ai/artifact/demo-feature-evidence' },
    // Two targets: an API with staging then production, and a web app that ships after it, production only.
    deploy: {
      targets: [
        {
          name: 'API',
          command: 'npm ci\nnpm run deploy -- --env {env}',
          envs: ['staging', 'production'],
          health: { url: 'https://{env}.api.example.com/health', wait: 120 },
          version: { url: 'http://127.0.0.1:59999/{env}/version' },
        },
        {
          name: 'Web',
          kind: 'workflow',
          workflow: 'web-deploy.yml',
          inputs: { release: '' },
          envs: ['production'],
          after: 'api',
          rollback: { inputs: { release: '{sha}' } },
          version: { url: `http://127.0.0.1:${vsrv.address().port}/version` },
        },
      ],
    },
    // OPS-04: each production release is read again 1, 24 and 72 hours after it ships.
    watch: {
      sources: [
        { name: 'PostHog', run: 'node scripts/watch-posthog.mjs' },
        { name: 'AWS', run: 'node scripts/watch-aws.mjs' },
      ],
    },
  }),
);
fs.writeFileSync(path.join(proj, '.gitignore'), '.factory/\n');
const url = (n) => `https://github.com/me/app/issues/${n}`;
const iss = (n, title, labels = [], body = 'Value for the reader.') => ({
  number: n,
  title,
  url: url(n),
  labels: labels.map((name) => ({ name })),
  body,
});
const issues = [
  iss(1, 'BOOK: Online bookstore', ['epic'], 'Brief: docs/epics/book.md'),
  iss(2, 'BOOK-01: Catalogue page', ['P1', 'size:M', 'type:feature']),
  iss(3, 'BOOK-02: Checkout flow', ['P1']),
  iss(4, 'BOOK-03: Order history', [], 'Depends on: #3'),
  iss(5, 'PAY: Payments', ['epic'], 'Brief: docs/epics/pay.md'),
  iss(6, 'PAY-01: Card charge', ['P0', 'size:L', 'type:feature']),
  iss(7, 'PAY-02: Refunds for declined renewals, partial credits and card-network chargebacks'),
  iss(8, 'PAY-03: Payout schedule'),
  iss(9, 'PAY-04: Split payouts'),
  iss(16, 'PAY-05: Payout receipts'),
  iss(17, 'BOOK-05: Gift cards'),
  // #11 (BOOK-04) is closed: its slices are, so the factory closed it (src/sync.ts); the board keeps its Split card.
  iss(
    10,
    'Payouts',
    ['feature'],
    'Part of epic #5.\n\nJourney: Two shop owners set a weekly schedule and each gets their share on Monday.\nStories: #8, #9',
  ),
];
const subs = { 1: [2, 3, 4], 5: [6, 7, 8, 9] };
const card = (n, title, code, stage, extra = {}) => {
  const change = `issue-${n}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const w = path.join(wt, change);
  fs.mkdirSync(path.join(w, 'docs/specs'), { recursive: true });
  fs.writeFileSync(
    path.join(w, 'docs/specs', `${change}.md`),
    `---\nformat: factory/spec@1\ncode: ${code}\nissue: '#${n}'\ntitle: ${title}\nimpact: ${extra.impact || 'medium'}\nimpact_reason: ${extra.impact === 'high' ? 'Money moves between accounts.' : 'Sellers see it on the dashboard.'}\nstatus: planned\nbaseline: '4f2c9e1'\nreview_round: 0\nupdated: 2026-12-09\n---\n` +
      `# ${title} (#${n})\n\n## Why\n\nA reader finds what they want in fewer steps.\n\n## What changes\n\nOne list replaces the two, sorted by what is due first.\n\n## Boundaries\n- Always: amounts are integer cents.\n- Never: no change to how payouts are sent.\n\n## Acceptance criteria\n- AC1 Given two partners, when a payout runs, then each gets their share\n\n## Tasks\n- [x] 1 \`a.ts\` – the route\n- [x] 2 \`b.ts\` – the list\n- [ ] 3 \`c.ts\` – receipts\n\n## QA matrix\n- [x] H1 the list shows (check: component)\n- [ ] B1 an empty cart can't pay (check: e2e)\n`,
  );
  return {
    number: n,
    title,
    code,
    url: url(n),
    change,
    worktree: w,
    branch: `feature/${change}`,
    stage,
    sessions: {},
    timeline: [],
    fixRounds: 0,
    cost: 0,
    ...extra,
  };
};
const cards = {
  3: card(3, 'Checkout flow', 'BOOK-02', 'build', {
    cost: 1.84,
    // The agents' Claude Code sessions, which the card offers to take over.
    sessions: {
      planner: '3f2a9c1e-5b7d-4e8a-9c2f-1d6b0a7e4c93',
      builder: '8c41e7d2-0f3a-4b9e-a6d1-5e2c7f8b9a04',
    },
    pr: 14,
    ci: 'pending',
    checks: [{ name: 'check', status: 'pending', url: '' }],
  }),
  9: card(9, 'Split payouts', 'PAY-04', 'plan', {
    cost: 0.62,
    impact: 'high',
    waiting: {
      title: 'approve the plan',
      kind: 'approve',
      from: 'planner',
      at: new Date(NOW).toISOString(),
      questions: [
        {
          text: 'Split a payout between partners by share.\n\nHigh impact: money moves between accounts.',
          options: ['approve', 'replan with my notes'],
          recommended: 0,
        },
      ],
    },
  }),
  // A design question the Planner sent back to the BOOK epic's UX step.
  4: card(4, 'Order history', 'BOOK-03', 'plan', {
    cost: 0.21,
    waiting: {
      title: 'back to planning: UX',
      kind: 'design',
      from: 'planner',
      at: new Date(NOW).toISOString(),
      epic: { number: 1, slug: 'book', step: 'ux' },
      questions: [
        {
          type: 'design',
          step: 'ux',
          text: 'Does a reader see past orders as a list on their account page, or as a page of their own?',
          options: ['a list on the account page', 'a page of its own'],
          recommended: 0,
        },
      ],
    },
  }),
  7: card(7, 'Refunds for declined renewals, partial credits and card-network chargebacks', 'PAY-02', 'review', {
    cost: 3.1,
    pr: 12,
    fixRounds: 1,
    ci: 'passing',
  }),
  8: card(8, 'Payout schedule', 'PAY-03', 'merge', {
    cost: 4.4,
    pr: 13,
    ci: 'passing',
    impact: 'medium',
    // The last review's lenses: Pipelines fans Review out into them.
    lenses: [
      { name: 'blind', findings: 0, blockers: 0 },
      { name: 'edge cases', findings: 2, blockers: 1 },
      { name: 'acceptance', findings: 1, blockers: 0 },
      { name: 'structure', findings: 0, blockers: 0 },
    ],
    // One session per station, with what each cost (the card's stations show minutes and dollars).
    timeline: [
      ['plan', 'planner', 9, 0.62, 410_000],
      ['build', 'builder', 34, 2.18, 1_900_000],
      ['review', 'reviewer', 12, 0.94, 820_000],
      ['verify', 'verifier', 15, 0.66, 600_000],
    ].map(([stage, agent, min, cost, tokens], k) => ({
      stage,
      agent,
      start: NOW - (5 - k) * 3600e3,
      end: NOW - (5 - k) * 3600e3 + min * 60e3,
      cost,
      tokens,
    })),
  }),
  // Gate A failed on it: the Builder got only the failing lines of the test run (ADR 0009).
  16: card(16, 'Payout receipts', 'PAY-05', 'gate', {
    cost: 1.2,
    pr: 16,
    gate: {
      sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      state: 'fail',
      at: NOW - 600e3,
      end: NOW - 420e3,
      planned: ['npm run typecheck', 'npm run lint', 'npm test -- --coverage'],
      names: ['Types', 'Lint', 'Unit tests'],
      checks: [
        { run: 'npm run typecheck', name: 'Types', result: 'pass', code: 0, ms: 21_000, runs: 1 },
        { run: 'npm run lint', name: 'Lint', result: 'flaky', code: 0, ms: 30_000, runs: 2 },
        {
          run: 'npm test -- --coverage',
          name: 'Unit tests',
          result: 'fail',
          code: 1,
          ms: 128_000,
          runs: 3,
          lines: 2_412,
          excerpt: [
            '… 1,960 lines left out',
            ' FAIL  src/receipts.test.ts > a receipt shows each partner’s share',
            'AssertionError: expected 3333 to be 3334',
            ' ❯ src/receipts.test.ts:41:23',
            '… 431 lines left out',
            'Test Files  1 failed | 58 passed (59)',
            '     Tests  1 failed | 702 passed (703)',
          ],
        },
      ],
      skipped: ['npm run e2e:changed'],
      log: 'log/gate-16-a1b2c3d4e5f6.log',
      logLines: 2_440,
      sent: 7,
    },
    gateRounds: 1,
  }),
  // Handed over: Gate B (the repo's CI) is still running on its latest commit, so it is not yours to merge yet.
  17: card(17, 'Gift cards', 'BOOK-05', 'merge', { cost: 3.6, pr: 17 }),
  // The Planner split it into two smaller stories (#12, #13): done here, the work goes on in the slices.
  11: card(11, 'Wishlist and gifts', 'BOOK-04', 'split', {
    cost: 0.4,
    sliceIssues: [12, 13],
    doneAt: NOW - 2 * 3600e3,
  }),
  6: card(6, 'Card charge', 'PAY-01', 'done', {
    cost: 5.2,
    pr: 11,
    doneAt: NOW - 3600e3,
    timeline: [
      ['plan', 'planner', 11, 0.7, 450_000],
      ['build', 'builder', 41, 2.42, 2_100_000],
      ['review', 'reviewer', 14, 1.12, 900_000],
      ['verify', 'verifier', 18, 0.96, 700_000],
    ].map(([stage, agent, min, cost, tokens], k) => ({
      stage,
      agent,
      start: NOW - (30 - k) * 3600e3,
      end: NOW - (30 - k) * 3600e3 + min * 60e3,
      cost,
      tokens,
    })),
  }),
};
// A real repo with a bare origin, so the Deploy page reads what each environment has waiting from git. Fixed names
// and dates give the same commit ids on every run, so the screenshots match.
const origin = path.join(root, 'origin.git');
const gitEnv = (date) => ({
  ...process.env,
  GIT_AUTHOR_NAME: 'Demo',
  GIT_AUTHOR_EMAIL: 'demo@example.com',
  GIT_COMMITTER_NAME: 'Demo',
  GIT_COMMITTER_EMAIL: 'demo@example.com',
  GIT_AUTHOR_DATE: date,
  GIT_COMMITTER_DATE: date,
});
const git = (date, ...args) =>
  execFileSync('git', args, { cwd: proj, env: gitEnv(date), stdio: 'pipe' })
    .toString()
    .trim();
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
git('2026-11-20T09:00:00Z', 'init', '-q', '-b', 'main');
git('2026-11-20T09:00:00Z', 'remote', 'add', 'origin', origin);
fs.writeFileSync(path.join(proj, 'README.md'), '# app\n');
git('2026-11-20T09:00:00Z', 'add', 'README.md');
git('2026-11-20T09:00:00Z', 'commit', '-q', '-m', 'init');
const merged = {};
for (const [pr, title, file, date] of [
  [9, 'Catalogue search box', 'web/search.js', '2026-11-24T10:00:00Z'],
  [10, 'Add the payouts table', 'api/migrations/003_payouts.sql', '2026-12-01T10:00:00Z'],
  [11, 'Card charge', 'api/charge.js', '2026-12-02T10:00:00Z'],
  [15, 'Fix a typo on the receipt', 'web/receipt.js', '2026-12-03T10:00:00Z'],
]) {
  git(date, 'checkout', '-q', '-b', `pr-${pr}`);
  fs.mkdirSync(path.dirname(path.join(proj, file)), { recursive: true });
  fs.writeFileSync(path.join(proj, file), `// ${title}\n`);
  git(date, 'add', file);
  git(date, 'commit', '-q', '-m', title);
  git(date, 'checkout', '-q', 'main');
  git(date, 'merge', '-q', '--no-ff', `pr-${pr}`, '-m', `Merge pull request #${pr} from me/pr-${pr}`, '-m', title);
  merged[pr] = git(date, 'rev-parse', 'HEAD');
}
git('2026-12-03T10:00:00Z', 'push', '-q', 'origin', 'main');
// API staging runs #11, API production and Web still #9; the Web deploy of #15 failed its workflow run and Factory
// rolled Web back to #9 by itself (OPS-08), so the failure waits on Your turn.
const hours = (n) => NOW - n * 3600e3;
const deployRec = (id, target, targetName, env, sha, prevSha, start, min, status, extra = {}) => ({
  id,
  target,
  targetName,
  env,
  sha,
  prevSha,
  by: 'you',
  at: start,
  end: start + min * 60e3,
  status,
  reason: '',
  steps: [],
  ships: [],
  migrations: [],
  ...extra,
});
const deploys = [
  deployRec('d5', 'web', 'Web', 'production', merged[9], merged[15], hours(0.9), 2, 'ok', {
    rollbackOf: 'd4',
    release: 5,
    runUrl: 'https://github.com/me/app/actions/runs/89',
    steps: [
      { name: 'Start web-deploy.yml', status: 'ok', ms: 2000 },
      { name: 'Wait for the workflow run', status: 'ok', ms: 110000 },
    ],
  }),
  deployRec('d4', 'web', 'Web', 'production', merged[15], merged[9], hours(1), 3, 'failed', {
    reason: 'The workflow run ended: failure.',
    rollback: 'd5',
    // OPS-05: the owner opened it, so the Deployer explained it.
    explain: {
      status: 'done',
      failed: 'The Publish job could not upload the release to the web bucket.',
      cause:
        'The job log ends with "AccessDenied: s3:PutObject" on releases/; web-deploy.yml assumes the deploy role, and the run started before the role\'s policy change from #15 was applied.',
      next: 'Apply the infrastructure change that grants s3:PutObject on releases/, then deploy Web again.',
      retry: false,
      at: hours(0.95),
    },
    runUrl: 'https://github.com/me/app/actions/runs/88',
    steps: [
      { name: 'Start web-deploy.yml', status: 'ok', ms: 2000 },
      { name: 'Wait for the workflow run', status: 'no', ms: 170000 },
    ],
    jobs: [
      { name: 'Build release', status: 'ok' },
      { name: 'Publish', status: 'no' },
    ],
  }),
  deployRec('d3', 'api', 'API', 'staging', merged[11], merged[9], hours(5), 4, 'ok', {
    release: 4,
    ships: [{ sha: merged[11], subject: 'Card charge', at: 0, pr: 11, n: 6, code: 'PAY-01', title: 'Card charge' }],
  }),
  deployRec('d2', 'web', 'Web', 'production', merged[9], null, hours(50), 3, 'ok', { release: 5 }),
  deployRec('d1', 'api', 'API', 'production', merged[9], null, hours(52), 5, 'ok', { release: 3 }),
];
webLive = merged[11].slice(0, 12);
const DI = Object.fromEntries(deploys.map((d, i) => [d.id, i]));
// PAY-01 reached API staging with that deploy (OPS-03): its Done card says so.
cards[6].shipped = [
  {
    target: 'api',
    targetName: 'API',
    env: 'staging',
    last: false,
    sha: merged[11],
    at: deploys[DI.d3].end,
    deployId: 'd3',
  },
];
// OPS-04: API production's release was clean an hour after it shipped, then Lambda errors rose by the next day.
const d1 = deploys[DI.d1];
const watchRec = (hours, extra) => ({
  id: `d1-w${hours}`,
  deployId: 'd1',
  target: 'api',
  targetName: 'API',
  env: 'production',
  sha: merged[9],
  prevSha: null,
  hours,
  beforeFrom: d1.end - hours * 3600e3,
  from: d1.end,
  to: d1.end + hours * 3600e3,
  sources: [],
  ...extra,
});
const ck = (name, before, after, status, unit, series) => ({
  name,
  before,
  after,
  status,
  ...(unit ? { unit } : {}),
  ...(series ? { series } : {}),
});
// A sparkline's points: 12 steps around a level, the same every run.
const wave = (level, n = 12, amp = 0.12) =>
  Array.from({ length: n }, (_, i) => Math.round(level * (1 + amp * Math.sin(i * 1.7))));
const watches = [
  watchRec(72, { status: 'waiting' }),
  watchRec(24, {
    status: 'done',
    result: 'problem',
    filed: true, // its finding is issue #21 (OPS-12)
    issues: { 'api/production/aws/Lambda errors': 21 },
    at: d1.end + 24 * 3600e3,
    summary:
      'Lambda errors went from 3 to 41 in the day after the release, nearly all on POST /v1/charges, which #9 changed.',
    sources: [
      {
        id: 'posthog',
        name: 'PostHog',
        status: 'ok',
        note: '',
        links: [],
        checks: [
          ck('New errors', 2, 2, 'ok'),
          ck('Pageviews', 1840, 1910, 'ok', '', { before: wave(153), after: wave(159) }),
        ],
      },
      {
        id: 'aws',
        name: 'AWS',
        status: 'problem',
        note: '',
        links: [],
        checks: [
          ck('Alarms', 0, 0, 'ok'),
          ck('Lambda errors', 3, 41, 'problem', '', {
            before: [0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0],
            after: [0, 1, 2, 3, 4, 3, 5, 6, 4, 5, 4, 4],
          }),
          ck('p95', 410, 430, 'ok', ' ms', { before: wave(410, 12, 0.04), after: wave(430, 12, 0.04) }),
        ],
      },
    ],
  }),
  // Web's rollback is watched too: its first window reads in a few minutes.
  ...[1, 24, 72].map((h) => ({
    ...watchRec(h, { status: 'waiting' }),
    id: `d5-w${h}`,
    deployId: 'd5',
    target: 'web',
    targetName: 'Web',
    beforeFrom: deploys[DI.d5].end - h * 3600e3,
    from: deploys[DI.d5].end,
    to: deploys[DI.d5].end + h * 3600e3,
  })),
  watchRec(1, {
    status: 'done',
    result: 'ok',
    at: d1.end + 3600e3,
    sources: [
      { id: 'posthog', name: 'PostHog', status: 'ok', note: '', links: [], checks: [ck('New errors', 0, 0, 'ok')] },
      { id: 'aws', name: 'AWS', status: 'ok', note: '', links: [], checks: [ck('Alarms', 0, 0, 'ok')] },
    ],
  }),
];
const envs = {
  'api/staging': { sha: merged[11], at: deploys[DI.d3].end, deployId: 'd3' },
  'api/production': { sha: merged[9], at: deploys[DI.d1].end, deployId: 'd1' },
  'web/production': { sha: merged[9], at: deploys[DI.d5].end, deployId: 'd5' },
};
fs.writeFileSync(
  path.join(proj, '.factory/state.json'),
  JSON.stringify(
    {
      cards,
      deploys,
      envs,
      watches,
      // OPS-12 screens only: FACTORY_DEMO_LINESTOP=1 shows the line stopped by the 24 h watch's finding.
      ...(process.env.FACTORY_DEMO_LINESTOP
        ? {
            lineStop: {
              at: NOW,
              watchId: 'd1-w24',
              deployId: 'd1',
              target: 'api',
              targetName: 'API',
              env: 'production',
              sha: merged[9],
              text: 'AWS · Lambda errors went from 3 to 41 in the 24 h after the release.',
              issue: 21,
            },
          }
        : {}),
      order: [2, 4],
      spend: { [new Date(NOW).toISOString().slice(0, 10)]: 11.2 },
    },
    null,
    2,
  ),
);
// The Activity page's log, oldest first, as the factory writes it: what the crew and you did today and yesterday.
const ago = (min) => NOW - min * 60e3;
const act = [
  [26 * 60, 'factory', 'Auto took it from the Inbox.', 6, 'work'],
  [25 * 60 + 40, 'planner', 'Wrote the spec, low impact.', 6, 'work'],
  [24 * 60, 'you', 'Merged PR #11.', 6, 'decision'],
  [300, 'factory', 'Auto took it from the Inbox.', 8, 'work'],
  [291, 'planner', 'Wrote the spec, medium impact.', 8, 'work'],
  [257, 'builder', 'Built it and opened PR #13.', 8, 'work'],
  [180, 'you', 'Started it from the Inbox.', 7, 'decision'],
  [150, 'reviewer', 'Found no blockers.', 8, 'work'],
  [120, 'builder', 'Stopped on an error: npm test exited with code 1', 3, 'error'],
  [118, 'you', 'Carried it on.', 3, 'decision'],
  [95, 'verifier', 'Proved every case.', 8, 'work'],
  [94, 'factory', 'Marked PR #13 ready for you to merge.', 8, 'work'],
  [60, 'reviewer', 'Sent it back with 1 blocker to fix.', 7, 'work'],
  [41, 'builder', 'Fixed what was sent back (round 1).', 7, 'work'],
  [30, 'planner', 'Asked you to approve the plan.', 9, 'stop'],
  [12, 'you', 'Changed settings: daily budget.', null, 'decision'],
].map(([min, who, text, card, kind]) => JSON.stringify({ at: ago(min), who, text, card, kind }));
fs.writeFileSync(path.join(proj, '.factory/activity.jsonl'), act.join('\n') + '\n');
const log = (n, lines) =>
  fs.writeFileSync(
    path.join(proj, `.factory/log/${n}.jsonl`),
    lines.map((e, i) => JSON.stringify({ at: NOW - (lines.length - i) * 60e3, ...e })).join('\n') + '\n',
  );
log(3, [
  { kind: 'start', agent: 'builder', text: 'build' },
  { kind: 'text', agent: 'builder', text: 'Two of three tasks done. Writing receipts next.' },
  { kind: 'tool', agent: 'builder', text: 'Bash · npm test', about: 'Run the unit tests', detail: 'npm test' },
]);
log(9, [
  { kind: 'start', agent: 'planner', text: 'plan' },
  { kind: 'text', agent: 'planner', text: 'Rated it high impact: money moves between accounts. Asking you first.' },
]);
log(7, [
  { kind: 'start', agent: 'reviewer', text: 'review' },
  { kind: 'tool', agent: 'reviewer', text: 'Bash · npm run e2e', about: 'Run the refund journey in the browser' },
  {
    kind: 'text',
    agent: 'reviewer',
    text: 'Checked the declined card and the partial refund; reading the ledger write next.',
  },
]);
log(8, [{ kind: 'result', agent: 'verifier', text: 'Proved every case: 3 of 3 pass.' }]);
// Screenshots the agents took, as Playwright writes them to each card's evidence folder (newest last).
const shots = path.join(import.meta.dirname, 'fakes/shots');
for (const [n, files] of [
  [3, ['catalogue-phone.png', 'checkout-declined.png']],
  [7, ['checkout-declined.png']],
  [8, ['catalogue-phone.png', 'checkout-declined.png', 'payouts-split.png']],
]) {
  const dir = path.join(proj, `.factory/evidence/${n}`);
  fs.mkdirSync(dir, { recursive: true });
  files.forEach((f, i) => {
    fs.copyFileSync(path.join(shots, f), path.join(dir, f));
    const t = new Date(NOW - (files.length - i) * 120e3);
    fs.utimesSync(path.join(dir, f), t, t);
  });
}
fs.mkdirSync(path.join(proj, '.factory/evidence/8'), { recursive: true });
fs.writeFileSync(
  path.join(proj, '.factory/evidence/8/evidence.json'),
  JSON.stringify({
    format: 'factory/evidence@1',
    number: 8,
    title: 'Payout schedule',
    code: 'PAY-03',
    pr: 13,
    spec: 'docs/specs/issue-8-payout-schedule.md',
    at: new Date(NOW).toISOString(),
    round: 1,
    status: 'pass',
    summary: 'Every case passed.',
    score: '4 / 4 passed',
    cases: [
      {
        id: 'H1',
        kind: 'happy',
        text: 'the next payout date shows',
        check: 'screenshot',
        result: 'pass',
        proof: 'Seen on the dashboard.',
      },
      {
        id: 'E1',
        kind: 'edge',
        text: 'no payouts yet',
        check: 'screenshot',
        result: 'pass',
        proof: 'Empty state copy shows.',
      },
      {
        id: 'A1',
        kind: 'happy',
        text: 'the API answers the next payout',
        check: 'api',
        result: 'pass',
        proof: 'The `next` route answers the scheduled payout with its amount.',
        wire: 'GET /v1/payouts/next  Authorization: Bearer <owner token>\n→ 200 OK {"date":"2026-12-18","amount":{"value":1250,"currency":"EUR"},"status":"scheduled","items":[{"order":41,"value":800},{"order":44,"value":450}]}',
      },
      {
        id: 'B1',
        kind: 'bad',
        text: 'a payout day outside 1 to 28 is refused',
        check: 'api',
        result: 'pass',
        proof: 'Refused with a problem answer; the schedule is unchanged.',
        wire: 'PUT /v1/payouts/schedule {"day":31}\n→ 422 Unprocessable Entity {"type":"urn:shop:problem:invalid-day","title":"Pick a day from 1 to 28","status":422}',
        data: 'payout_schedule owner 7: {"day":15} → unchanged',
      },
    ],
    found: [],
    ran: ['npm test'],
    excerpts: [
      {
        file: 'src/payouts/schedule.ts:18',
        why: 'Decides B1: a day outside 1 to 28 never reaches the store.',
        snippet: [
          'export function checkDay(day: number): Problem | null {',
          '  // February has 28 days, so every month has the day.',
          '  if (!Number.isInteger(day) || day < 1 || day > 28)',
          "    return problem('invalid-day', 'Pick a day from 1 to 28', 422);",
          '  return null;',
          '}',
        ].join('\n'),
      },
      {
        file: 'api/payouts.py:42',
        why: 'Decides A1: the next payout is the sum of the paid orders since the last one.',
        snippet: [
          'def next_payout(owner: Owner, today: date) -> Payout:',
          '    """The next payout, from the orders paid since the last one."""',
          '    items = [o for o in owner.orders if o.paid_at > owner.last_payout]',
          '    return Payout(date=owner.schedule.next(today), amount=sum(o.value for o in items))',
        ].join('\n'),
      },
    ],
  }),
);
// The static page the verify stage writes beside it (src/publish.ts), so card 8 shows the publish command.
fs.writeFileSync(
  path.join(proj, '.factory/evidence/8/index.html'),
  staticPage(
    fs.readFileSync(new URL('../public/evidence.html', import.meta.url), 'utf8'),
    JSON.parse(fs.readFileSync(path.join(proj, '.factory/evidence/8/evidence.json'), 'utf8')),
    {},
  ),
);
// PAY is a v1 epic whose doc links its forge brief, PRD, EXPERIENCE and architecture (the docs/format examples);
// BOOK has a brief from before v1, with every section in one file.
writeEpicExamples(proj);
fs.writeFileSync(
  path.join(proj, 'docs/epics/book.md'),
  `# Online bookstore\n\nIdea: Readers find and buy a book in two minutes.\n\n## Brief\n\nThe shop sells by phone today. Readers want to browse and pay online.\n\n## Screens\n\n- [Catalogue](https://example.com/mock) - loading, empty, results\n\n## Architecture\n\n\`\`\`mermaid\nflowchart LR\n  Web --> API[Catalogue API]\n  API --> DB[(Books)]\n\`\`\`\n\n## Stories\n\nBOOK-01 to BOOK-03.\n\n## Decisions\n\n- Card payments only at first.\n`,
);
// The loop's one GraphQL query (src/snapshot.ts): the issues page, no replies on stops, and every PR open and green.
const nodes = issues.map((i) => ({
  ...i,
  author: { login: 'me' },
  labels: { nodes: i.labels },
  timelineItems: { nodes: [] },
  subIssues: {
    nodes: (subs[i.number] || []).map((n) => ({
      number: n,
      title: issues.find((x) => x.number === n).title,
      state: 'OPEN',
    })),
  },
}));
const pr = {
  state: 'OPEN',
  additions: 120,
  deletions: 14,
  changedFiles: 6,
  commits: {
    nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ name: 'check', conclusion: 'SUCCESS' }] } } } }],
  },
};
// PR #17's CI is still running (Gate B on the board).
const prs = {
  17: {
    ...pr,
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                nodes: [
                  { name: 'check', conclusion: 'SUCCESS' },
                  { name: 'e2e', status: 'IN_PROGRESS', conclusion: null },
                ],
              },
            },
          },
        },
      ],
    },
  },
};
// Gate A's whole log for #16: the board's "Full log" link opens it.
fs.writeFileSync(
  path.join(proj, '.factory/log/gate-16-a1b2c3d4e5f6.log'),
  Array.from({ length: 2440 }, (_, i) => `  ✓ case ${i}`).join('\n'),
);
fs.writeFileSync(
  path.join(bin, 'gh'),
  `#!/usr/bin/env node
const a = process.argv.slice(2), out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
if (a[0] === 'repo') out('me/app');
else if (a[0] === 'issue' && a[1] === 'view') out({ comments: [] });
else if (a[0] === 'api' && a[1] === 'graphql') {
  const q = a.find((x) => x.startsWith('query=')) || '';
  const repository = { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: ${JSON.stringify(nodes)} } };
  for (const [, n] of q.matchAll(/\\bc(\\d+): issue\\(/g)) repository['c' + n] = { comments: { nodes: [] } };
  const prs = ${JSON.stringify(prs)};
  for (const [, n] of q.matchAll(/\\bp(\\d+): pullRequest\\(/g)) repository['p' + n] = prs[n] || ${JSON.stringify(pr)};
  out({ data: { rateLimit: { remaining: 5000, resetAt: '2099-01-01T00:00:00Z' }, repository } });
} else out('');`,
  { mode: 0o755 },
);

const port = process.argv[2] || '4410';
const server = spawn(process.execPath, [path.join(import.meta.dirname, '../dist/server.js'), proj], {
  env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FACTORY_PORT: port },
  stdio: 'inherit',
});
server.on('exit', (code) => {
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(code ?? 0);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.kill(sig));
