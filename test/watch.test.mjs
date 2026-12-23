// The release watcher (OPS-04): each good deploy to a watched environment is read again at each window, every source
// against the same window before the release; each shipped card gets one comment per window, and the release's
// report shows on the deploy's log side. Watch only reads: it never rolls back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cardComment,
  checkWatch,
  judge,
  parseSourceOut,
  plan,
  releaseRows,
  resultOf,
  seriesOf,
  watched,
} from '../dist/watch.js';
import { releaseNumber } from '../dist/deploy.js';
import { factory } from './fakes/factory.mjs';

test('a release number per target: a commit that shipped keeps its number, a new one takes the next', () => {
  const ds = [
    { id: 'a', target: 'api', sha: 's1', release: 1 },
    { id: 'b', target: 'api', sha: 's2', release: 2 },
    { id: 'c', target: 'web', sha: 's9', release: 7 },
  ];
  assert.equal(releaseNumber(ds, { id: 'd', target: 'api', sha: 's3' }), 3);
  assert.equal(releaseNumber(ds, { id: 'd', target: 'api', sha: 's1' }), 1); // a rollback, or staging to production
  assert.equal(releaseNumber(ds, { id: 'd', target: 'new', sha: 's1' }), 1);
});

test('the watch strip: releases still watched and those read in the past day, a problem first', () => {
  const H = 3600e3,
    now = 100 * H;
  const w = (deployId, hours, from, status, extra = {}) => ({
    id: `${deployId}-${hours}`,
    deployId,
    target: deployId.startsWith('api') ? 'api' : 'web',
    targetName: deployId.startsWith('api') ? 'API' : 'Web',
    env: 'production',
    sha: `${deployId}sha`,
    prevSha: null,
    hours,
    beforeFrom: from - hours * H,
    from,
    to: from + hours * H,
    status,
    sources: [],
    ...extra,
  });
  const bad = {
    result: 'problem',
    at: 90 * H,
    summary: 'Errors rose on POST /v1/charges.',
    sources: [
      {
        id: 'aws',
        name: 'AWS',
        status: 'problem',
        note: '',
        links: [{ title: 'CloudWatch', url: 'https://x' }],
        checks: [{ name: 'Lambda errors', before: 3, after: 41, status: 'problem' }],
      },
    ],
  };
  const watches = [
    w('web2', 1, 99.5 * H, 'waiting'),
    w('web1', 1, 80 * H, 'done', { result: 'ok', at: 81 * H }),
    w('web1', 24, 80 * H, 'skipped', { reason: 'A newer release replaced it.' }),
    w('api1', 1, 66 * H, 'done', { result: 'ok', at: 67 * H }),
    w('api1', 24, 66 * H, 'done', bad),
    w('api1', 72, 66 * H, 'waiting'),
    w('old', 1, 10 * H, 'done', { result: 'ok', at: 11 * H }),
  ];
  const deploys = [
    { id: 'web2', release: 14, ships: [{ code: 'BOOK-05', title: 'Gift cards', n: 7 }] },
    { id: 'api1', release: 9, ships: [] },
    { id: 'web1', release: 13, rollbackOf: 'x', ships: [] },
  ];
  const rows = releaseRows(watches, deploys, now);
  assert.deepEqual(
    rows.map((r) => [r.deployId, r.state, r.release]),
    [
      ['api1', 'problem', 9],
      ['web2', 'watching', 14],
      ['web1', 'replaced', 13],
    ],
  );
  assert.equal(rows[0].summary, 'Errors rose on POST /v1/charges.');
  assert.deepEqual(rows[0].checks, [{ source: 'AWS', name: 'Lambda errors', before: 3, after: 41, status: 'problem' }]);
  assert.deepEqual(rows[0].next, { hours: 72, to: 138 * H });
  assert.deepEqual(rows[1].ships, [{ code: 'BOOK-05', title: 'Gift cards', n: 7 }]);
  assert.equal(rows[2].reason, 'A newer release replaced it.');
  assert.equal(rows[2].rollback, true);
});

