// The factory's own skills (plugin/skills/): each has its name and a description, and `factory idea` conducts one skill
// per step, each of which reads the format it writes through `factory format`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = 'plugin/skills';
const skills = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'SKILL.md')));
const read = (name) => fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8');

test('every skill names itself and says when to use it', () => {
  for (const s of skills) {
    const fm = /^---\n([\s\S]*?)\n---/.exec(read(s))?.[1] ?? '';
    assert.match(fm, new RegExp(`^name: ${s}$`, 'm'), s);
    assert.match(fm, /^description: .{40,}/m, s);
  }
});

test('idea conducts one skill per step, in order, and each exists', () => {
  const table = read('idea').split('## The steps')[1].split('\n## ')[0];
  const rows = table.split('\n').filter((l) => /^\| [A-Z]/.test(l) && !l.startsWith('| Step'));
  assert.deepEqual(
    rows.map((l) => l.split('|')[1].trim()),
    ['Forge', 'PRD', 'UX', 'Mockups', 'Architecture', 'Stories', 'Hand-off', 'Retro'],
  );
  for (const l of rows) {
    const skill = /`factory:([a-z-]+)`/.exec(l)?.[1];
    assert.ok(skill && skills.includes(skill), `${l} names a skill that exists`);
  }
});

test('each step that writes an artifact reads its format first, and the formats print', () => {
  const kinds = { forge: ['forge'], prd: ['prd'], ux: ['design', 'experience'], architecture: ['architecture'] };
  for (const [s, ks] of Object.entries(kinds))
    for (const k of ks) assert.ok(read(s).includes(`factory format ${k}`), `${s} reads ${k}`);
  for (const k of ['epic', 'forge', 'prd', 'design', 'experience', 'architecture']) {
    const r = spawnSync('node', ['dist/server.js', 'format', k], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, new RegExp(`factory/${k}@1`));
  }
  assert.equal(spawnSync('node', ['dist/server.js', 'format', 'nope']).status, 2);
});

test('the hand-off waits for the readiness check, and the review lenses run before the owner reads', () => {
  assert.match(read('handoff'), /factory ready <slug>/);
  assert.match(read('idea'), /factory ready <slug>/);
  assert.match(read('idea'), /adversarial/);
  assert.match(read('idea'), /prose/);
  assert.match(read('idea'), /--step <step>/);
  assert.match(read('idea'), /stale/);
});

test('a change mid-epic goes through factory:change, which reads factory impact and asks the owner once', () => {
  assert.match(read('idea'), /--change "<what>"[\s\S]*factory:change/);
  assert.match(read('change'), /factory impact <slug>/);
  assert.match(read('change'), /Ask once/);
  assert.match(read('change'), /Spec changed: D<n>/);
  assert.match(read('change'), /factory:change/);
});

test('the status report reads the live board first, says when it is not live, and leads with what needs the owner', () => {
  const s = read('status');
  assert.match(s, /\/api\/board/);
  assert.match(s, /gh issue list --label factory/);
  assert.match(s, /last known state/);
  assert.match(s, /Needs you/);
  for (const phase of ['Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done today', 'Inbox, next 3'])
    assert.ok(s.includes(`**${phase}**`) || s.includes(`\n${phase}\n`), phase);
});

test('#233 the Builder writes e2e rows as journeys and runs only the e2e specs it touched', () => {
  const build = read('build');
  assert.doesNotMatch(build, /Never run e2e/);
  assert.match(build, /`unit`, `component` or `e2e` is a test you write/);
  assert.match(build, /Run only the e2e specs you added or changed/);
  assert.match(build, /Never run the whole e2e suite/);
  assert.match(read('plan'), /the Builder writes `unit`, `component` and `e2e` tests/);
});
