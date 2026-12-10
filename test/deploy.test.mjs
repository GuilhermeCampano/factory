// Deploys (OPS-02): targets in factory.json run a command or a GitHub workflow per environment, only when the owner
// presses Deploy and confirms what ships. Environments are optional: a target with only production asks every time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkTargets,
  deployStops,
  keptLine,
  migrationsIn,
  parseLog,
  putTarget,
  versionFrom,
  refusal,
  stepsFor,
} from '../dist/deploy.js';
import http from 'node:http';
import { factory } from './fakes/factory.mjs';

test('targets are checked field by field; one environment is enough', () => {
  const { errors, targets } = checkTargets([
    { name: 'API', kind: 'workflow', workflow: 'api-deploy.yml', envs: ['production'] },
    { name: 'Web', kind: 'workflow', workflow: 'web-deploy.yml', envs: ['production'], after: 'api' },
  ]);
  assert.deepEqual(errors, {});
  assert.deepEqual(
    targets.map((t) => [t.id, t.envs, t.after]),
    [
      ['api', ['production'], undefined],
      ['web', ['production'], 'api'],
    ],
  );
  assert.deepEqual(
    checkTargets([
      { name: '', command: '', envs: [] },
      { name: 'Web', kind: 'workflow', workflow: 'deploy', envs: ['staging', 'Staging'], after: 'nope' },
      { name: 'Two', kind: 'workflow', workflow: 'd.yml', envs: ['staging', 'production'] },
    ]).errors,
    {
      '0.name': 'Give the target a name, like API or Web.',
      '0.command': 'Add the command that deploys, or make it a GitHub workflow.',
      '0.envs': 'Add at least one environment, like production.',
      '1.workflow': 'The workflow’s file name in .github/workflows, like deploy.yml.',
      '1.envs.1': 'Two environments have this name.',
      '1.inputs':
        'With more than one environment, give the workflow an input with {sha}: later ones ship what the one before runs.',
      '1.after': 'Name another target, by its id.',
      '2.inputs':
        'With more than one environment, give the workflow an input with {sha}: later ones ship what the one before runs.',
    },
  );
  assert.deepEqual(checkTargets(undefined), { errors: {}, targets: [] });
});

test('a command target runs one step per line with {env} and {sha} filled in', () => {
  const [t] = checkTargets([
    { name: 'API', command: 'npm ci\nnpm run deploy -- {env} {sha}', envs: ['production'] },
  ]).targets;
  assert.deepEqual(
    stepsFor(t, 'production', 'abcdef123').map((s) => [s.name, s.run]),
    [
      ['Check out abcdef1', undefined],
      ['npm ci', 'npm ci'],
      ['npm run deploy -- production abcdef123', 'npm run deploy -- production abcdef123'],
    ],
  );
});

test('the log names each merged PR and its card; migrations are called out', () => {
  const rec = (sha, s, b, t) => `\x1e${sha}\x1f${s}\x1f${b}\x1f${t}\n`;
  const out =
    rec('a1', 'Merge pull request #12 from me/feature/x', 'Checkout flow\n', '100') +
    rec('b2', 'Sort the list (#13)', '', '90') +
    rec('c3', 'Fix a typo', '', '80');
  assert.deepEqual(parseLog(out, [{ number: 3, pr: 12, code: 'BOOK-02', title: 'Checkout flow' }]), [
    { sha: 'a1', subject: 'Checkout flow', at: 100000, pr: 12, n: 3, code: 'BOOK-02', title: 'Checkout flow' },
    { sha: 'b2', subject: 'Sort the list', at: 90000, pr: 13, n: null, code: '', title: '' },
    { sha: 'c3', subject: 'Fix a typo', at: 80000, pr: null, n: null, code: '', title: '' },
  ]);
  assert.deepEqual(migrationsIn(['api/migrations/001_add.py', 'db/seed.sql', 'src/app.ts', 'prisma/schema.prisma']), [
    'api/migrations/001_add.py',
    'db/seed.sql',
    'prisma/schema.prisma',
  ]);
  assert.deepEqual(migrationsIn(['infra/main.tf', 'src/a.ts'], ['infra/**']), ['infra/main.tf']);
});

