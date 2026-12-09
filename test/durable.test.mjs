// State that survives a crash: atomic writes under kill -9, versioned state files, and one factory per repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readVersioned, writeAtomic } from '../dist/durable.js';
import { factory } from './fakes/factory.mjs';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'factory-durable-'));
const DURABLE = new URL('../dist/durable.js', import.meta.url).href;

test('a write cut off by kill -9 never leaves a broken file', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'state.json');
  // A child that rewrites a 1 MB file as fast as it can; each copy is valid JSON with a counter.
  const writer = `import { writeAtomic } from ${JSON.stringify(DURABLE)};
    const pad = 'x'.repeat(1 << 20);
    for (let i = 0; ; i++) writeAtomic(${JSON.stringify(file)}, JSON.stringify({ i, pad }));`;
  let seen = 0;
  for (let round = 0; round < 12; round++) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', writer], { stdio: 'ignore' });
    // Kill it mid-write, never before its first write: on a busy CI runner node can take longer than the delay to start.
    for (let t = 0; !fs.existsSync(file) && t < 200; t++) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 60 + Math.random() * 120));
    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));
    const { i } = JSON.parse(fs.readFileSync(file, 'utf8')); // throws if half written
    seen = Math.max(seen, i);
  }
  assert.ok(seen > 0, 'the writer got through some writes');
  fs.rmSync(dir, { recursive: true });
});

test('a state file is migrated up to the current version, and a bad one is refused', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'state.json');
  const migrations = [(v0) => ({ ...v0, order: v0.order ?? [] }), (v1) => ({ ...v1, renamed: v1.old, old: undefined })];
  assert.deepEqual(readVersioned(file, migrations, { cards: {} }), { cards: {}, version: 2 }, 'no file: fresh');
  writeAtomic(file, JSON.stringify({ cards: { 1: {} }, old: 'x' }));
  const s = readVersioned(file, migrations, { cards: {} });
  assert.equal(s.version, 2);
  assert.deepEqual([s.order, s.renamed, s.cards[1]], [[], 'x', {}]);
  writeAtomic(file, JSON.stringify({ version: 3 }));
  assert.throws(() => readVersioned(file, migrations, {}), /version 3, newer than this factory knows \(2\)/);
  fs.writeFileSync(file, '{"cards": {');
  assert.throws(() => readVersioned(file, migrations, {}), /is not valid JSON/);
  fs.rmSync(dir, { recursive: true });
});

test('a second factory on the same repo exits; the state file carries its version', async (t) => {
  const f = await factory({});
  t.after(f.close);
  const second = await f.second();
  assert.equal(second.code, 1);
  assert.match(second.stderr, /A factory for .* is already running \(pid \d+\): stop it first/);
  await f.api('POST', '/api/auto', { on: false }); // the first one still answers, and saves
  assert.equal(JSON.parse(fs.readFileSync(f.stateFile, 'utf8')).version, 1);
});

test('a lock left by a process that died is taken over', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'lock');
  const take = `import { lock } from ${JSON.stringify(DURABLE)};
    try { lock(${JSON.stringify(file)}, 'it'); console.log('took'); } catch (e) { console.log(e.message); }`;
  const run = () =>
    new Promise((ok) => {
      const p = spawn(process.execPath, ['--input-type=module', '-e', take]);
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.on('exit', () => ok(out.trim()));
    });
  return (async () => {
    fs.writeFileSync(file, '999999999'); // no such process
    assert.equal(await run(), 'took');
    assert.ok(!fs.existsSync(file), 'released on exit');
    fs.writeFileSync(file, String(process.pid)); // this test's own process: alive
    assert.equal(await run(), `it is already running (pid ${process.pid}): stop it first`);
    fs.rmSync(dir, { recursive: true });
  })();
});
