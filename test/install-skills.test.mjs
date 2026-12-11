// `factory skills`: the factory's plugin copied into a repo's .claude/skills/factory/, so a person's own Claude Code
// session there has /factory:idea, /factory:status and the rest at the pinned version, and `factory validate` keeps
// the copy in step with the pin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { PLUGIN_DIR, SKILLS_DIR, installSkills, skillsCli, skillsDrift } from '../dist/skills.js';

const factory = path.join(import.meta.dirname, '..');
const server = path.join(factory, 'dist/server.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'factory-skills-'));
const tree = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();
const run = (cwd, args, env = {}) => {
  const r = spawnSync(process.execPath, [server, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: '', ...env },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

test('copies every file of the plugin, with a README, and makes bin/ executable', () => {
  const root = tmp();
  assert.equal(installSkills(root), 'installed');
  const dir = path.join(root, SKILLS_DIR);
  assert.deepEqual(tree(dir), [...tree(PLUGIN_DIR), 'README.md'].sort());
  assert.ok(tree(dir).includes(path.join('skills', 'status', 'SKILL.md')));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin/plugin.json'), 'utf8')).name,
    'factory',
    'the skills are /factory:…',
  );
  assert.ok(fs.statSync(path.join(dir, 'bin/factory')).mode & 0o111, 'bin/factory is executable');
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /factory skills/);
  assert.equal(skillsDrift(root), null);
});

test('is idempotent: a current copy is left alone, files and times untouched', () => {
  const root = tmp();
  installSkills(root);
  const file = path.join(root, SKILLS_DIR, 'skills/idea/SKILL.md');
  const before = fs.statSync(file).mtimeMs;
  assert.equal(installSkills(root), 'unchanged');
  assert.equal(fs.statSync(file).mtimeMs, before);
  const r = skillsCli([], root);
  assert.equal(r.code, 0);
  assert.match(r.out[0], /already matches/);
});

test('replaces an older copy: changed, missing and extra files', () => {
  const root = tmp();
  installSkills(root);
  const dir = path.join(root, SKILLS_DIR);
  fs.appendFileSync(path.join(dir, 'skills/status/SKILL.md'), '\nold\n');
  fs.rmSync(path.join(dir, 'skills/review/reviewers/blind.md'));
  fs.mkdirSync(path.join(dir, 'skills/next'));
  fs.writeFileSync(path.join(dir, 'skills/next/SKILL.md'), 'a skill the pinned factory dropped');
  assert.deepEqual(skillsDrift(root), {
    missing: ['skills/review/reviewers/blind.md'],
    changed: ['skills/status/SKILL.md'],
    extra: ['skills/next/SKILL.md'],
  });
  assert.equal(installSkills(root), 'updated');
  assert.equal(skillsDrift(root), null);
  assert.ok(!fs.existsSync(path.join(dir, 'skills/next')), 'a dropped skill goes');
  assert.deepEqual(
    fs.readdirSync(path.join(root, '.claude/skills')),
    ['factory'],
    'no temporary folder is left beside it',
  );
});

test('leaves the repo’s other skills alone', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.claude/skills/mine'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/skills/mine/SKILL.md'), 'mine');
  installSkills(root);
  installSkills(root);
  assert.equal(fs.readFileSync(path.join(root, '.claude/skills/mine/SKILL.md'), 'utf8'), 'mine');
});

test('`factory skills --check` says whether the copy is the pinned one', () => {
  const root = tmp();
  let r = run(root, ['skills', '--check']);
  assert.equal(r.code, 1);
  assert.match(r.err, /not there: run `factory skills`/);
  r = run(root, ['skills']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Copied the factory's skills to \.claude\/skills\/factory\/: commit it/);
  assert.equal(run(root, ['skills', '--check']).code, 0);
  fs.appendFileSync(path.join(root, SKILLS_DIR, 'skills/idea/SKILL.md'), 'edited by hand\n');
  r = run(root, ['skills', '--check']);
  assert.equal(r.code, 1);
  assert.match(r.err, /skills\/idea\/SKILL\.md changed\): run `factory skills` and commit it/);
  assert.equal(run(root, ['skills', '--bogus']).code, 2);
});

test('`factory validate` fails while the copy is not the pinned factory’s, and notes a repo without one', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'factory.json'), JSON.stringify({ repo: 'o/r' }));
  let r = run(root, ['validate']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.err, /\.claude\/skills\/factory is not there: run `factory skills`/);
  installSkills(root);
  r = run(root, ['validate']);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.err, /skills/);
  fs.writeFileSync(path.join(root, SKILLS_DIR, 'skills/plan/SKILL.md'), 'an older plan skill\n');
  r = run(root, ['validate'], { GITHUB_ACTIONS: 'true' });
  assert.equal(r.code, 1);
  assert.match(r.out, /^\.claude\/skills\/factory:1: skills\/pinned: .*skills\/plan\/SKILL\.md changed/m);
  assert.match(r.out, /::error file=\.claude\/skills\/factory,line=1,title=skills\/pinned::/);
  // Named files are checked alone, as before.
  assert.equal(run(root, ['validate', 'factory.json']).code, 0);
});

test('the plugin’s bin/factory runs the factory it ships in, then the repo’s own', () => {
  // In the factory package (the board's agents): the package's dist/server.js.
  const own = spawnSync(path.join(PLUGIN_DIR, 'bin/factory'), ['--version'], { encoding: 'utf8' });
  assert.equal(own.status, 0, own.stderr);
  assert.equal(own.stdout.trim(), JSON.parse(fs.readFileSync(path.join(factory, 'package.json'), 'utf8')).version);
  // Copied into a repo: the repo's scripts/factory.sh, found from any folder in it.
  const root = tmp();
  execFileSync('git', ['init', '-q'], { cwd: root });
  installSkills(root);
  const shim = path.join(root, SKILLS_DIR, 'bin/factory');
  const none = spawnSync(shim, ['--version'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, FACTORY_BIN: '' },
  });
  assert.equal(none.status, 127);
  assert.match(none.stderr, /factory: not installed/);
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts/factory.sh'), '#!/bin/sh\necho "pinned $*"\n', { mode: 0o755 });
  fs.mkdirSync(path.join(root, 'apps/web'), { recursive: true });
  const pinned = spawnSync(shim, ['format', 'spec'], {
    cwd: path.join(root, 'apps/web'),
    encoding: 'utf8',
    env: { ...process.env, FACTORY_BIN: '' },
  });
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(pinned.stdout.trim(), 'pinned format spec');
  // FACTORY_BIN wins, as in scripts/factory.sh.
  const local = spawnSync(shim, ['--version'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, FACTORY_BIN: server },
  });
  assert.equal(local.status, 0, local.stderr);
});

test('the repo is a marketplace listing the plugin, under the plugin’s own name', () => {
  const market = JSON.parse(fs.readFileSync(path.join(factory, '.claude-plugin/marketplace.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name, 'entry name and manifest name agree');
  assert.equal(market.plugins[0].source, './plugin');
  assert.ok(market.owner?.name);
  assert.ok(!['factory', 'inline', 'skills-dir', 'synced'].includes(market.name));
});

test('the package ships the plugin with its bin/', () => {
  const files = JSON.parse(fs.readFileSync(path.join(factory, 'package.json'), 'utf8')).files;
  assert.ok(files.includes('plugin'));
  assert.ok(fs.statSync(path.join(PLUGIN_DIR, 'bin/factory')).mode & 0o111);
});
