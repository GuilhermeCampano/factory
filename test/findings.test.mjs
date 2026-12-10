// Watch findings (OPS-12): a problem a release caused lands in the Inbox as one issue labelled `watch`, with the
// release, the numbers before and after, the links and the likely card; the same problem seen again comments on its
// open issue; a finding past `watch.stopAt` stops the line until the owner rolls back or keeps the release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { foundIn, issueBody, keyOf, overStop } from '../dist/findings.js';
import { checkWatch } from '../dist/watch.js';
import { factory } from './fakes/factory.mjs';

const run = (over = {}) => ({
  id: 'd2-w1',
  deployId: 'd2',
  target: 'api',
  targetName: 'API',
  env: 'production',
  sha: 'abcdef1234',
  prevSha: '1234567aaa',
  hours: 1,
  beforeFrom: Date.parse('2026-12-10T09:00:00Z'),
  from: Date.parse('2026-12-10T10:00:00Z'),
  to: Date.parse('2026-12-10T11:00:00Z'),
  status: 'done',
  result: 'problem',
  sources: [
    {
      id: 'aws',
      name: 'AWS',
      status: 'problem',
      note: '',
      links: [{ title: 'CloudWatch', url: 'https://cw.test' }],
      checks: [
        { name: 'Alarms', before: 0, after: 0, status: 'ok' },
        { name: 'Lambda errors api', before: 3, after: 40, status: 'problem', link: 'https://cw.test/m' },
      ],
    },
  ],
  findings: [{ source: 'AWS', check: 'Lambda errors api', card: 5, why: 'It changed the push route.' }],
  ...over,
});

