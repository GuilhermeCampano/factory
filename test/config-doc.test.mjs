// docs/factory-json.md, the reference for factory.json, is generated from the schema and the example files, so it
// can't fall behind them; and the schema explains every field, so the reference has no blank rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fields, file, render } from '../scripts/config-doc.mjs';
import { configProblems } from '../dist/settings.js';
import { localProblems } from '../dist/localconfig.js';

const root = path.join(import.meta.dirname, '..');
const json = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));

test('docs/factory-json.md is generated from the schema and the examples (run npm run docs:config)', () => {
  assert.equal(fs.readFileSync(file, 'utf8'), render());
});

test('every field of factory.json says what it does', () => {
  const blank = fields()
    .filter((f) => !f.text.replace(' (required)', '').trim())
    .map((f) => f.key);
  assert.deepEqual(blank, [], 'add a description to these fields in schemas/factory.schema.json');
});

test('the examples the reference shows are valid', () => {
  assert.deepEqual(configProblems(json('factory.example.json')), []);
  assert.deepEqual(configProblems(json('factory.full.example.json')), []);
  assert.deepEqual(localProblems(json('factory.local.example.json')), []);
});

test('the full example uses every top-level field of the project', () => {
  const schema = json('schemas/factory.schema.json');
  const local = Object.keys(json('schemas/factory-local.schema.json').properties ?? {});
  const full = json('factory.full.example.json');
  const missing = Object.keys(schema.properties).filter((k) => !(k in full) && !local.includes(k));
  assert.deepEqual(missing, []);
});