test('watch is off without config; windows default to 1, 24 and 72 hours; a bad field names its fix', () => {
  assert.equal(checkWatch(undefined).on, false);
  const ok = checkWatch({ sources: [{ name: 'Errors', run: 'errors.sh' }] });
  assert.deepEqual(ok.errors, {});
  assert.deepEqual(ok.windows, [1, 24, 72]);
  assert.equal(ok.envs, null);
  assert.deepEqual(ok.sources, [
    { id: 'errors', name: 'Errors', kind: 'command', run: 'errors.sh', timeout: 60, options: {} },
  ]);
  assert.deepEqual(checkWatch({ windows: [0, 900], envs: [], sources: [{ name: '', run: '', timeout: 1 }] }).errors, {
    'windows.0': 'Hours after the deploy, up to 720.',
    'windows.1': 'Hours after the deploy, up to 720.',
    envs: 'Name the environments to watch, or leave this out to watch each target’s last one.',
    'sources.0.name': 'Give the source a name, like Errors.',
    'sources.0.run': 'The command that prints this source’s answer as JSON.',
    'sources.0.timeout': 'From 5 to 600 seconds.',
  });
  assert.deepEqual(checkWatch({ sources: [] }).errors, {
    sources: 'Add at least one source to read, or leave `watch` out.',
  });
  // Only good deploys are watched, never a rollback, and by default only the target's last environment.
  assert.equal(watched({ status: 'ok', env: 'production' }, ['staging', 'production'], null), true);
  assert.equal(watched({ status: 'ok', env: 'staging' }, ['staging', 'production'], null), false);
  assert.equal(watched({ status: 'ok', env: 'staging' }, ['staging', 'production'], ['staging']), true);
  assert.equal(watched({ status: 'failed', env: 'production' }, ['production'], null), false);
  assert.equal(watched({ status: 'ok', env: 'production', rollbackOf: 'd1' }, ['production'], null), false);
  const [w] = plan(
    { id: 'd1', target: 'api', env: 'production', sha: 'abc', prevSha: null, end: 10_000_000 },
    'API',
    [1],
  );
  assert.deepEqual([w.beforeFrom, w.from, w.to, w.status], [10_000_000 - 3_600_000, 10_000_000, 13_600_000, 'waiting']);
});

test('a number is judged against the window before; a source that cannot say is unchecked, never healthy', () => {
  assert.equal(judge({ name: 'e', before: 2, after: 3 }), 'ok');
  assert.equal(judge({ name: 'e', before: 2, after: 4 }), 'problem');
  assert.equal(judge({ name: 'e', before: 0, after: 1 }), 'problem', 'a new error');
  assert.equal(judge({ name: 'e', before: 0, after: 1, noise: 2 }), 'ok');
  assert.equal(judge({ name: 'p95', before: 900, after: 1100, max: 1000, rise: 9 }), 'problem');
  assert.equal(judge({ name: 'alarm', before: null, after: 1, status: 'problem' }), 'problem');
  assert.equal(judge({ name: 'e', before: 3, after: null }), 'unchecked');
  const s = { id: 'x', name: 'X', kind: 'command', run: '', timeout: 60 };
  assert.equal(parseSourceOut(s, 'not json').status, 'unchecked');
  assert.equal(parseSourceOut(s, '{"checks": []}').note, 'It answered no checks.');
  assert.deepEqual(parseSourceOut(s, '{"unchecked": "No PostHog key."}'), {
    id: 'x',
    name: 'X',
    status: 'unchecked',
    checks: [],
    links: [],
    note: 'No PostHog key.',
  });
  const r = parseSourceOut(
    s,
    'log line\n{"checks":[{"name":"Errors","before":1,"after":9,"link":"https://x.test/e"},{"name":"Bad","before":1,"after":1,"link":"javascript:alert(1)"}],"links":[{"title":"Dash","url":"https://x.test"}]}',
  );
  assert.equal(r.status, 'problem');
  assert.equal(r.checks[0].link, 'https://x.test/e');
  assert.equal(r.checks[1].link, undefined, 'only http(s) links');
  assert.equal(resultOf([r]), 'problem');
  assert.equal(
    resultOf([
      { ...r, status: 'ok' },
      { ...r, status: 'unchecked' },
    ]),
    'partial',
  );
  const w = {
    hours: 1,
    targetName: 'API',
    env: 'production',
    sha: 'abcdef123',
    result: 'partial',
    sources: [{ ...r, status: 'ok', checks: [{ ...r.checks[1], status: 'ok' }] }, parseSourceOut(s, '')],
  };
  assert.equal(
    cardComment(w, 5),
    [
      '**Factory · watch · 1 h after deploy: ok, 1 source unchecked**',
      'API production, `abcdef1`, against the 1 h before the deploy.',
      '- X: ok (Bad 1 → 1)\n- X: unchecked. It printed no JSON answer.\n- Links: [Dash](https://x.test)',
    ].join('\n\n'),
  );
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
function merge(f, pr, title, files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-merge-'));
  git(d, 'clone', '-q', f.origin, 'w');
  const w = path.join(d, 'w');
  git(w, 'config', 'user.email', 't@example.com');
  git(w, 'config', 'user.name', 'T');
  git(w, 'checkout', '-q', '-b', 'pr');
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(w, file)), { recursive: true });
    fs.writeFileSync(path.join(w, file), text);
  }
  git(w, 'add', '-A');
  git(w, 'commit', '-q', '-m', title);
  git(w, 'checkout', '-q', 'main');
  git(w, 'merge', '-q', '--no-ff', 'pr', '-m', `Merge pull request #${pr} from me/pr`, '-m', title);
  git(w, 'push', '-q', 'origin', 'main');
  fs.rmSync(d, { recursive: true, force: true });
}
const doneCard = (number, code, title, pr) => ({
  number,
  title,
  code,
  url: `https://github.com/me/app/issues/${number}`,
  change: `issue-${number}`,
  branch: `feature/issue-${number}`,
  worktree: '/nowhere',
  stage: 'done',
  sessions: {},
  timeline: [],
  fixRounds: 0,
  cost: 0,
  pr,
});
async function deploy(f) {
  const plan = await f.api('GET', '/api/deploy/plan?target=api&env=production');
  const r = await f.api('POST', '/api/deploy', { target: 'api', env: 'production', sha: plan.source, confirm: true });
  assert.ok(r.id, JSON.stringify(r));
  await f.eventually(async () => (await f.api('GET', `/api/deploy/log?id=${r.id}`)).status === 'ok');
  return r.id;
}
// A source is any command that prints JSON; these write the window they were given, to prove what they read.
const src = (name, json) => ({
  name,
  run: `printf '%s\\n' "$FACTORY_WATCH_ENV $FACTORY_WATCH_SHA $FACTORY_WATCH_FILES" >> watch-${name}.txt; printf '%s' '${JSON.stringify(json)}'`,
});

