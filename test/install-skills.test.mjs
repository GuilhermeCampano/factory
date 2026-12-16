// `factory skills`: a repo's .claude/settings.json loads the factory's plugin from the factory repo (a Claude Code
// marketplace) at the commit the repo pins, so a person's own Claude Code session has /factory:idea, /factory:status
// and the rest; `factory validate` keeps the two commits in step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  MARKETPLACE,
  PLUGIN_ID,
  installSkills,
  installedCommit,
  pluginsFile,
  skillsCli,
  staleNote,
  wireSettings,
} from '../dist/skills.js';

const factory = path.join(import.meta.dirname, '..');
const server = path.join(factory, 'dist/server.js');
const PLUGIN_DIR = path.join(factory, 'plugin');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const repo = (files = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-skills-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
};
const settings = (root) => JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
const run = (cwd, args, env = {}) => {
  const r = spawnSync(process.execPath, [server, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: '', ...env },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

test('wires the factory repo, at the pinned commit, as a marketplace and turns its plugin on', () => {
  const root = repo({ '.factory-version': `${A}\n` });
  const r = skillsCli([], root);
  assert.equal(r.code, 0, r.err.join('\n'));
  assert.match(r.out[0], /loads the factory's skills from GuilhermeCampano\/factory at aaaaaaa: commit it/);
  assert.deepEqual(settings(root), {
    extraKnownMarketplaces: {
      'software-factory': { source: { source: 'github', repo: 'GuilhermeCampano/factory', ref: A } },
    },
    enabledPlugins: { 'factory@software-factory': true },
  });
});

test('keeps every other setting, marketplace and plugin', () => {
  const before = {
    permissions: { allow: ['Bash(npm test)'] },
    extraKnownMarketplaces: { other: { source: { source: 'github', repo: 'o/other' } } },
    enabledPlugins: { 'x@other': true },
  };
  const after = wireSettings(before, A);
  assert.deepEqual(after.permissions, before.permissions);
  assert.deepEqual(Object.keys(after.extraKnownMarketplaces), ['other', MARKETPLACE]);
  assert.deepEqual(after.enabledPlugins, { 'x@other': true, [PLUGIN_ID]: true });
});

test('is idempotent: settings already right are not rewritten', () => {
  const root = repo({ '.factory-version': A });
  installSkills(root, A);
  const file = path.join(root, '.claude/settings.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n$/, '\n\n')); // the owner's own formatting
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(installSkills(root, A), 'unchanged');
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.match(skillsCli([], root).out[0], /already loads/);
});

test('a pin bump moves the ref; --ref serves a repo without .factory-version', () => {
  const root = repo({ '.factory-version': A });
  installSkills(root, A);
  fs.writeFileSync(path.join(root, '.factory-version'), B);
  const r = skillsCli([], root);
  assert.match(r.out[0], /at bbbbbbb: commit it\. Claude Code fetches that commit/);
  assert.equal(settings(root).extraKnownMarketplaces[MARKETPLACE].source.ref, B);
  const bare = repo();
  assert.equal(skillsCli([], bare).code, 2, 'no pin and no --ref');
  assert.equal(skillsCli(['--ref', A], bare).code, 0);
  assert.equal(settings(bare).extraKnownMarketplaces[MARKETPLACE].source.ref, A);
  assert.equal(skillsCli(['--ref', 'main'], bare).code, 2, 'only a full sha pins');
  assert.equal(skillsCli(['--ref'], bare).code, 2);
  assert.equal(skillsCli(['--bogus'], bare).code, 2);
});

test('`factory skills --check` says whether the settings load the pinned commit', () => {
  const root = repo({ '.factory-version': A });
  let r = run(root, ['skills', '--check']);
  assert.equal(r.code, 1);
  assert.match(r.err, /does not load the factory's skills/);
  assert.equal(run(root, ['skills']).code, 0);
  assert.equal(run(root, ['skills', '--check']).code, 0);
  fs.writeFileSync(path.join(root, '.factory-version'), B);
  r = run(root, ['skills', '--check']);
  assert.equal(r.code, 1);
  assert.match(r.err, /at aaaaaaa, but \.factory-version pins bbbbbbb: run `factory skills`/);
});

test('`factory validate` fails while the settings and the pin disagree, and notes a pinned repo without them', () => {
  const root = repo({ 'factory.json': JSON.stringify({ repo: 'o/r' }), '.factory-version': A });
  let r = run(root, ['validate']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.err, /does not load the factory's skills: run `factory skills`/);
  installSkills(root, A);
  r = run(root, ['validate']);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.err, /skills/);
  fs.writeFileSync(path.join(root, '.factory-version'), B);
  r = run(root, ['validate'], { GITHUB_ACTIONS: 'true' });
  assert.equal(r.code, 1);
  assert.match(r.out, /^\.claude\/settings\.json:1: skills\/pinned: .*pins bbbbbbb/m);
  assert.match(r.out, /::error file=\.claude\/settings\.json,line=1,title=skills\/pinned::/);
  // The plugin turned off, or the marketplace pointed elsewhere, is a problem too.
  const s = settings(root);
  s.extraKnownMarketplaces[MARKETPLACE].source.ref = B;
  s.enabledPlugins[PLUGIN_ID] = false;
  fs.writeFileSync(path.join(root, '.claude/settings.json'), JSON.stringify(s));
  assert.match(run(root, ['validate']).out, /does not turn on factory@software-factory/);
  s.extraKnownMarketplaces[MARKETPLACE] = { source: { source: 'directory', path: './x' } };
  fs.writeFileSync(path.join(root, '.claude/settings.json'), JSON.stringify(s));
  assert.match(run(root, ['validate']).out, /not as GuilhermeCampano\/factory at a commit/);
  // Named files are checked alone, as before; a repo with no pin and no settings gets no note.
  assert.equal(run(root, ['validate', 'factory.json']).code, 0);
  const plain = repo({ 'factory.json': JSON.stringify({ repo: 'o/r' }) });
  assert.doesNotMatch(run(plain, ['validate']).err, /skills/);
});

test('the plugin’s bin/factory runs the factory it ships in, then the repo’s own', () => {
  // In the factory package (the board's agents): the package's dist/server.js.
  const own = spawnSync(path.join(PLUGIN_DIR, 'bin/factory'), ['--version'], { encoding: 'utf8' });
  assert.equal(own.status, 0, own.stderr);
  assert.equal(own.stdout.trim(), JSON.parse(fs.readFileSync(path.join(factory, 'package.json'), 'utf8')).version);
  // Installed from the marketplace, Claude Code keeps only plugin/: the repo's scripts/factory.sh, from any folder.
  const cache = repo();
  fs.cpSync(PLUGIN_DIR, cache, { recursive: true });
  const shim = path.join(cache, 'bin/factory');
  const root = repo();
  execFileSync('git', ['init', '-q'], { cwd: root });
  const env = { ...process.env, FACTORY_BIN: '' };
  const none = spawnSync(shim, ['--version'], { cwd: root, encoding: 'utf8', env });
  assert.equal(none.status, 127);
  assert.match(none.stderr, /factory: not installed/);
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.writeFileSync(path.join(root, 'scripts/factory.sh'), '#!/bin/sh\necho "pinned $*"\n', { mode: 0o755 });
  fs.mkdirSync(path.join(root, 'apps/web'), { recursive: true });
  const pinned = spawnSync(shim, ['format', 'spec'], { cwd: path.join(root, 'apps/web'), encoding: 'utf8', env });
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(pinned.stdout.trim(), 'pinned format spec');
  const local = spawnSync(shim, ['--version'], { cwd: root, encoding: 'utf8', env: { ...env, FACTORY_BIN: server } });
  assert.equal(local.status, 0, local.stderr);
});

test('the repo is the marketplace the settings name, listing the plugin under its own name', () => {
  const market = JSON.parse(fs.readFileSync(path.join(factory, '.claude-plugin/marketplace.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(market.name, MARKETPLACE);
  assert.equal(`${market.plugins[0].name}@${market.name}`, PLUGIN_ID);
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name, 'entry name and manifest name agree');
  assert.equal(market.plugins[0].source, './plugin');
  assert.ok(market.owner?.name);
  assert.ok(fs.statSync(path.join(PLUGIN_DIR, 'bin/factory')).mode & 0o111, 'bin/factory is executable');
});

test('#248 the plugin has no version, so Claude Code versions it by commit and a pin move is an update', () => {
  const market = JSON.parse(fs.readFileSync(path.join(factory, '.claude-plugin/marketplace.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(plugin.version, undefined, 'a fixed version keeps every machine on the copy it installed first');
  assert.equal(market.plugins[0].version, undefined);
});

test('#248 a machine whose installed copy is behind the pin is told how to update it; validate notes it, never fails', () => {
  const root = repo({ 'factory.json': JSON.stringify({ repo: 'o/r' }), '.factory-version': B });
  installSkills(root, B);
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-claude-'));
  const file = pluginsFile({ CLAUDE_CONFIG_DIR: config });
  assert.equal(file, path.join(config, 'plugins', 'installed_plugins.json'));
  // No record of an install (CI, a machine without Claude Code): nothing to say.
  assert.equal(installedCommit(root, file), null);
  assert.equal(staleNote(root, file), '');
  const write = (entries) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 2, plugins: { [PLUGIN_ID]: entries } }));
  };
  // Another repo's project install is not this one's; a user install is.
  write([
    { scope: 'project', projectPath: '/elsewhere', gitCommitSha: B },
    { scope: 'user', gitCommitSha: A },
  ]);
  assert.equal(installedCommit(root, file), A);
  assert.match(
    staleNote(root, file),
    /at aaaaaaa, not the pinned bbbbbbb\. Update it: claude plugin update factory@software-factory/,
  );
  // This repo's own install wins over the user's.
  write([
    { scope: 'user', gitCommitSha: A },
    { scope: 'project', projectPath: path.resolve(root), gitCommitSha: B },
  ]);
  assert.equal(staleNote(root, file), '');
  write([{ scope: 'project', projectPath: path.resolve(root), gitCommitSha: A }]);
  const r = run(root, ['validate'], { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.code, 0, r.out);
  assert.match(r.err, /runs the factory's skills at aaaaaaa, not the pinned bbbbbbb/);
  // An unreadable record is no record.
  fs.writeFileSync(file, '{');
  assert.equal(staleNote(root, file), '');
});
