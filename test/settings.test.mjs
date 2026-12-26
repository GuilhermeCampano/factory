// Settings (BOARD-04): every change from the board is checked against schemas/factory.schema.json before it is saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkSettings, configProblems } from '../dist/settings.js';

const DEFAULTS = {
  planner: { model: 'opus', effort: 'high' },
  builder: { model: 'opus', effort: 'medium' },
  reviewer: { model: 'sonnet', effort: 'high' },
  verifier: { model: 'sonnet', effort: 'medium' },
};
const FILE = { repo: 'me/app', base: 'main', verify: ['npm test'], port: 4400, owners: ['me'] };

test('a valid change is written with the rest of the file kept, and names what changed', () => {
  const r = checkSettings(
    FILE,
    { base: ' develop ', verify: 'npm run lint\n\n npm test ', dailyBudgetUsd: '12.5' },
    DEFAULTS,
  );
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.next, { ...FILE, base: 'develop', verify: ['npm run lint', 'npm test'], dailyBudgetUsd: 12.5 });
  assert.deepEqual(r.changed, ['base', 'verify', 'dailyBudgetUsd']);
});

test('the file example passes the schema', () => {
  assert.deepEqual(
    configProblems(JSON.parse(fs.readFileSync(new URL('../factory.example.json', import.meta.url)))),
    [],
  );
});

test('a field the schema refuses is named with what to write, and nothing is written', () => {
  const r = checkSettings(
    FILE,
    { base: 'feat..x', maxFixRounds: 12, cardBudgetUsd: -1, permissionMode: 'plan', highImpact: ' ' },
    DEFAULTS,
  );
  assert.equal(r.next, null);
  assert.deepEqual(Object.keys(r.errors).sort(), [
    'base',
    'cardBudgetUsd',
    'highImpact',
    'maxFixRounds',
    'permissionMode',
  ]);
  assert.match(r.errors.base, /branch name/);
  assert.match(r.errors.maxFixRounds, /0 to 9/);
  assert.match(r.errors.permissionMode, /auto, acceptEdits/);
});

test('an empty budget means no cap', () => {
  const r = checkSettings({ ...FILE, dailyBudgetUsd: 30 }, { dailyBudgetUsd: '' }, DEFAULTS);
  assert.equal(r.next.dailyBudgetUsd, null);
  assert.deepEqual(r.changed, ['dailyBudgetUsd']);
});

test('fields the board does not edit are refused', () => {
  const r = checkSettings(FILE, { port: 5000, owners: ['someone'], repo: 'x/y' }, DEFAULTS);
  assert.equal(r.next, null);
  assert.deepEqual(Object.keys(r.errors).sort(), ['owners', 'port', 'repo']);
});

test('the crew keeps only the choices that differ from each agent’s own file', () => {
  const r = checkSettings(
    FILE,
    { crew: { builder: { model: 'sonnet', effort: 'medium' }, planner: { model: 'opus', effort: 'max' } } },
    DEFAULTS,
  );
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.next.crew, { builder: { model: 'sonnet' }, planner: { effort: 'max' } });
  assert.deepEqual(r.changed, ['crew.planner.effort', 'crew.builder.model']);
  // Choosing the defaults again drops the crew field.
  const back = checkSettings(r.next, { crew: { builder: { model: 'opus' }, planner: { effort: 'high' } } }, DEFAULTS);
  assert.equal('crew' in back.next, false);
  assert.deepEqual(back.changed, ['crew.planner.effort', 'crew.builder.model']);
});

test('a model or effort the schema does not know is refused on that agent’s field', () => {
  const r = checkSettings(FILE, { crew: { builder: { model: 'gpt-5' }, deployer: { model: 'opus' } } }, DEFAULTS);
  assert.equal(r.next, null);
  assert.match(r.errors['crew.builder.model'], /opus, sonnet or haiku, or a model ID such as claude-opus-5-6/);
  assert.match(r.errors['crew.deployer'], /no such agent/);
});

test('a broken field elsewhere in the file blocks saving and says where', () => {
  const r = checkSettings({ ...FILE, port: 'x', colour: 'red' }, { base: 'main' }, DEFAULTS);
  assert.equal(r.next, null);
  assert.match(r.errors.file, /port|colour/);
  assert.deepEqual(configProblems({ ...FILE, colour: 'red' }), ['factory.json: unknown field “colour”']);
});

test('nothing changed: the file is the same and changed is empty', () => {
  const r = checkSettings(FILE, { base: 'main' }, DEFAULTS);
  assert.deepEqual(r.changed, []);
  assert.deepEqual(r.next, FILE);
});

// On the real server, with fakes: the route writes factory.json and the next session uses the change.
const { factory } = await import('./fakes/factory.mjs');
const plan = { status: 'ready', summary: 'Sort by title.', impact: 'low', impactReason: 'ui only' };
const built = { status: 'built', summary: 'Built it.', pr: 7 };
const clean = { status: 'clean', summary: 'No blockers.' };
const pass = {
  status: 'pass',
  summary: 'Every case passed.',
  evidence: 'H1 passed.',
  cases: [{ id: 'H1', kind: 'happy', text: 'sorted', result: 'pass' }],
};

test('a saved change reaches factory.json and the next session; a refused one changes nothing', async (t) => {
  const f = await factory({ planner: [plan], builder: [built], reviewer: [clean], verifier: [pass] });
  t.after(f.close);
  const before = f.config();
  const bad = await fetch(`${f.url}/api/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ maxFixRounds: 12, crew: { builder: { model: 'gpt-5' } } }),
  });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()).errors).sort(), ['crew.builder.model', 'maxFixRounds']);
  assert.deepEqual(f.config(), before, 'nothing is written');
  // Another site can't change the settings (the board is local only).
  const foreign = await fetch(`${f.url}/api/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ base: 'evil' }),
  });
  assert.equal(foreign.status, 403);
  const saved = await f.api('POST', '/api/settings', {
    crew: { builder: { model: 'sonnet', effort: 'high' } },
    maxFixRounds: 3,
  });
  assert.deepEqual(saved.changed, ['maxFixRounds', 'crew.builder.model', 'crew.builder.effort']);
  // The project's field goes to factory.json, the machine's crew choice to factory.local.json.
  assert.deepEqual(f.config(), { ...before, maxFixRounds: 3 });
  assert.deepEqual(f.localConfig(), { crew: { builder: { model: 'sonnet', effort: 'high' } } });
  const builder = saved.crew.find((a) => a.name === 'builder');
  assert.deepEqual([builder.model, builder.effort], ['sonnet', 'high']);
  assert.equal(saved.maxFixRounds, 3);
  await f.run();
  await f.until('merge');
  const models = Object.fromEntries(f.sessions().map((s) => [s.agent, s.model]));
  assert.deepEqual(models, { planner: 'claude-opus-5-6', builder: 'sonnet', reviewer: 'sonnet', verifier: 'sonnet' });
});

test('a pinned model version is a model: claude-opus-5-6 saves, a made-up ID does not', () => {
  const ok = checkSettings(FILE, { crew: { builder: { model: 'claude-opus-5-6' } } }, DEFAULTS);
  assert.deepEqual(ok.errors, {});
  assert.equal(ok.next.crew.builder.model, 'claude-opus-5-6');
  const bad = checkSettings(FILE, { crew: { builder: { model: 'claude-opus-latest' } } }, DEFAULTS);
  assert.match(bad.errors['crew.builder.model'], /model ID such as claude-opus-5-6/);
});