test('a clean release is read at each window; every shipped card is told ok, and the report shows each source', async (t) => {
  const config = {
    deploy: { targets: [{ name: 'API', command: 'true', envs: ['production'] }] },
    watch: {
      windows: [0.0004, 0.01],
      sources: [
        src('errors', {
          checks: [{ name: 'Errors', before: 4, after: 3 }],
          links: [{ title: 'PostHog', url: 'https://ph.test/e' }],
        }),
        { name: 'Alarms', run: 'echo "no credentials" >&2; exit 2' },
      ],
    },
  };
  const f = await factory(
    {},
    {
      config,
      cards: { 5: doneCard(5, 'BOOK-02', 'Checkout flow', 12) },
      issues: [{ number: 5, title: 'BOOK-02: Checkout flow', labels: [] }],
      env: { FACTORY_WATCH_POLL_MS: '200' },
    },
  );
  t.after(f.close);
  const first = await deploy(f);
  merge(f, 12, 'Checkout flow', { 'api/orders.py': 'x' });
  const second = await deploy(f);
  // The baseline release was replaced before its 36 s window closed: that run is skipped, not read. (Its 1 s one
  // may have run already on a slow machine.)
  const old = (await f.api('GET', `/api/deploy/log?id=${first}`)).watches;
  assert.deepEqual([old[1].status, old[1].reason], ['skipped', 'A newer release replaced it.']);
  assert.ok(['done', 'skipped'].includes(old[0].status));
  await f.eventually(
    async () => (await f.api('GET', `/api/deploy/log?id=${second}`)).watches[0].status === 'done',
    15_000,
  );
  const log = await f.api('GET', `/api/deploy/log?id=${second}`);
  assert.deepEqual(
    log.watches.map((w) => [w.hours, w.status, w.result]),
    [
      [0.0004, 'done', 'partial'],
      [0.01, 'waiting', undefined],
    ],
  );
  const [errors, alarms] = log.watches[0].sources;
  assert.equal(errors.status, 'ok');
  assert.deepEqual([alarms.status, alarms.note], ['unchecked', 'It exited with 2: no credentials']);
  assert.equal(f.sessions().length, 0, 'no problem: the watcher agent never runs');
  // The source got the environment, the commit and the files the release changed.
  const sha = (await f.api('GET', `/api/deploy/log?id=${second}`)).sha;
  assert.match(
    fs.readFileSync(path.join(f.proj, 'watch-errors.txt'), 'utf8'),
    new RegExp(`^production ${sha} api/orders.py$`, 'm'),
  );
  // One comment per window on the shipped card, each saying what was and wasn't read.
  await f.eventually(() => f.comments(5).some((b) => b.includes('Factory · watch')));
  const said = f.comments(5).filter((b) => b.includes('Factory · watch'));
  assert.match(said[0], /^\*\*Factory · watch · 1 s after deploy: ok, 1 source unchecked\*\*/);
  assert.match(said[0], /- errors: ok \(Errors 4 → 3\)/);
  assert.match(said[0], /- Alarms: unchecked\. It exited with 2: no credentials/);
  assert.match(said[0], /\[PostHog\]\(https:\/\/ph\.test\/e\)/);
  // The Deploy page's environment card says what the watch read.
  const env = (await f.api('GET', '/api/deploy')).targets[0].envs[0];
  assert.deepEqual(
    env.watch.map((w) => [w.status, w.result]),
    [
      ['done', 'partial'],
      ['waiting', undefined],
    ],
  );
});

