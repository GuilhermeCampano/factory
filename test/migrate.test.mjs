// `factory migrate` (FMT-06): files from before v1 are rewritten to v1 and validate, with a dry-run diff first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { migrateSpec, migrateEvidence } from '../dist/migrate.js';
import { checkText } from '../dist/format.js';

const bin = path.join(import.meta.dirname, '../dist/server.js');
const golden = (f) => fs.readFileSync(path.join(import.meta.dirname, 'golden/spec', f), 'utf8');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-migrate-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(root, 'README.md'), '# app\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'init');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  git(root, 'add', '.');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'old files');
  return root;
}
const run = (root, cmd, args = []) => {
  const r = spawnSync(process.execPath, [bin, cmd, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: '' },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

const OLD_SPEC = 'docs/specs/issue-2-settings-in-one-list.md';
const OLD_EVIDENCE = '.factory/evidence/2/evidence.json';
const oldEvidence = JSON.stringify({
  number: 2,
  title: 'Settings in one list',
  pr: 9,
  spec: OLD_SPEC,
  at: '2026-12-01T10:00:00.000Z',
  round: 0,
  status: 'pass',
  summary: 'One list.',
  cases: [
    { id: 'H1', kind: 'happy', text: 'one list', result: 'pass', proof: 'seen' },
    { id: 'A1', kind: 'edge', text: 'screen reader', result: 'manual' },
  ],
  found: [],
  ran: ['npm test'],
  code: [{ file: 'src/settings.ts', why: 'H1', snippet: 'merge()' }],
});

test('an old spec becomes v1: impact from its Impact line, issue from its title, and it validates', () => {
  const out = migrateSpec(golden('legacy.md'), {
    file: OLD_SPEC,
    baseline: 'abc1234',
    status: 'done',
    today: '2026-12-10',
  });
  assert.deepEqual(checkText(out).problems, []);
  assert.equal(
    out.split('---\n')[1],
    [
      'format: factory/spec@1',
      "issue: '#2'",
      'title: Settings in one list',
      'impact: medium',
      'impact_reason: Users see it on every visit.',
      'status: done',
      "baseline: 'abc1234'",
      'review_round: 0',
      'updated: 2026-12-10',
      '',
    ].join('\n'),
  );
  assert.ok(!/^Impact:/m.test(out), 'the Impact line moved into the frontmatter');
  assert.match(out, /^# Settings in one list \(#2\)\n\n## Why\n/m);
  // A code in the title becomes the story code and its epic; awkward text is quoted.
  const coded = migrateSpec('# PAY-03: Pay out: weekly (#21)\n\n## Why\nx\n', {
    file: 'docs/specs/issue-21-x.md',
    baseline: 'abc1234',
    status: 'planned',
    today: '2026-12-10',
  });
  assert.match(
    coded,
    /^code: PAY-03\nepic: PAY\nissue: '#21'\ntitle: 'Pay out: weekly'\nimpact: medium\nimpact_reason: Not recorded before v1\.$/m,
  );
  assert.deepEqual(checkText(coded).problems, []);
  assert.equal(migrateSpec(golden('v1.md'), { file: 'x', baseline: 'a', status: 'done', today: '' }), null);
});

test('old evidence becomes v1: format and score added, excerpts renamed, missing checks marked manual', () => {
  const e = JSON.parse(migrateEvidence(oldEvidence));
  assert.equal(e.format, 'factory/evidence@1');
  assert.deepEqual(e.score, { pass: 1, partial: 0, forYou: 1, fail: 0, total: 2 });
  assert.deepEqual(e.excerpts, [{ file: 'src/settings.ts', why: 'H1', snippet: 'merge()' }]);
  assert.ok(!('code' in e));
  assert.deepEqual(e.cases[1], {
    id: 'A1',
    kind: 'edge',
    text: 'screen reader',
    result: 'manual',
    check: 'manual',
    proof: 'not recorded before v1',
  });
  assert.deepEqual(checkText(JSON.stringify(e, null, 2), { json: true }).problems, []);
  assert.equal(migrateEvidence(JSON.stringify(e)), null);
});

test('the dry run prints a diff and changes nothing; --write rewrites, and validate then passes', () => {
  const root = repo({
    [OLD_SPEC]: golden('legacy.md'),
    [OLD_EVIDENCE]: oldEvidence,
    'docs/epics/pay.md': '# Payments\n\nIdea: get paid.\n',
  });
  const before = fs.readFileSync(path.join(root, OLD_SPEC), 'utf8');
  assert.equal(run(root, 'validate').code, 1);

  const dry = run(root, 'migrate');
  assert.equal(dry.code, 1, 'the old epic needs a hand rewrite');
  assert.match(dry.out, new RegExp(`^--- a/${OLD_SPEC}\n\\+\\+\\+ b/${OLD_SPEC}\n@@`, 'm'));
  assert.match(dry.out, /^\+format: factory\/spec@1$/m);
  assert.match(dry.out, /^-Impact: Medium\. Users see it on every visit\.$/m);
  assert.match(dry.out, /^\+baseline: '[0-9a-f]{7,}'$/m);
  assert.match(dry.err, /docs\/epics\/pay\.md: no migration for this file \(epic\): rewrite it by hand/);
  assert.match(dry.err, /2 files to rewrite, 1 to rewrite by hand\. Run again with --write to apply\./);
  assert.equal(fs.readFileSync(path.join(root, OLD_SPEC), 'utf8'), before, 'a dry run writes nothing');

  // The baseline is the commit before the one that added the spec.
  const base = git(root, 'rev-parse', '--short', 'HEAD^');
  const written = run(root, 'migrate', ['--write', OLD_SPEC, OLD_EVIDENCE]);
  assert.equal(written.code, 0, written.err);
  assert.match(written.err, /2 files rewritten$/);
  assert.match(fs.readFileSync(path.join(root, OLD_SPEC), 'utf8'), new RegExp(`^baseline: '${base}'$`, 'm'));
  assert.equal(run(root, 'validate', [OLD_SPEC, OLD_EVIDENCE]).code, 0);
  assert.equal(run(root, 'migrate', [OLD_SPEC]).err, 'factory migrate: nothing to migrate');
});

test('bad usage exits 2', () => {
  const root = repo({});
  assert.equal(run(root, 'migrate', ['--status', 'shipped']).code, 2);
  assert.equal(run(root, 'migrate', ['--force']).code, 2);
  assert.equal(run(root, 'migrate', ['docs/none.md']).code, 2);
  assert.match(run(root, 'migrate', ['--help']).out, /^Usage: factory migrate/);
});
