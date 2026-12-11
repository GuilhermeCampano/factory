// `factory validate` (FMT-03): run as a target repo's CI would, on a folder of artifacts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const bin = path.join(import.meta.dirname, '../dist/server.js');
const example = (kind) => {
  const md = fs.readFileSync(path.join(import.meta.dirname, `../docs/format/${kind}.md`), 'utf8');
  return /^## Example\s*\n+(`{3,})(?:markdown|json)\n([\s\S]*?)\n\1$/m.exec(md)[2] + '\n';
};

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-validate-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const run = (root, args = [], env = {}) => {
  const r = spawnSync(process.execPath, [bin, 'validate', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: '', ...env },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

const good = () => ({
  'docs/specs/issue-21-payout-schedule.md': example('spec'),
  'docs/epics/pay.md': example('epic'),
  'docs/epics/pay/forge.md': example('forge'),
  'docs/product/PRD.md': example('prd'),
  'docs/deferred/DW-7.md': example('deferred'),
  '.factory/evidence/21/evidence.json': example('evidence'),
  'docs/notes.md': '# not an artifact: never looked at\n',
});

test('a repo whose artifacts are right exits 0 and says how many it checked', () => {
  const r = run(repo(good()));
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, '');
  assert.equal(r.err, 'factory validate: 6 files, all right');
});

test('a broken spec exits 1, naming the file, line and rule', () => {
  const files = good();
  const spec = 'docs/specs/issue-21-payout-schedule.md';
  files[spec] = files[spec].replace('status: done', 'status: shipped').replace('[nit]', '[minor]');
  const root = repo(files);
  const r = run(root);
  assert.equal(r.code, 1);
  const lines = r.out.split('\n');
  const at = (needle) => files[spec].split('\n').findIndex((l) => l.includes(needle)) + 1;
  assert.equal(lines.length, 2);
  assert.match(
    lines[0],
    new RegExp(`^${spec}:${at('status: shipped')}: spec#/properties/status/enum: \`status\` must be one of: planned,`),
  );
  assert.match(lines[1], new RegExp(`^${spec}:${at('[minor]')}: spec-log#/\\$defs/finding/properties/bucket/enum: `));
  assert.equal(r.err, 'factory validate: 6 files, 2 problems in 1');

  // On GitHub Actions, each problem is also an annotation.
  const gha = run(root, [], { GITHUB_ACTIONS: 'true' });
  assert.ok(
    gha.out
      .split('\n')
      .includes(
        `::error file=${spec},line=${at('status: shipped')},title=spec#/properties/status/enum::\`status\` must be one of: planned, building, in-review, verifying, done, stopped`,
      ),
  );

  // --json: every file checked, with its kind.
  const json = JSON.parse(run(root, ['--json']).out);
  assert.equal(json.length, 6);
  assert.equal(json.find((x) => x.file === spec).problems.length, 2);
  assert.equal(json.find((x) => x.file === 'docs/epics/pay.md').kind, 'epic');
});

test('paths narrow the check; a folder takes its Markdown and evidence files', () => {
  const files = good();
  files['docs/epics/pay.md'] = files['docs/epics/pay.md'].replace('code: PAY', 'code: pay');
  const root = repo(files);
  assert.equal(run(root, ['docs/specs']).code, 0);
  const r = run(root, ['docs/epics/pay.md']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^docs\/epics\/pay\.md:\d+: common#\/\$defs\/epicCode\/pattern: /);
  assert.equal(run(root, ['docs/nowhere']).code, 2);
  assert.equal(run(root, ['--strict']).code, 2);
  assert.match(run(root, ['--help']).out, /^Usage: factory validate/);
});

test('a deferred-work item must be named after its id', () => {
  const r = run(repo({ 'docs/deferred/DW-8.md': example('deferred') }));
  assert.equal(r.code, 1);
  assert.equal(r.out, 'docs/deferred/DW-8.md:1: format/deferred-file: the file of DW-7 must be named DW-7.md');
});

test('a file from before v1 is named for migration, or skipped with --skip-old', () => {
  const files = { ...good(), 'docs/specs/issue-3-old.md': '# Old (#3)\n\nImpact: low. Copy only.\n' };
  const root = repo(files);
  const r = run(root);
  assert.equal(r.code, 1);
  assert.match(r.out, /^docs\/specs\/issue-3-old\.md:1: format\/frontmatter: no frontmatter/);
  const skipped = run(root, ['--skip-old']);
  assert.equal(skipped.code, 0);
  assert.equal(skipped.err, 'factory validate: 6 files, all right');
  // A file that has frontmatter but no `format` is named with the kind its place says it is.
  const noFormat = repo({ 'docs/specs/issue-4-x.md': '---\ntitle: x\n---\n# x\n' });
  assert.match(run(noFormat).out, /migrate it to factory\/spec@1/);
});

test('product docs are found where factory.json puts them', () => {
  const root = repo({
    'factory.json': JSON.stringify({ repo: 'me/app', prd: 'docs/PRD.md' }),
    'docs/PRD.md': example('prd').replace('status: current', 'status: final'),
  });
  const r = run(root);
  assert.equal(r.code, 1);
  assert.match(r.out, /^docs\/PRD\.md:\d+: common#\/\$defs\/productStatus\/enum: /);
  const empty = repo({});
  assert.equal(run(empty).err, 'factory validate: no artifacts found');
  assert.deepEqual(fs.readdirSync(empty), [], 'validate sets nothing up: no factory.json, no .factory');
});

test('factory.json is checked against its schema, with the line of the field', () => {
  const config = {
    repo: 'me/app',
    verify: ['npm test'],
    deploy: { targets: [{ name: 'Web', kind: 'workflow', workflow: 'web.yml', envs: [] }] },
    colour: 'blue',
  };
  const root = repo({ ...good(), 'factory.json': JSON.stringify(config, null, 2) + '\n' });
  const r = run(root);
  assert.equal(r.code, 1);
  const lines = JSON.stringify(config, null, 2).split('\n');
  const at = (key) => lines.findIndex((l) => l.includes(`"${key}"`)) + 1;
  assert.match(r.out, new RegExp(`^factory\\.json:${at('colour')}: config/schema: unknown field “colour”$`, 'm'));
  assert.match(
    r.out,
    new RegExp(
      `^factory\\.json:${at('envs')}: config/schema: deploy\\.targets\\.0\\.envs: must NOT have fewer than 1 items$`,
      'm',
    ),
  );
  assert.equal(r.err.split('\n').at(-1), 'factory validate: 7 files, 2 problems in 1');
  const gh = run(root, [], { GITHUB_ACTIONS: 'true' });
  assert.match(gh.out, new RegExp(`^::error file=factory\\.json,line=${at('colour')},title=config/schema::`, 'm'));
});

test('a right factory.json counts as a file checked; one that is not JSON says so', () => {
  const ok = repo({ ...good(), 'factory.json': JSON.stringify({ repo: 'me/app', base: 'main' }) });
  assert.equal(run(ok).err.split('\n').at(-1), 'factory validate: 7 files, all right');
  const broken = repo({ 'factory.json': '{ "repo": "me/app", }' });
  const r = run(broken);
  assert.equal(r.code, 1);
  assert.match(r.out, /^factory\.json:1: config\/json: /);
});

test('factory.json is checked when named, and never taken in by a folder', () => {
  const root = repo({ ...good(), 'factory.json': '{ "nope": 1 }' });
  assert.equal(run(root, ['docs/specs']).code, 0);
  const named = run(root, ['factory.json']);
  assert.equal(named.code, 1);
  assert.match(named.out, /^factory\.json:1: config\/schema: unknown field “nope”$/m);
  assert.equal(named.err, 'factory validate: 1 file, 1 problem in 1');
});

test('factory --help prints the usage and touches nothing', () => {
  const root = repo({});
  for (const flag of ['--help', '-h']) {
    const r = spawnSync(process.execPath, [bin, flag], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Usage: factory \[repo path\]/);
    assert.match(r.stdout, /factory validate \[path \.\.\.\]/);
  }
  assert.deepEqual(fs.readdirSync(root), []);
});

test("with no path, files git ignores are left out: a run's own .factory/evidence is not the repo's", () => {
  const files = good();
  files['.factory/evidence/22/evidence.json'] = '{"not": "evidence"}\n';
  files['.gitignore'] = '.factory/\n';
  const root = repo(files);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  const r = run(root);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.err, 'factory validate: 5 files, all right');
  // Named, it is still checked.
  assert.equal(run(root, ['.factory/evidence/22']).code, 1);
});