test('a problem asks the read-only watcher which card caused it; each card is told, and nothing rolls back', async (t) => {
  const answer = {
    summary: 'Errors went from 1 to 30 after the release, all in api/orders.py.',
    cards: [
      { number: 5, line: 'Likely cause: it changed `api/orders.py`, where the new errors are.' },
      { number: 6, line: 'Unlikely: it only changed the README.' },
    ],
    findings: [{ source: 'errors', check: 'Errors', card: 5, why: 'The new errors are on the route it changed.' }],
  };
  const config = {
    deploy: { targets: [{ name: 'API', command: 'true', envs: ['production'], onFail: 'rollback' }] },
    watch: {
      windows: [0.0004],
      // Errors rise only for the release that changed api/orders.py, so the baseline release reads ok on a slow machine.
      sources: [
        {
          name: 'errors',
          run: `case "$FACTORY_WATCH_FILES" in *orders*) printf '%s' '${JSON.stringify({ checks: [{ name: 'Errors', before: 1, after: 30, link: 'https://ph.test/e' }] })}';; *) printf '%s' '{"checks":[{"name":"Errors","before":1,"after":1}]}';; esac`,
        },
      ],
    },
  };
  const f = await factory(
    { watcher: [answer] },
    {
      config,
      cards: { 5: doneCard(5, 'BOOK-02', 'Checkout flow', 12), 6: doneCard(6, 'BOOK-03', 'Readme', 13) },
      issues: [
        { number: 5, title: 'BOOK-02: Checkout flow', labels: [] },
        { number: 6, title: 'BOOK-03: Readme', labels: [] },
      ],
      env: { FACTORY_WATCH_POLL_MS: '200' },
    },
  );
  t.after(f.close);
  await deploy(f);
  merge(f, 12, 'Checkout flow', { 'api/orders.py': 'x' });
  merge(f, 13, 'Readme', { 'README.md': 'x' });
  const id = await deploy(f);
  await f.eventually(
    async () => (await f.api('GET', `/api/deploy/log?id=${id}`)).watches[0]?.status === 'done',
    15_000,
  );
  const w = (await f.api('GET', `/api/deploy/log?id=${id}`)).watches[0];
  assert.equal(w.result, 'problem');
  assert.equal(w.summary, answer.summary);
  assert.deepEqual(w.findings, answer.findings);
  // The watcher got the numbers and each card's files, read-only.
  const [s] = f.sessions();
  assert.match(s.prompt, /#5 BOOK-02 Checkout flow \(PR 12\): api\/orders\.py/);
  assert.match(s.prompt, /#6 BOOK-03 Readme \(PR 13\): README\.md/);
  assert.match(s.prompt, /"after": 30/);
  await f.eventually(
    () =>
      f.comments(5).some((b) => b.includes('Factory · watch')) &&
      f.comments(6).some((b) => b.includes('Factory · watch')),
  );
  const five = f.comments(5).find((b) => b.includes('Factory · watch'));
  assert.match(five, /^\*\*Factory · watch · 1 s after deploy: problem\*\*/);
  assert.match(five, /Likely cause: it changed `api\/orders\.py`/);
  assert.match(five, /- \*\*errors · Errors: 1 → 30\*\* \(\[see\]\(https:\/\/ph\.test\/e\)\)/);
  assert.match(
    f.comments(6).find((b) => b.includes('Factory · watch')),
    /Unlikely: it only changed the README/,
  );
  // Watch never rolls back by itself: the release is still live, and no deploy started after it.
  const view = await f.api('GET', '/api/deploy');
  assert.equal(view.recent[0].id, id);
  assert.equal(view.targets[0].envs[0].sha, view.recent[0].sha);
  const acts = (await f.api('GET', '/api/activity?kind=error')).map((a) => a.text);
  assert.ok(acts.some((a) => /^Watch, 1 s after API production \w{7}: problem\. Errors went from 1 to 30/.test(a)));
});

test("a check's chart points: numbers only, oldest first, at most 48 a window; a script can send them", () => {
  assert.equal(seriesOf(undefined), undefined);
  assert.equal(seriesOf({ before: [1], after: [] }), undefined); // one point draws nothing
  assert.deepEqual(seriesOf({ before: [1, 'x', null, 2], after: [3, Infinity] }), { before: [1, 2], after: [3] });
  assert.equal(seriesOf({ before: Array.from({ length: 60 }, (_, i) => i), after: [] }).before.length, 48);
  const r = parseSourceOut(
    { id: 's', name: 'S' },
    JSON.stringify({ checks: [{ name: 'Errors', before: 1, after: 2, series: { before: [1, 1], after: [2, 2] } }] }),
  );
  assert.deepEqual(r.checks[0].series, { before: [1, 1], after: [2, 2] });
});
