// Mechanical conflicts (src/conflicts.ts, src/mergebase.ts, ADR 0009): a conflict in a file a `conflicts` rule covers
// is settled by the rule with no agent; any other conflict is the Builder's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { commandsFor, conflictItem, ruleFor, rulesOf, settle, settledLine } from '../dist/conflicts.js';
import { factory } from './fakes/factory.mjs';

test('only well-formed rules are kept', () => {
  assert.deepEqual(
    rulesOf([
      { paths: ['a/**'], take: 'base', run: ' regen {files} ' },
      { paths: [], take: 'base' },
      { paths: ['b'], take: 'mine' },
      'x',
    ]),
    [{ paths: ['a/**'], take: 'base', run: 'regen {files}' }],
  );
  assert.deepEqual(rulesOf(undefined), []);
});

test('the first matching rule settles a file; the rest are left for the Builder', () => {
  const rules = rulesOf([
    { paths: ['web/e2e/**/*-snapshots/*.png'], take: 'base', run: 'regen {files}' },
    { paths: ['CHANGELOG.md'], take: 'both' },
  ]);
  assert.equal(ruleFor('web/e2e/a.spec.ts-snapshots/home.png', rules).take, 'base');
  const s = settle(['CHANGELOG.md', 'web/src/App.tsx', 'web/e2e/x-snapshots/a b.png'], rules);
  assert.deepEqual(s.left, ['web/src/App.tsx']);
  assert.deepEqual(
    s.settled.map((x) => x.file),
    ['CHANGELOG.md', 'web/e2e/x-snapshots/a b.png'],
  );
  assert.deepEqual(commandsFor(s.settled), ["regen 'web/e2e/x-snapshots/a b.png'"]);
  assert.equal(
    settledLine('main', s.settled),
    "Merged main and settled its conflicts by rule: kept both sides in `CHANGELOG.md`; took main's `web/e2e/x-snapshots/a b.png`.",
  );
  assert.match(conflictItem('main', ['web/src/App.tsx']), /conflicts with main in `web\/src\/App\.tsx`/);
});

const plan = { status: 'ready', summary: 'Sort.', impact: 'low' };
const built = { status: 'built', summary: 'Built.', pr: 7 };
const clean = { status: 'clean', summary: 'Clean.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};
// Pushes a commit to main from another clone.
function mainMoves(f, file, text) {
  const other = path.join(path.dirname(f.origin), `other-${Date.now()}`);
  execFileSync('git', ['clone', '-q', f.origin, other]);
  const git = (...a) => execFileSync('git', a, { cwd: other });
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  fs.mkdirSync(path.dirname(path.join(other, file)), { recursive: true });
  fs.writeFileSync(path.join(other, file), text);
  git('add', '.');
  git('commit', '-q', '-m', 'main moved');
  git('push', '-q', 'origin', 'main');
}

test('Gate B: a conflict only in files a rule covers is settled by the rule, with no Builder', async (t) => {
  const f = await factory(
    { planner: [plan], builder: [built], reviewer: [clean], verifier: [pass] },
    { config: { maxFixRounds: 0, conflicts: [{ paths: ['docs/specs/**'], take: 'branch' }] } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  mainMoves(f, 'docs/specs/issue-1-sort-the-list.md', '# Another spec on main\n');
  f.setGh((s) => (s.prs[7].mergeable = 'CONFLICTING'));
  await f.api('POST', '/api/auto', { on: true });
  await f.eventually(
    async () =>
      (await f.api('GET', '/api/activity')).some((e) =>
        /settled its conflicts by rule: kept the branch's `docs\/specs\/issue-1-sort-the-list\.md`/.test(e.text),
      ),
    20000,
  );
  await f.api('POST', '/api/auto', { on: false });
  assert.equal(f.sessions().filter((s) => s.agent === 'builder').length, 1, 'only the first build');
  const branch = (await f.card()).branch;
  const spec = execFileSync('git', ['show', `${branch}:docs/specs/issue-1-sort-the-list.md`], {
    cwd: f.origin,
  }).toString();
  assert.doesNotMatch(spec, /Another spec on main/, "the branch's spec was kept");
});

test('Gate A merges a moved base first; a conflict no rule covers goes to the Builder with its files', async (t) => {
  // While the Builder builds, main changes the same line of README.md: a real conflict, which no rule covers.
  const mainMoves =
    'd=$(mktemp -d) && git clone -q "$(git remote get-url origin)" "$d/o" && cd "$d/o" && git config user.email t@t && git config user.name t && echo main > README.md && git commit -qam main && git push -q origin main';
  const f = await factory(
    {
      planner: [plan],
      builder: [
        { ...built, run: [`echo branch > README.md && git commit -qam branch && (${mainMoves})`] },
        { status: 'fixed', summary: 'Resolved.', run: ['git merge -q -X ours origin/main -m merge --no-verify'] },
      ],
      reviewer: [clean],
      verifier: [pass],
    },
    { config: { gate: { checks: ['true'] } } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const fix = f.sessions().filter((s) => s.agent === 'builder')[1];
  assert.match(fix.prompt, /The branch conflicts with main in `README\.md`/);
  assert.ok(
    (await f.api('GET', '/api/activity')).some((e) =>
      /Gate A: main conflicts with the branch in 1 file no rule settles/.test(e.text),
    ),
  );
});
