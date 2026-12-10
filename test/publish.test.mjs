// Evidence publishers (EVD-01, src/publish.ts): evidence.json rendered to one static page, the board by default, and
// a case table with no images in the PR when factory.json asks for `pr`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { caseTable, evidenceSection, publishersOf, staticPage } from '../dist/publish.js';
import { factory } from './fakes/factory.mjs';

const record = {
  number: 3,
  title: 'Sort',
  pr: 7,
  score: '1 / 2 passed',
  cases: [
    {
      id: 'H1',
      kind: 'happy',
      text: 'sorted A | Z',
      check: 'e2e',
      result: 'pass',
      proof: 'ok',
      shots: ['a.png', 'b.png'],
    },
    { id: 'F1', kind: 'bad', text: 'x'.repeat(300), check: 'unit', result: 'fail', proof: 'threw' },
    { id: 'A1', kind: 'edge', text: 'reads well', check: 'manual', result: 'manual', proof: 'look' },
  ],
};

test('publishers: the board by default; unknown names are dropped', () => {
  assert.deepEqual(publishersOf(undefined), ['board']);
  assert.deepEqual(publishersOf(['pr', 'pr', 'slack']), ['pr']);
  assert.deepEqual(publishersOf(['slack']), ['board']);
});

test('the PR table: one row per case, pipes escaped, long text cut, screenshots counted not shown', () => {
  const t = caseTable(record);
  const rows = t.split('\n');
  assert.equal(rows[0], '**1 / 2 passed**');
  assert.equal(rows.length, 4 + 3);
  assert.match(t, /\| H1 \| happy \| sorted A \\\| Z \| e2e \| ✅ pass \| ok \(2 screenshots\) \|/);
  assert.match(t, /\| F1 \| bad \| x{159}… \| unit \| ❌ fail \| threw \|/);
  assert.match(t, /👀 for you/);
  assert.doesNotMatch(t, /!\[|<img|\.png\)/, 'no images in the PR');
  assert.match(caseTable({ number: 1 }), /No cases were recorded/);
});

test('the Evidence section follows the publishers', () => {
  const both = evidenceSection(record, 'H1 passed.', ['board', 'pr'], '`/evidence?n=3`');
  assert.match(
    both,
    /^## Evidence\n\nH1 passed\.\n\n\*\*1 \/ 2 passed\*\*[\s\S]*\n\nScreenshots and every case's proof: the evidence page on the factory board \(`\/evidence\?n=3`\)\.$/,
  );
  assert.doesNotMatch(evidenceSection(record, 'x', ['board'], 'l'), /\| Case \|/);
  assert.doesNotMatch(evidenceSection(record, 'x', ['pr'], 'l'), /factory board/);
});

test('the static page carries its record and screenshots, and nothing in them can end the script', () => {
  const template = fs.readFileSync(new URL('../public/evidence.html', import.meta.url), 'utf8');
  const evil = { ...record, title: '</script><script>alert(1)</script>' };
  const html = staticPage(template, evil, { 'a.png': 'data:image/png;base64,AAAA' });
  assert.equal(html.match(/<\/script>/g).length, template.match(/<\/script>/g).length + 1, 'one script added');
  assert.doesNotMatch(html, /\/vendor\/fonts\.css|rel="icon"/, 'nothing from the board');
  const data = /<script>(window\.__EVIDENCE__[^\n]*?)<\/script>/.exec(html)[1];
  const ctx = { window: {} };
  vm.runInNewContext(data, ctx);
  assert.equal(ctx.window.__EVIDENCE__.title, evil.title);
  assert.equal(ctx.window.__SHOTS__['a.png'], 'data:image/png;base64,AAAA');
  assert.throws(() => staticPage('<html></html>', {}, {}), /no script/);
});

test('a verified card has a static page, and with `pr` the PR gets the case table', async (t) => {
  const pass = {
    status: 'pass',
    summary: 'Passed.',
    evidence: 'H1 passed.',
    cases: [{ id: 'H1', kind: 'happy', text: 'sorted', check: 'unit', result: 'pass', proof: 'test H1' }],
  };
  const f = await factory(
    {
      planner: [{ status: 'ready', summary: 'Sort.', impact: 'low' }],
      builder: [{ status: 'built', summary: 'Built.', pr: 7 }],
      reviewer: [{ status: 'clean', summary: 'Clean.' }],
      verifier: [pass],
    },
    { config: { evidence: { publish: ['board', 'pr'] } } },
  );
  t.after(f.close);
  await f.run();
  await f.until('merge');
  const page = fs.readFileSync(path.join(f.proj, '.factory', 'evidence', '1', 'index.html'), 'utf8');
  assert.match(page, /window\.__EVIDENCE__ = \{"format":"factory\/evidence@1","number":1/);
  const body = f.ghState().prs['7'].body;
  assert.match(body, /## Evidence\n\nH1 passed\.\n\n\*\*1 \/ 1 passed\*\*\n\n\| Case \|/);
  assert.match(body, /\| H1 \| happy \| sorted \| unit \| ✅ pass \| test H1 \|/);
  assert.match(body, /evidence page on the factory board/);
});