test('each problem check is a finding with its likely card; ten times what it was stops the line', () => {
  const [f] = foundIn(run(), [5, 6]);
  assert.deepEqual(
    { key: f.key, before: f.before, after: f.after, card: f.card, why: f.why },
    { key: 'api/production/aws/Lambda errors api', before: 3, after: 40, card: 5, why: 'It changed the push route.' },
  );
  // A card the release didn't ship can't be the cause.
  assert.equal(foundIn(run(), [6])[0].card, null);
  assert.equal(overStop(f, 10), true);
  assert.equal(overStop({ before: 5, after: 40 }, 10), false);
  assert.equal(overStop({ before: 0, after: 12 }, 10), true);
  assert.equal(overStop(f, null), false);
  assert.equal(checkWatch({ sources: [{ name: 'X', run: 'x' }] }).stopAt, 10);
  assert.equal(checkWatch({ sources: [{ name: 'X', run: 'x' }], stopAt: false }).stopAt, null);
  assert.match(checkWatch({ sources: [{ name: 'X', run: 'x' }], stopAt: 1 }).errors.stopAt, /1\.5 or more/);
  const body = issueBody(f, run(), true);
  assert.match(body, /\| Lambda errors api \| 3 \| \*\*40\*\* \|/);
  assert.match(body, /\*\*Likely from #5\.\*\* It changed the push route\./);
  assert.match(body, /\[Lambda errors api\]\(https:\/\/cw\.test\/m\) · \[CloudWatch\]\(https:\/\/cw\.test\)/);
  assert.match(body, /\*\*The line is stopped:\*\*/);
  assert.equal(keyOf(body), f.key);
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

test('a finding is filed once in the Inbox, seen again on its issue, and a big one stops Auto until you keep the release', async (t) => {
  const answer = (card) => ({
    summary: 'Errors rose on the orders route.',
    cards: [{ number: card, line: 'Likely cause.' }],
    findings: [{ source: 'errors', check: 'Errors', card, why: 'The errors are in api/orders.py.' }],
  });
  const config = {
    deploy: { targets: [{ name: 'API', command: 'true', envs: ['production'] }] },
    watch: {
      windows: [0.0004],
      // Errors rise only for a release that changed api/orders.py.
      sources: [
        {
          name: 'errors',
          run: `case "$FACTORY_WATCH_FILES" in *orders*) printf '%s' '{"checks":[{"name":"Errors","before":2,"after":30}]}';; *) printf '%s' '{"checks":[{"name":"Errors","before":2,"after":2}]}';; esac`,
        },
      ],
    },
  };
  const f = await factory(
    { watcher: [answer(5), answer(7)] },
    {
      config,
      cards: { 5: doneCard(5, 'BOOK-02', 'Checkout flow', 12), 7: doneCard(7, 'BOOK-04', 'Order totals', 14) },
      issues: [
        { number: 5, title: 'BOOK-02: Checkout flow', labels: [] },
        { number: 7, title: 'BOOK-04: Order totals', labels: [] },
        { number: 9, title: 'BOOK-05: Wish list', labels: ['P2', 'size:S', 'type:feature'] },
      ],
      env: { FACTORY_WATCH_POLL_MS: '200' },
    },
  );
  t.after(f.close);
  await deploy(f);
  merge(f, 12, 'Checkout flow', { 'api/orders.py': 'a' });
  const first = await deploy(f);
  // One Inbox issue labelled watch, tied to the card, and the line stops: 2 → 30 is fifteen times.
  await f.eventually(() => f.ghState().issues.some((i) => i.labels.includes('watch')), 15_000);
  const filed = f.ghState().issues.find((i) => i.labels.includes('watch'));
  assert.ok(filed.labels.includes('type:bug'), 'SYNC-05: a watch issue is a bug');
  assert.match(filed.title, /^Watch: errors · Errors 2 → 30 after API production \w{7}$/);
  assert.match(filed.body, /\*\*Likely from #5\.\*\* The errors are in api\/orders\.py\./);
  assert.match(filed.body, /\*\*The line is stopped:\*\*/);
  await f.eventually(async () => (await f.api('GET', '/api/board')).deployStops?.[0]?.watch);
  let board = await f.api('GET', '/api/board');
  assert.deepEqual([board.deployStops[0].targetName, board.deployStops[0].issue], ['API', filed.number]);
  assert.match(
    board.deployStops[0].kept,
    /^errors · Errors went from 2 to 30 in the 1 s after the release\. Roll it back, or keep it\.$/,
  );
  const env = (await f.api('GET', '/api/deploy')).targets[0].envs[0];
  assert.equal(env.lineStop.deployId, first);
  // Auto takes nothing while the line is stopped, not even the ranked Wish list card.
  await f.api('POST', '/api/auto', { on: true });
  board = await f.api('GET', '/api/board');
  assert.match(board.flightWait, /^Auto is paused: watch stopped the line after API production\./);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await f.api('GET', '/api/board')).cards.find((c) => c.number === 9).column, 'Inbox');
  await f.api('POST', '/api/auto', { on: false });
  // The owner keeps the release: the line runs again; the issue stays for triage.
  assert.deepEqual(await f.api('POST', '/api/watch/keep', {}), { ok: true });
  assert.equal((await f.api('POST', '/api/watch/keep', {})).error, 'The line isn’t stopped.');
  assert.equal((await f.api('GET', '/api/board')).deployStops.length, 0);
  // The next release breaks the same thing: a comment on the open issue, not a second issue.
  merge(f, 14, 'Order totals', { 'api/orders.py': 'b' });
  await deploy(f);
  await f.eventually(() => f.comments(filed.number).some((b) => b.includes('Factory · watch · seen again')), 15_000);
  assert.equal(f.ghState().issues.filter((i) => i.labels.includes('watch')).length, 1);
  assert.match(
    f.comments(filed.number).find((b) => b.includes('seen again')),
    /Likely from #7\. The errors are in api\/orders\.py\./,
  );
  // The watcher records "saw again" after the comment lands, so wait for it rather than read once.
  const acts = async () => (await f.api('GET', '/api/activity')).map((a) => a.text);
  await f.eventually(async () => (await acts()).some((a) => a.startsWith(`Watch saw #${filed.number} again`)));
  assert.ok(
    (await acts()).some((a) => a.startsWith(`Watch filed #${filed.number}: errors · Errors after API production.`)),
  );
  assert.ok((await acts()).some((a) => a.startsWith('Kept API production')));
});
