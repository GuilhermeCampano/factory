// Path-scoped checks (DLV-01, src/checks.ts): a verify or setup entry with `paths` runs only when the change touches
// them, so a PR that changes only the API runs only the API's commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checksOf, describe, forChange, fromLines, globRe, matches, scoped, toLines } from '../dist/checks.js';
import { checkSettings } from '../dist/settings.js';
import { factory } from './fakes/factory.mjs';

const WEB = { run: 'npm --prefix apps/web test', paths: ['apps/web/**', 'apps/api/openapi.json'] };
const API = { run: 'cd apps/api && uv run pytest', paths: ['apps/api/**'] };

test('globs: ** spans folders, * stays in one, ? is one character', () => {
  assert.ok(matches('apps/api/src/main.py', 'apps/api/**'));
  assert.ok(matches('apps/api', 'apps/api/**'));
  assert.ok(!matches('apps/apiary/x.py', 'apps/api/**'));
  assert.ok(matches('src/a.ts', 'src/*.ts'));
  assert.ok(!matches('src/deep/a.ts', 'src/*.ts'));
  assert.ok(matches('src/deep/a.ts', 'src/**/*.ts'));
  assert.ok(matches('src/a.ts', 'src/**/*.ts'));
  assert.ok(matches('a1.md', 'a?.md'));
  assert.ok(matches('docs/x.md', './docs/**'));
  assert.ok(!matches('README.md', 'docs/**'));
  assert.equal(globRe('a.b+c').source, '^a\\.b\\+c$');
});

test('every form the config allows reads as checks', () => {
  assert.deepEqual(checksOf('npm ci'), [{ run: 'npm ci', paths: [] }]);
  assert.deepEqual(checksOf(''), []);
  assert.deepEqual(checksOf(undefined), []);
  assert.deepEqual(checksOf(['npm test', API, { run: 'x', paths: 'no' }, 7, '  ']), [
    { run: 'npm test', paths: [] },
    API,
    { run: 'x', paths: [] },
  ]);
});

test('a change to the API alone runs only the API commands and the unscoped ones', () => {
  const checks = checksOf(['npm run lint', WEB, API]);
  const s = scoped(checks, ['apps/api/src/routes.py']);
  assert.deepEqual(
    s.run.map((c) => c.run),
    ['npm run lint', API.run],
  );
  assert.deepEqual(
    s.skipped.map((c) => c.run),
    [WEB.run],
  );
  assert.deepEqual(
    scoped(checks, ['apps/api/openapi.json']).run.map((c) => c.run),
    ['npm run lint', WEB.run, API.run],
  );
  assert.equal(
    forChange(checks, ['apps/api/src/routes.py']),
    `npm run lint\n${API.run}\n\nNot run, the change touches none of their paths: \`${WEB.run}\` (apps/web/**, apps/api/openapi.json)`,
  );
  assert.equal(
    describe(checks),
    `npm run lint\n${WEB.run}   (only when the change touches apps/web/**, apps/api/openapi.json)\n${API.run}   (only when the change touches apps/api/**)`,
  );
});

test('the board edits checks one per line, a scoped one as [paths] command', () => {
  const lines = toLines(checksOf(['npm run lint', API]));
  assert.deepEqual(lines, ['npm run lint', '[apps/api/**] cd apps/api && uv run pytest']);
  assert.deepEqual(fromLines(lines), ['npm run lint', API]);
  assert.deepEqual(fromLines(['[ -f x ] && make', '  ', '[a/**, b/*] go test']), [
    '[ -f x ] && make',
    { run: 'go test', paths: ['a/**', 'b/*'] },
  ]);
  const d = Object.fromEntries(
    ['planner', 'builder', 'reviewer', 'verifier'].map((n) => [n, { model: 'opus', effort: 'high' }]),
  );
  const base = { repo: 'me/app', base: 'main', setup: 'npm ci', verify: ['npm test'] };
  let r = checkSettings(base, { verify: lines, setup: ['npm ci', '[apps/api/**] uv sync'] }, d);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.next.verify, ['npm run lint', API]);
  assert.deepEqual(r.next.setup, ['npm ci', { run: 'uv sync', paths: ['apps/api/**'] }]);
  r = checkSettings(base, { setup: ['npm ci'] }, d);
  assert.equal(r.next.setup, 'npm ci', 'one unscoped setup command stays a string');
  assert.deepEqual(r.changed, []);
});

test('the pipeline runs scoped setup for the plan, and gives the Verifier only the checks the change needs', async (t) => {
  const f = await factory(
    {
      planner: [{ status: 'ready', summary: 'Fix the API route.', impact: 'low', codeMap: ['api/routes.py'] }],
      builder: [
        {
          status: 'built',
          summary: 'Built it.',
          pr: 7,
          run: ['mkdir -p api && echo x > api/routes.py && git add -A && git commit -qm api'],
        },
      ],
      reviewer: [{ status: 'clean', summary: 'No blockers.' }],
      verifier: [
        {
          status: 'pass',
          summary: 'Every case passed.',
          evidence: 'H1 passed.',
          cases: [{ id: 'H1', kind: 'happy', text: 'route', result: 'pass' }],
        },
      ],
    },
    {
      config: {
        setup: [
          'touch .setup-always',
          { run: 'touch .setup-api', paths: ['api/**'] },
          { run: 'touch .setup-web', paths: ['web/**'] },
        ],
        verify: ['npm test', { run: 'api-test', paths: ['api/**'] }, { run: 'web-test', paths: ['web/**'] }],
      },
    },
  );
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  const wt = JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).cards[1].worktree;
  assert.ok(fs.existsSync(path.join(wt, '.setup-always')));
  assert.ok(fs.existsSync(path.join(wt, '.setup-api')), 'the code map names api/: its setup ran before the build');
  assert.ok(!fs.existsSync(path.join(wt, '.setup-web')));
  const [, builder, , verifier] = f.sessions();
  assert.match(builder.prompt, /npm test\napi-test {3}\(only when the change touches api\/\*\*\)\nweb-test/);
  assert.match(
    verifier.prompt,
    /Verify commands:\nnpm test\napi-test\n\nNot run, the change touches none of their paths: `web-test` \(web\/\*\*\)/,
  );
  assert.equal(c.stage, 'merge');
});
