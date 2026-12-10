// Deploys (OPS-02): targets in factory.json run a command or a GitHub workflow per environment, only when the owner
// presses Deploy and confirms what ships. Environments are optional: a target with only production asks every time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkTargets, migrationsIn, parseLog, refusal, stepsFor } from '../dist/deploy.js';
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
