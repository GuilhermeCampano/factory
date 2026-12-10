// The epic page's data (src/epicdoc.ts): the epic doc's Steps table and the parts of the living docs it links to,
// read from the docs/format examples, and an epic written before v1 left as its own sections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeEpicExamples } from './fakes/examples.mjs';

const { epicDoc, sectionAt, sectionsOf, slugOf, stepsOf } = await import('../dist/epicdoc.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epicdoc-'));
writeEpicExamples(root);
const read = async (f) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '');
const pay = await epicDoc(await read('docs/epics/pay.md'), 'docs/epics/pay.md', read);
const where = (parts) => parts.map((p) => `${p.file}#${p.anchor}`);

test('anchors are GitHub’s', () => {
  assert.equal(
    slugOf('AD-10: A payout is written to the ledger before it is sent'),
    'ad-10-a-payout-is-written-to-the-ledger-before-it-is-sent',
  );
  assert.equal(slugOf('Who it’s for'), 'who-its-for');
});

test('a section runs to the next heading as high, and fenced code is not a heading', () => {
  const text = '# T\n\n## A\n\n### A1\n\nx\n\n```\n## not a heading\n```\n\n## B\n\ny\n';
  assert.equal(sectionAt(text, 'a'), '## A\n\n### A1\n\nx\n\n```\n## not a heading\n```');
  assert.equal(sectionAt(text, 'a1'), '### A1\n\nx\n\n```\n## not a heading\n```');
  assert.equal(sectionAt(text, 'nope'), '');
  assert.deepEqual(Object.keys(sectionsOf(text)), ['A', 'B']);
});

test('the Steps table splits out each artifact link', () => {
  assert.deepEqual(pay.steps.map((s) => [s.step, s.status]).slice(0, 2), [
    ['Forge', 'done'],
    ['PRD', 'done'],
  ]);
  assert.equal(pay.steps[1].href, '../product/PRD.md#payments');
  assert.equal(stepsOf('| Step | Status |\n| --- | --- |\n').length, 0);
});

test('the Product brief is the forge brief’s idea, smaller version and verdict, then the PRD’s section for the epic', () => {
  assert.deepEqual(where(pay.brief), [
    'docs/epics/payments/forge.md#the-idea',
    'docs/epics/payments/forge.md#smaller-version',
    'docs/epics/payments/forge.md#verdict',
    'docs/product/PRD.md#payments',
  ]);
  assert.match(pay.brief[3].text, /^### Payments\n- FR-14/);
  assert.doesNotMatch(pay.brief[3].text, /Catalogue/);
});

test('UX falls back to the journeys, the screens and the epic’s own rules when the link has no section', () => {
  assert.deepEqual(where(pay.ux), [
    'docs/product/EXPERIENCE.md#journeys',
    'docs/product/EXPERIENCE.md#screens',
    'docs/product/EXPERIENCE.md#rules',
  ]);
  assert.equal(
    pay.ux[2].text,
    '## Rules\n\n- UX-8 A refund taken from a payout is listed under that payout, never hidden in the total. (PAY)',
  );
  assert.deepEqual(pay.mockups, [{ label: 'Payments mockups', url: 'https://claude.ai/artifact/…' }]);
});

test('Architecture is the system diagram, the epic’s decision records, the data and the contracts', () => {
  assert.deepEqual(where(pay.arch), [
    'docs/product/architecture.md#system',
    'docs/product/architecture.md#ad-10-a-payout-is-written-to-the-ledger-before-it-is-sent',
    'docs/product/architecture.md#data',
    'docs/product/architecture.md#contracts',
  ]);
  assert.match(pay.arch[0].text, /```mermaid\nflowchart LR/);
  assert.match(pay.arch[1].text, /sequenceDiagram/);
});

test('a link out of the repo, or to a file that is not there, adds nothing', async () => {
  const text = (await read('docs/epics/pay.md'))
    .replace('payments/forge.md', '../../../etc/passwd')
    .replace('../product/PRD.md', '../product/GONE.md');
  const d = await epicDoc(text, 'docs/epics/pay.md', read);
  assert.deepEqual(d.brief, []);
});

test('an epic written before v1 keeps its own sections and links nothing', async () => {
  const d = await epicDoc(
    '# Payments\n\nIdea: Paid on time.\n\n## Brief\n\nWhy.\n\n## Screens\n\n- a\n',
    'docs/epics/pay.md',
    read,
  );
  assert.equal(d.format, null);
  assert.deepEqual(Object.keys(d.sections), ['Brief', 'Screens']);
  assert.deepEqual([d.steps, d.brief, d.ux, d.arch], [[], [], [], []]);
});
