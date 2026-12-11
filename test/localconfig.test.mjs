// This machine's settings (cards in flight, budgets, the crew) live in the gitignored factory.local.json, read over
// factory.json; the board saves them there, and a factory.json that still holds them keeps working until they move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  localKeysWarning,
  localProblems,
  mergeConfig,
  moveSettings,
  settingsCli,
  splitConfig,
} from '../dist/localconfig.js';
import { validate } from '../dist/validate.js';
import { factory } from './fakes/factory.mjs';

const PROJECT = {
  repo: 'me/app',
  verify: ['npm test'],
  maxInFlight: 1,
  crew: { builder: { limit: 2 }, reviewer: { effort: 'low' } },
};

test('factory.local.json is read over factory.json, the crew per agent and field', () => {
  const merged = mergeConfig(PROJECT, { maxInFlight: 3, crew: { builder: { model: 'sonnet' } }, verify: ['ignored'] });
  assert.equal(merged.maxInFlight, 3);
  assert.deepEqual(merged.crew, { builder: { limit: 2, model: 'sonnet' }, reviewer: { effort: 'low' } });
  assert.deepEqual(merged.verify, ['npm test'], 'a project field in the local file never counts');
  assert.deepEqual(mergeConfig(PROJECT, {}), PROJECT);
});

test('a save splits the machine’s fields from the project’s', () => {
  const { project, local } = splitConfig({ ...PROJECT, dailyBudgetUsd: 20 });
  assert.deepEqual(project, { repo: 'me/app', verify: ['npm test'] });
  assert.deepEqual(local, { maxInFlight: 1, crew: PROJECT.crew, dailyBudgetUsd: 20 });
});

test('the machine’s fields move out of factory.json, the local value winning', () => {
  const r = moveSettings(PROJECT, { maxInFlight: 3, cardBudgetUsd: 5 });
  assert.deepEqual(r.moved, ['maxInFlight', 'crew']);
  assert.deepEqual(r.project, { repo: 'me/app', verify: ['npm test'] });
  assert.deepEqual(r.local, { maxInFlight: 3, cardBudgetUsd: 5, crew: PROJECT.crew });
  assert.equal(moveSettings({ repo: 'me/app' }, {}), null);
  assert.match(localKeysWarning(PROJECT), /^factory\.json sets maxInFlight, crew: they are settings for this machine/);
  assert.equal(localKeysWarning({ repo: 'me/app' }), '');
});

test('factory.local.json takes only the machine’s fields, checked as factory.json checks them', () => {
  assert.deepEqual(localProblems({ maxInFlight: 2, crew: { builder: { model: 'sonnet', limit: 2 } } }), []);
  const bad = localProblems({ maxInFlight: 0, verify: ['x'], crew: { builder: { model: 'gpt-5' } } });
  assert.equal(bad.length, 3, bad.join('\n'));
  assert.ok(bad.some((p) => /“verify” is not a setting for one machine: it belongs in factory\.json/.test(p)));
  assert.ok(bad.some((p) => /^factory\.local\.json maxInFlight:/.test(p)));
  const example = JSON.parse(fs.readFileSync(new URL('../factory.local.example.json', import.meta.url), 'utf8'));
  assert.deepEqual(localProblems(example), []);
});

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-local-'));
  for (const [f, v] of Object.entries(files))
    fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  return dir;
}
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));

test('`factory settings --move` moves them and gitignores the local file', () => {
  const dir = repo({ 'factory.json': PROJECT, '.gitignore': '.factory/' });
  const said = settingsCli([], dir);
  assert.equal(said.code, 0);
  assert.match(said.out.join('\n'), /factory\.json still sets maxInFlight, crew/);
  const r = settingsCli(['--move'], dir);
  assert.equal(r.code, 0, r.err.join('\n'));
  assert.match(r.out[0], /^Moved maxInFlight, crew from factory\.json to factory\.local\.json\./);
  assert.deepEqual(read(dir, 'factory.json'), { repo: 'me/app', verify: ['npm test'] });
  assert.deepEqual(read(dir, 'factory.local.json'), { maxInFlight: 1, crew: PROJECT.crew });
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), '.factory/\nfactory.local.json\n');
  assert.match(settingsCli(['--move'], dir).out[0], /nothing to move/);
  assert.equal(settingsCli(['--nope'], dir).code, 2);
});

test('`factory validate` checks factory.local.json and notes machine fields in factory.json without failing', () => {
  const ok = repo({ 'factory.json': PROJECT });
  const r = validate([], ok);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.match(r.err[0], /factory\.json sets maxInFlight, crew/);
  const bad = repo({ 'factory.json': { repo: 'me/app' }, 'factory.local.json': '{\n  "repo": "x/y"\n}\n' });
  const b = validate([], bad);
  assert.equal(b.code, 1);
  assert.match(
    b.out.join('\n'),
    /^factory\.local\.json:\d+: config\/schema: .*“repo” is not a setting for one machine/m,
  );
});

test('the board reads both files and its next save moves the machine’s fields to factory.local.json', async (t) => {
  const f = await factory(
    {},
    {
      config: { maxInFlight: 1, crew: { builder: { limit: 2 } } },
      local: { maxInFlight: 3, crew: { builder: { model: 'sonnet' } } },
    },
  );
  t.after(f.close);
  const s = await f.api('GET', '/api/settings');
  assert.equal(s.maxInFlight, 3);
  const builder = s.crew.find((a) => a.name === 'builder');
  assert.deepEqual([builder.model, builder.limit], ['sonnet', 2]);
  assert.deepEqual(s.inProject, ['maxInFlight', 'crew']);
  assert.equal(s.localFile, 'factory.local.json');
  const saved = await f.api('POST', '/api/settings', { maxFixRounds: 3 });
  assert.deepEqual(saved.changed, ['maxFixRounds']);
  assert.deepEqual(saved.inProject, []);
  assert.equal(f.config().maxFixRounds, 3);
  assert.equal('maxInFlight' in f.config() || 'crew' in f.config(), false);
  assert.deepEqual(f.localConfig(), { maxInFlight: 3, crew: { builder: { limit: 2, model: 'sonnet' } } });
  // A machine field saved goes to the local file only.
  await f.api('POST', '/api/settings', { dailyBudgetUsd: '12' });
  assert.equal(f.localConfig().dailyBudgetUsd, 12);
  assert.equal('dailyBudgetUsd' in f.config(), false);
});