test('a deploy starts only with a confirm, on the commit the box showed', () => {
  const [t] = checkTargets([{ name: 'API', command: 'x', envs: ['production'] }]).targets;
  const base = { target: t, env: 'production', busy: false, sha: 'abc', next: 'abc' };
  assert.equal(refusal({ ...base, confirm: true }), null);
  assert.match(refusal({ ...base, confirm: undefined }), /needs your confirm/);
  assert.match(refusal({ ...base, confirm: 'yes' }), /needs your confirm/);
  assert.match(refusal({ ...base, confirm: true, target: undefined }), /No such target/);
  assert.match(refusal({ ...base, confirm: true, env: 'staging' }), /has no environment staging/);
  assert.match(refusal({ ...base, confirm: true, busy: true }), /already deploying/);
  assert.match(refusal({ ...base, confirm: true, next: 'def' }), /changed since you looked \(now def\)/);
  assert.match(refusal({ ...base, confirm: true, next: '' }), /nothing to deploy/);
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
// Lands a PR on origin's main as GitHub's merge button does: a merge commit with the PR's title as its body.
function merge(f, pr, title, files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-merge-'));
  git(d, 'clone', '-q', f.origin, 'w');
  const w = path.join(d, 'w');
  for (const [k, v] of [
    ['user.email', 't@example.com'],
    ['user.name', 'T'],
  ])
    git(w, 'config', k, v);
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
const ended = async (f, id) => {
  for (let i = 0; i < 200; i++) {
    const d = await f.api('GET', `/api/deploy/log?id=${id}`);
    if (d.status !== 'running') return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the deploy never ended');
};

test('a command target deploys production after the confirm, and the next deploy lists what ships', async (t) => {
  const config = {
    deploy: {
      targets: [
        {
          name: 'API',
          command: 'echo "shipping {sha} to {env}"\necho "$FACTORY_ENV" > shipped.txt',
          envs: ['production'],
        },
      ],
    },
  };
  const f = await factory({}, { config });
  t.after(f.close);
  const [api] = (await f.api('GET', '/api/deploy')).targets;
  const [prod] = api.envs;
  assert.equal(prod.name, 'production');
  assert.equal(prod.sha, null, 'nothing deployed by the factory yet');
  assert.equal(prod.pending, null, 'the first deploy cannot list what ships');
  assert.match(
    (await f.api('POST', '/api/deploy', { target: 'api', env: 'production', sha: prod.source })).error,
    /needs your confirm/,
  );
  const first = await f.api('POST', '/api/deploy', {
    target: 'api',
    env: 'production',
    sha: prod.source,
    confirm: true,
  });
  const done = await ended(f, first.id);
  assert.equal(done.status, 'ok', done.reason);
  assert.match(done.log, new RegExp(`shipping ${prod.source} to production`));
  assert.equal(fs.readFileSync(path.join(f.proj, '.factory/deploy/api/shipped.txt'), 'utf8'), 'production\n');
  assert.deepEqual(
    done.steps.map((s) => s.status),
    ['ok', 'ok', 'ok'],
  );

  merge(f, 12, 'Checkout flow', { 'api/migrations/002_orders.sql': 'create table orders();', 'api/orders.py': 'x' });
  // The confirm box reads the plan fresh: the merge shows, and the commit the page showed before is refused.
  const env = await f.api('GET', '/api/deploy/plan?target=api&env=production');
  assert.equal(env.sha, prod.source);
  assert.deepEqual(
    env.pending.map((c) => [c.pr, c.subject]),
    [[12, 'Checkout flow']],
  );
  assert.deepEqual(env.migrations, ['api/migrations/002_orders.sql']);
  const stale = await f.api('POST', '/api/deploy', {
    target: 'api',
    env: 'production',
    sha: prod.source,
    confirm: true,
  });
  assert.match(stale.error, /changed since you looked/);
  const again = await f.api('POST', '/api/deploy', {
    target: 'api',
    env: 'production',
    sha: env.source,
    confirm: true,
  });
  assert.equal((await ended(f, again.id)).status, 'ok');
  const recent = (await f.api('GET', '/api/deploy')).recent;
  assert.equal(recent[0].ships[0].pr, 12);
  assert.deepEqual(recent[0].migrations, ['api/migrations/002_orders.sql']);
  const acts = await f.api('GET', '/api/activity?kind=deploy');
  assert.ok(acts.some((a) => a.who === 'you' && /^Deploying \w{7} to API production\.$/.test(a.text)));
  assert.ok(acts.some((a) => a.who === 'factory' && /^Deployed \w{7} to API production\.$/.test(a.text)));
});

test('a workflow target dispatches on the base branch, follows the run, and a failed run fails the deploy', async (t) => {
  const config = {
    deploy: {
      targets: [
        { name: 'API', kind: 'workflow', workflow: 'api-deploy.yml', envs: ['production'] },
        {
          name: 'Web',
          kind: 'workflow',
          workflow: 'web-deploy.yml',
          inputs: { release: '', note: '{env}' },
          envs: ['production'],
          after: 'api',
        },
      ],
    },
  };
  const f = await factory({}, { config, env: { FACTORY_WORKFLOW_POLL_MS: '30' } });
  t.after(f.close);
  f.setGh((s) => {
    s.workflows = {
      'api-deploy.yml': { polls: 2, jobs: ['Build Lambda package', 'Deploy'] },
      'web-deploy.yml': { polls: 1, conclusion: 'failure' },
    };
  });
  const [api, web] = (await f.api('GET', '/api/deploy')).targets;
  const go = (x) =>
    f.api('POST', '/api/deploy', { target: x.id, env: 'production', sha: x.envs[0].source, confirm: true });
  const a = await ended(f, (await go(api)).id);
  assert.equal(a.status, 'ok', a.reason);
  assert.equal(a.runUrl, 'https://github.com/me/app/actions/runs/1');
  assert.deepEqual(
    a.jobs.map((j) => [j.name, j.status]),
    [
      ['Build Lambda package', 'ok'],
      ['Deploy', 'ok'],
    ],
  );
  const w = await ended(f, (await go(web)).id);
  assert.equal(w.status, 'failed');
  assert.match(w.reason, /The workflow run ended: failure\./);
  const runs = f.ghState().runs;
  assert.deepEqual(
    runs.map((r) => [r.workflow, r.branch, r.inputs]),
    [
      ['api-deploy.yml', 'main', {}],
      ['web-deploy.yml', 'main', { release: '', note: 'production' }],
    ],
  );
  const view = await f.api('GET', '/api/deploy');
  assert.equal(view.targets[0].envs[0].sha, a.sha, 'API production runs what it shipped');
  assert.equal(view.targets[1].envs[0].sha, null, 'a failed deploy changes nothing the factory knows');
  assert.equal(view.targets[1].envs[0].last.status, 'failed');
  const errs = await f.api('GET', '/api/activity?kind=error');
  assert.match(errs[0].text, /^The deploy of \w{7} to Web production failed: The workflow run ended: failure\./);
});

test('a deploy marks the cards it took as shipped, on the board and on their issues (OPS-03)', async (t) => {
  const done = {
    number: 5,
    title: 'Checkout flow',
    code: 'BOOK-02',
    url: 'https://github.com/me/app/issues/5',
    change: 'issue-5-checkout-flow',
    branch: 'feature/issue-5-checkout-flow',
    worktree: '/nowhere',
    stage: 'done',
    sessions: {},
    timeline: [],
    fixRounds: 0,
    cost: 0,
    pr: 12,
  };
  const config = { deploy: { targets: [{ name: 'API', command: 'true', envs: ['staging', 'production'] }] } };
  const f = await factory(
    {},
    { config, cards: { 5: done }, issues: [{ number: 5, title: 'BOOK-02: Checkout flow', labels: [] }] },
  );
  t.after(f.close);
  const go = async (env) => {
    const plan = await f.api('GET', `/api/deploy/plan?target=api&env=${env}`);
    const r = await f.api('POST', '/api/deploy', { target: 'api', env, sha: plan.source, confirm: true });
    assert.ok(r.id, `the ${env} deploy was refused: ${JSON.stringify(r)}`);
    return ended(f, r.id);
  };
  await go('staging');
  await go('production');
  merge(f, 12, 'Checkout flow', { 'api/orders.py': 'x' });
  const staging = await go('staging');
  assert.deepEqual(
    staging.ships.map((s) => [s.pr, s.n, s.code]),
    [[12, 5, 'BOOK-02']],
  );
  let card = (await f.api('GET', '/api/board')).cards.find((c) => c.number === 5);
  assert.equal(card.shipped.env, 'staging');
  assert.equal(card.shipped.last, false);
  assert.ok(!f.ghState().issues[0].labels.includes('shipped'), 'staging is not production');
  await go('production');
  card = (await f.api('GET', '/api/board')).cards.find((c) => c.number === 5);
  assert.deepEqual([card.shipped.env, card.shipped.last, card.shipped.targetName], ['production', true, 'API']);
  // The comments and the label follow the deploy's end: GitHub is written after the board.
  await f.eventually(() => f.ghState().issues[0].labels.includes('shipped'));
  const said = f.comments(5);
  assert.equal(said.filter((b) => b.includes('Factory · shipped to API')).length, 2);
  assert.match(said.at(-1), /\*\*Factory · shipped to API production\*\*\n\nIn `\w{7}`\./);
  const acts = await f.api('GET', '/api/activity?card=5');
  assert.deepEqual(
    acts.map((a) => a.text),
    ['Shipped to API production.', 'Shipped to API staging.'],
  );
});

// ---------- OPS-08: the health check, rollback, Stop deploy and failed deploys on Your turn ----------

test('health, onFail and rollback are checked; a rollback needs a command or rollback inputs', () => {
  const { errors, targets } = checkTargets([
    { name: 'API', command: 'true', envs: ['production'], health: { url: 'https://api.example.com/health' } },
    {
      name: 'Web',
      kind: 'workflow',
      workflow: 'w.yml',
      envs: ['production'],
      health: { url: 'http://x.com', wait: 2 },
    },
    { name: 'Docs', kind: 'workflow', workflow: 'd.yml', envs: ['production'], rollback: { inputs: { ref: 'main' } } },
    {
      name: 'App',
      kind: 'workflow',
      workflow: 'a.yml',
      envs: ['production'],
      onFail: 'stop',
      rollback: { inputs: { release: '{sha}' } },
    },
  ]);
  assert.deepEqual(errors, {
    '1.health.url': 'Start the URL with https:// (http:// only for localhost).',
    '1.health.wait': 'From 5 to 900 seconds.',
    '2.rollback': 'Give the rollback an input with {sha}: the release to go back to.',
  });
  assert.deepEqual(targets[0].health, { url: 'https://api.example.com/health', wait: 60 });
  assert.equal(targets[0].onFail, 'rollback');
  assert.equal(targets[3].onFail, 'stop');
  assert.deepEqual(targets[3].rollback, { inputs: { release: '{sha}' } });
  assert.deepEqual(
    stepsFor(targets[0], 'production', 'abcdef1234').map((s) => s.name),
    ['Check out abcdef1', 'true', 'Health check https://api.example.com/health'],
  );
});

test('what users kept after a failure, and which failures wait on Your turn', () => {
  const base = { env: 'production', prevSha: 'abcdef1234', canRollBack: true, onFail: 'rollback' };
  assert.equal(
    keptLine({ ...base, rollback: 'ok' }),
    'Production went back to abcdef1, so users kept the version they had.',
  );
  assert.equal(keptLine({ ...base, rollback: 'failed' }), 'The rollback to abcdef1 failed too: check production now.');
  assert.equal(keptLine({ ...base, prevSha: null }), 'Production had no earlier release from Factory to go back to.');
  assert.match(keptLine({ ...base, onFail: 'stop' }), /^The target stops on a failure/);
  assert.match(keptLine({ ...base, canRollBack: false }), /no rollback inputs/);
  const d = (id, env, status, more = {}) => ({ id, target: 'api', env, status, ...more });
  // Newest first: a rollback that worked keeps the failure it undid on Your turn; an older failure is settled by a newer
  // good deploy; a handled one is gone.
  const list = [
    d('4', 'production', 'ok', { rollbackOf: '3' }),
    d('3', 'production', 'failed'),
    d('2', 'staging', 'ok'),
    d('1', 'staging', 'failed'),
    { ...d('0', 'qa', 'failed'), handled: true },
  ];
  assert.deepEqual(
    deployStops(list).map((x) => x.id),
    ['3'],
  );
});

// A health URL for the tests: answers 200 only while the release the command wrote to `live` is the good one.
async function healthServer(file, good) {
  const srv = http.createServer((req, res) => {
    const live = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    res.writeHead(live === good() ? 200 : 500).end();
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}/health`, close: () => srv.close() };
}

test('a deploy that fails its health check goes back to the release before, and waits on Your turn', async (t) => {
  const live = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-live-')), 'live');
  let good = '';
  const hs = await healthServer(live, () => good);
  t.after(hs.close);
  const config = {
    deploy: {
      targets: [
        { name: 'API', command: `echo {sha} > ${live}`, envs: ['production'], health: { url: hs.url, wait: 5 } },
      ],
    },
  };
  const f = await factory({}, { config, env: { FACTORY_HEALTH_POLL_MS: '50' } });
  t.after(f.close);
  const go = async () => {
    const plan = await f.api('GET', '/api/deploy/plan?target=api&env=production');
    const r = await f.api('POST', '/api/deploy', { target: 'api', env: 'production', sha: plan.source, confirm: true });
    assert.ok(r.id, JSON.stringify(r));
    return ended(f, r.id);
  };
  good = (await f.api('GET', '/api/deploy/plan?target=api&env=production')).source;
  const first = await go();
  assert.equal(first.status, 'ok', first.reason);
  assert.deepEqual(
    first.steps.map((s) => s.status),
    ['ok', 'ok', 'ok'],
  );
  merge(f, 7, 'Break the API', { 'api.txt': 'broken' });
  const bad = await go();
  assert.equal(bad.status, 'failed');
  assert.match(bad.reason, /health/i);
  assert.equal(bad.steps.at(-1).status, 'no');
  assert.ok(bad.rollback, 'a rollback started by itself');
  const back = await ended(f, bad.rollback);
  assert.equal(back.status, 'ok', back.reason);
  assert.equal(back.sha, first.sha);
  assert.equal(back.rollbackOf, bad.id);
  const env = (await f.api('GET', '/api/deploy')).targets[0].envs[0];
  assert.equal(env.sha, first.sha, 'production runs the release before');
  assert.equal(env.failed.id, bad.id);
  assert.equal(env.kept, `Production went back to ${first.sha.slice(0, 7)}, so users kept the version they had.`);
  assert.equal(env.rollback, null, 'no rollback of a rollback');
  let board = await f.api('GET', '/api/board');
  assert.deepEqual(
    board.deployStops.map((d) => [d.id, d.kept]),
    [[bad.id, env.kept]],
  );
  await f.api('POST', '/api/deploy/handled', { id: bad.id });
  board = await f.api('GET', '/api/board');
  assert.deepEqual(board.deployStops, []);
  const acts = (await f.api('GET', '/api/activity')).map((a) => a.text);
  assert.ok(acts.some((x) => x.startsWith('Rolled back')));
  assert.ok(acts.some((x) => x.startsWith('Set aside the failed deploy')));
});

test('Stop deploy cuts the running step off; nothing rolls back by itself', async (t) => {
  const config = { deploy: { targets: [{ name: 'API', command: 'sleep 30', envs: ['production'] }] } };
  const f = await factory({}, { config });
  t.after(f.close);
  const plan = await f.api('GET', '/api/deploy/plan?target=api&env=production');
  const r = await f.api('POST', '/api/deploy', { target: 'api', env: 'production', sha: plan.source, confirm: true });
  await f.eventually(async () => {
    const d = await f.api('GET', `/api/deploy/log?id=${r.id}`);
    return d.steps[1]?.status === 'now';
  });
  assert.deepEqual(await f.api('POST', '/api/deploy/stop', { id: r.id }), { ok: true });
  const d = await ended(f, r.id);
  assert.equal(d.status, 'stopped');
  assert.equal(d.reason, 'You stopped it.');
  assert.equal(d.rollback, undefined);
  assert.equal((await f.api('POST', '/api/deploy/stop', { id: r.id })).error, 'That deploy is not running.');
  const board = await f.api('GET', '/api/board');
  assert.deepEqual(board.deployStops, [], 'a stop is the owner’s own act, not a failure to look at');
});

test('the owner rolls a good release back: its cards lose the shipped mark and the label', async (t) => {
  const card = {
    number: 5,
    title: 'Checkout flow',
    code: 'BOOK-02',
    url: 'https://github.com/me/app/issues/5',
    change: 'issue-5-checkout-flow',
    branch: 'feature/issue-5-checkout-flow',
    worktree: '/nowhere',
    stage: 'done',
    sessions: {},
    timeline: [],
    fixRounds: 0,
    cost: 0,
    pr: 12,
  };
  const config = { deploy: { targets: [{ name: 'API', command: 'true', envs: ['production'] }] } };
  const f = await factory(
    {},
    { config, cards: { 5: card }, issues: [{ number: 5, title: 'BOOK-02: Checkout flow', labels: [] }] },
  );
  t.after(f.close);
  const go = async () => {
    const plan = await f.api('GET', '/api/deploy/plan?target=api&env=production');
    const r = await f.api('POST', '/api/deploy', { target: 'api', env: 'production', sha: plan.source, confirm: true });
    return ended(f, r.id);
  };
  const first = await go();
  merge(f, 12, 'Checkout flow', { 'orders.py': 'x' });
  const second = await go();
  await f.eventually(() => f.ghState().issues[0].labels.includes('shipped'));
  const env = (await f.api('GET', '/api/deploy')).targets[0].envs[0];
  assert.deepEqual(env.rollback.live, second.id);
  assert.equal(env.rollback.to, first.sha);
  assert.deepEqual(
    env.rollback.takesBack.map((x) => x.n),
    [5],
  );
  const say = (body) => f.api('POST', '/api/deploy/rollback', { target: 'api', env: 'production', ...body });
  assert.match((await say({ live: second.id })).error, /confirm box/);
  assert.match((await say({ live: first.id, confirm: true })).error, /runs another release now/);
  const r = await say({ live: second.id, confirm: true });
  const back = await ended(f, r.id);
  assert.equal(back.status, 'ok', back.reason);
  assert.equal(back.sha, first.sha);
  const c = (await f.api('GET', '/api/board')).cards.find((x) => x.number === 5);
  assert.equal(c.shipped, null);
  await f.eventually(() => !f.ghState().issues[0].labels.includes('shipped'));
  assert.match(f.comments(5).at(-1), /^\*\*Factory · taken back from API production\*\*/);
  // SYNC-04: merged but no longer live, said with a label; shipping it again takes the label off.
  await f.eventually(() => f.ghState().issues[0].labels.includes('rolled-back'));
  await go();
  await f.eventually(() => f.ghState().issues[0].labels.includes('shipped'));
  await f.eventually(() => !f.ghState().issues[0].labels.includes('rolled-back'));
});

test('a workflow target rolls back with its rollback inputs, and Stop cancels its run', async (t) => {
  const config = {
    deploy: {
      targets: [
        {
          name: 'Web',
          kind: 'workflow',
          workflow: 'web.yml',
          inputs: { release: '' },
          envs: ['production'],
          rollback: { inputs: { release: '{sha}' } },
        },
      ],
    },
  };
  const f = await factory({}, { config, env: { FACTORY_WORKFLOW_POLL_MS: '30' } });
  t.after(f.close);
  f.setGh((s) => {
    s.workflows = { 'web.yml': { conclusions: ['success', 'failure', 'success'] } };
  });
  const go = async () => {
    const plan = await f.api('GET', '/api/deploy/plan?target=web&env=production');
    const r = await f.api('POST', '/api/deploy', { target: 'web', env: 'production', sha: plan.source, confirm: true });
    return ended(f, r.id);
  };
  const first = await go();
  assert.equal(first.status, 'ok', first.reason);
  merge(f, 3, 'New page', { 'page.html': 'x' });
  const bad = await go();
  assert.equal(bad.status, 'failed');
  const back = await ended(f, bad.rollback);
  assert.equal(back.status, 'ok', back.reason);
  assert.deepEqual(
    f.ghState().runs.map((x) => x.inputs),
    [{ release: '' }, { release: '' }, { release: first.sha }],
  );
  // Stop: a long run is cancelled on GitHub.
  f.setGh((s) => {
    s.workflows = { 'web.yml': { polls: 1000 } };
  });
  const plan = await f.api('GET', '/api/deploy/plan?target=web&env=production');
  const r = await f.api('POST', '/api/deploy', { target: 'web', env: 'production', sha: plan.source, confirm: true });
  await f.eventually(async () => (await f.api('GET', `/api/deploy/log?id=${r.id}`)).runUrl);
  await f.api('POST', '/api/deploy/stop', { id: r.id });
  const stopped = await ended(f, r.id);
  assert.equal(stopped.status, 'stopped');
  await f.eventually(() => f.ghState().runs.at(-1).cancelled);
});

// ---------- OPS-07: the target editor ----------

test('the editor saves one target: a new one is added, an edit keeps its id, a bad field names its fix', () => {
  const list = [{ name: 'API', command: 'true', envs: ['production'] }];
  const add = putTarget(list, null, { name: 'Web', kind: 'workflow', workflow: 'web.yml', envs: ['production'] });
  assert.deepEqual(add.errors, {});
  assert.equal(add.next.length, 2);
  // A rename keeps the id its deploys and environments are filed under.
  const ren = putTarget(list, 'api', { name: 'Backend', command: 'make deploy', envs: ['production'] });
  assert.deepEqual(ren.next, [{ name: 'Backend', command: 'make deploy', envs: ['production'], id: 'api' }]);
  assert.equal(checkTargets(ren.next).targets[0].id, 'api');
  const bad = putTarget(list, null, {
    name: 'api',
    kind: 'workflow',
    workflow: 'x',
    envs: ['production', ''],
    health: { url: 'http://example.com', wait: 1 },
    rollback: { inputs: { ref: 'main' } },
  });
  assert.equal(bad.next, null);
  assert.deepEqual(bad.errors, {
    name: 'Another target has this name.',
    workflow: 'The workflow’s file name in .github/workflows, like deploy.yml.',
    'envs.1': 'Name the environment.',
    inputs:
      'With more than one environment, give the workflow an input with {sha}: later ones ship what the one before runs.',
    'health.url': 'Start the URL with https:// (http:// only for localhost).',
    'health.wait': 'From 5 to 900 seconds.',
    rollback: 'Give the rollback an input with {sha}: the release to go back to.',
  });
  assert.deepEqual(putTarget(list, 'gone', { name: 'X' }).errors, {
    '': 'That target is gone from factory.json: reload the page.',
  });
  // Production only: one environment is a whole setup, with no staging step anywhere.
  const one = checkTargets(putTarget([], null, { name: 'API', command: 'true', envs: ['production'] }).next).targets[0];
  assert.deepEqual(one.envs, ['production']);
  assert.ok(!stepsFor(one, 'production', 'abc').some((s) => /staging/i.test(s.name)));
});

test('the board saves a target to factory.json, and an error changes nothing', async (t) => {
  const f = await factory({}, { config: {} });
  t.after(f.close);
  const read = () => JSON.parse(fs.readFileSync(path.join(f.proj, 'factory.json'), 'utf8'));
  const before = read();
  const no = await f.api('POST', '/api/deploy/target', { id: null, target: { name: '', envs: [] } });
  assert.equal(no.error, 'Fix 3 fields to save.');
  assert.deepEqual(Object.keys(no.errors).sort(), ['command', 'envs', 'name']);
  assert.deepEqual(read(), before, 'nothing saved');
  const ok = await f.api('POST', '/api/deploy/target', {
    id: null,
    target: { name: 'API', kind: 'command', command: 'npm run deploy', envs: ['production'], onFail: 'stop' },
  });
  assert.deepEqual(ok, { ok: true, id: 'api' });
  assert.deepEqual(read().deploy.targets, [
    { name: 'API', kind: 'command', command: 'npm run deploy', envs: ['production'], onFail: 'stop' },
  ]);
  const view = await f.api('GET', '/api/deploy');
  assert.deepEqual(
    view.targets.map((x) => [x.id, x.envs.map((e) => e.name), x.onFail]),
    [['api', ['production'], 'stop']],
  );
  await f.api('POST', '/api/deploy/target', {
    id: 'api',
    target: { name: 'Backend', kind: 'command', command: 'npm run deploy', envs: ['production'] },
  });
  assert.equal(read().deploy.targets[0].id, 'api');
  assert.equal((await f.api('GET', '/api/deploy')).targets[0].name, 'Backend');
  const acts = (await f.api('GET', '/api/activity')).map((a) => a.text);
  assert.deepEqual(acts.slice(0, 2), ['Changed the deploy target Backend.', 'Added the deploy target API.']);
});

// ---------- OPS-09: the version each environment reports ----------

test('a version URL answer names its commit as JSON or text', () => {
  assert.equal(versionFrom('{"sha":"ABCDEF1234567"}'), 'abcdef1234567');
  assert.equal(versionFrom('{"commit":"abcdef1","built":"2026-12-10"}'), 'abcdef1');
  assert.equal(versionFrom('{"version":"1.2.3"}'), null);
  assert.equal(versionFrom('release abcdef12 built today'), 'abcdef12');
  assert.equal(versionFrom('"abcdef1"'), 'abcdef1');
  assert.equal(versionFrom('ok'), null);
  assert.deepEqual(checkTargets([{ name: 'A', command: 'x', envs: ['p'], version: { url: 'ftp://x' } }]).errors, {
    '0.version.url': 'Start the URL with https:// (http:// only for localhost).',
  });
});

test('each environment shows the version it reports and what it lacks; an unreachable URL still deploys', async (t) => {
  let says = '';
  const srv = http.createServer((q, r) => r.end(JSON.stringify({ sha: says })));
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  t.after(() => srv.close());
  const config = {
    deploy: {
      targets: [
        {
          name: 'API',
          command: 'true',
          envs: ['production'],
          version: { url: `http://127.0.0.1:${srv.address().port}/{env}` },
        },
        { name: 'Web', command: 'true', envs: ['production'], version: { url: 'http://127.0.0.1:59999/version' } },
      ],
    },
  };
  const f = await factory({}, { config, env: { FACTORY_VERSION_TTL_MS: '0' } });
  t.after(f.close);
  merge(f, 4, 'Add search', { 'search.js': 'x' });
  merge(f, 5, 'Add filters', { 'filters.js': 'x' });
  const mid = git(f.origin, 'rev-parse', 'main~1');
  // The API says it runs the commit after #4: only #5 is missing, though Factory never deployed it.
  says = mid.slice(0, 9);
  const view = (await f.api('GET', '/api/deploy')).targets;
  let api = view[0];
  const web = view[1];
  assert.equal(api.envs[0].reported.sha, mid);
  assert.equal(api.envs[0].reported.error, '');
  assert.deepEqual(
    api.envs[0].pending.map((x) => x.pr),
    [5],
  );
  assert.match(web.envs[0].reported.error, /^It didn't answer/);
  assert.equal(web.envs[0].pending, null, 'Factory has no deploy to count from yet');
  // An unreachable version URL doesn't stand in the way of a deploy.
  const plan = await f.api('GET', '/api/deploy/plan?target=web&env=production');
  const r = await f.api('POST', '/api/deploy', { target: 'web', env: 'production', sha: plan.source, confirm: true });
  assert.equal((await ended(f, r.id)).status, 'ok');
  // A commit the base branch doesn't have is named, and the count falls back to Factory's own deploys.
  says = 'fedcba9876';
  [api] = (await f.api('GET', '/api/deploy')).targets;
  assert.equal(api.envs[0].reported.sha, null);
  assert.equal(api.envs[0].reported.error, "It runs fedcba9, a commit main doesn't have.");
});

// ---------- OPS-05: the Deployer explains a failed deploy ----------

test('opening a failed deploy runs the read-only Deployer once; its answer says what failed and what to do', async (t) => {
  const said = {
    failed: 'The deploy script exited with 3.',
    cause: 'deploy.sh stops when DEPLOY_KEY is unset (deploy.sh:4).',
    next: 'Set DEPLOY_KEY in the shell that runs the board, then deploy again.',
    retry: false,
  };
  const config = {
    deploy: { targets: [{ name: 'API', command: 'echo boom; exit 3', envs: ['production'], onFail: 'stop' }] },
  };
  const f = await factory({ deployer: [said] }, { config });
  t.after(f.close);
  const plan = await f.api('GET', '/api/deploy/plan?target=api&env=production');
  const r = await f.api('POST', '/api/deploy', { target: 'api', env: 'production', sha: plan.source, confirm: true });
  // The Deploy page doesn't start it: only opening the deploy's log does (ended() reads the log, as the side does).
  await f.eventually(async () => (await f.api('GET', '/api/deploy')).recent[0]?.status === 'failed');
  assert.equal((await f.api('GET', '/api/deploy')).recent[0].explain, undefined);
  assert.equal(f.sessions().length, 0);
  assert.equal((await ended(f, r.id)).status, 'failed');
  await f.eventually(async () => (await f.api('GET', `/api/deploy/log?id=${r.id}`)).explain?.status === 'done');
  const seen = await f.api('GET', `/api/deploy/log?id=${r.id}`);
  assert.deepEqual(
    { failed: seen.explain.failed, cause: seen.explain.cause, next: seen.explain.next, retry: seen.explain.retry },
    said,
  );
  const s = f.sessions();
  assert.equal(s.length, 1, 'once per failed deploy');
  assert.equal(s[0].agent, 'deployer');
  assert.match(s[0].prompt, /Job: explain a failed deploy/);
  assert.match(s[0].prompt, /FAILED: echo boom; exit 3/);
  assert.match(s[0].prompt, /boom/);
  const acts = (await f.api('GET', '/api/activity?kind=deploy')).map((a) => a.text);
  assert.ok(
    acts.includes('The Deployer explained the failed deploy to API production: The deploy script exited with 3.'),
  );
});
