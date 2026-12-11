// Evidence publishers (EVD-01, src/publish.ts): evidence.json rendered to one static page, the board by default, and
// a case table with no images in the PR when factory.json asks for `pr`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { caseTable, evidenceSection, HIGHLIGHTER, publishersOf, staticPage } from '../dist/publish.js';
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
  // The data script added; the highlighter's tag dropped, since none was given.
  assert.equal(html.match(/<\/script>/g).length, template.match(/<\/script>/g).length, 'one script swapped');
  assert.doesNotMatch(html, /\/vendor\/fonts\.css|rel="icon"|\/vendor\/highlight/, 'nothing from the board');
  const data = /<script>(window\.__EVIDENCE__[^\n]*?)<\/script>/.exec(html)[1];
  const ctx = { window: {} };
  vm.runInNewContext(data, ctx);
  assert.equal(ctx.window.__EVIDENCE__.title, evil.title);
  assert.equal(ctx.window.__SHOTS__['a.png'], 'data:image/png;base64,AAAA');
  assert.throws(() => staticPage('<html></html>', {}, {}), /no script/);
});

test('the static page carries the code highlighter inline, so its code is coloured offline', () => {
  const template = fs.readFileSync(new URL('../public/evidence.html', import.meta.url), 'utf8');
  assert.match(template, /<script src="\/vendor\/highlight\.min\.js"><\/script>/, 'the board serves it');
  const lib = fs.readFileSync(HIGHLIGHTER, 'utf8');
  const html = staticPage(template, record, {}, lib);
  assert.doesNotMatch(html, /\/vendor\/highlight/);
  assert.ok(html.includes(lib.slice(0, 200)), 'the library is in the page, `$` patterns and all');
  // A library holding `</script` cannot end its own tag early.
  const sneaky = staticPage(template, record, {}, 'var s = "</script><b>";');
  assert.match(sneaky, /<script>var s = "<\\\/script><b>";<\/script>/);
  // highlight.js loads where the page runs it: the browser build sets `hljs` and knows the languages LANGS names.
  const ctx = {};
  vm.runInNewContext(lib, ctx);
  for (const lang of ['typescript', 'javascript', 'python', 'json', 'yaml', 'bash', 'sql', 'xml'])
    assert.ok(ctx.hljs.getLanguage(lang), lang);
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

test('the artifact publisher: the owner’s command, only claude.ai links, and the link in the PR', async () => {
  const { publishCommand, artifactLink, withArtifactLink } = await import('../dist/publish.js');
  assert.equal(
    publishCommand(3, 'Sort "fast" $HOME `x`', 'https://claude.ai/artifact/abc', '.factory/evidence/3/index.html'),
    'claude "Publish .factory/evidence/3/index.html as the page for #3 Sort fast HOME x in the artifact https://claude.ai/artifact/abc, keeping its other pages, then print the page\'s link."',
  );
  assert.equal(artifactLink(' https://claude.ai/artifact/abc#p3 '), 'https://claude.ai/artifact/abc#p3');
  for (const bad of ['http://claude.ai/x', 'https://claude.ai.evil.com/x', 'javascript:alert(1)', 'nope', 3])
    assert.equal(artifactLink(bad), null, String(bad));
  const waiting = evidenceSection(record, 'H1 passed.', ['artifact', 'board'], 'l');
  assert.match(waiting, /its link lands here once it is published/);
  const linked = withArtifactLink(`Body.\n\n${waiting}`, 'https://claude.ai/artifact/abc');
  assert.match(linked, /## Evidence\n\nH1 passed\.\n\n\*\*Evidence page:\*\* https:\/\/claude\.ai\/artifact\/abc\n/);
  assert.doesNotMatch(linked, /lands here/);
  assert.equal(withArtifactLink(linked, 'https://claude.ai/artifact/new').match(/Evidence page:/g).length, 1);
  assert.match(
    withArtifactLink('Body.', 'https://claude.ai/a'),
    /^Body\.\n\n## Evidence\n\n\*\*Evidence page:\*\* https:\/\/claude\.ai\/a\n$/,
  );
});

test('a Saolora-style card: the hand-off asks the owner to publish, and the link goes into the PR', async (t) => {
  const pass = {
    status: 'pass',
    summary: 'Passed.',
    evidence: 'H1 passed.',
    cases: [{ id: 'H1', kind: 'happy', text: 'sorted', check: 'unit', result: 'pass', proof: 'test H1' }],
  };
  const artifact = 'https://claude.ai/artifact/feature-evidence';
  const f = await factory(
    {
      planner: [{ status: 'ready', summary: 'Sort.', impact: 'low' }],
      builder: [{ status: 'built', summary: 'Built.', pr: 7 }],
      reviewer: [{ status: 'clean', summary: 'Clean.' }],
      verifier: [pass],
    },
    { config: { evidence: { publish: ['artifact', 'pr', 'board'], artifact } } },
  );
  t.after(f.close);
  await f.run();
  const c = await f.until('merge');
  assert.match(
    c.publishCommand,
    /^claude "Publish \.factory\/evidence\/1\/index\.html as the page for #1 .* in the artifact https:\/\/claude\.ai\/artifact\/feature-evidence/,
  );
  assert.equal(c.evidenceUrl, null);
  assert.ok(
    f
      .comments()
      .some((b) => b.includes('Publish the evidence page from your own Claude Code') && b.includes(c.publishCommand)),
  );
  assert.match(f.ghState().prs['7'].body, /its link lands here once it is published/);
  const bad = await f.api('POST', '/api/evidence-link?n=1', { url: 'https://example.com/x' });
  assert.match(bad.error, /claude\.ai/);
  assert.deepEqual(await f.api('POST', '/api/evidence-link?n=1', { url: `${artifact}#issue-1` }), { ok: true });
  assert.match(
    f.ghState().prs['7'].body,
    /\*\*Evidence page:\*\* https:\/\/claude\.ai\/artifact\/feature-evidence#issue-1/,
  );
  const after = await f.card();
  assert.equal(after.evidenceUrl, `${artifact}#issue-1`);
  assert.equal(after.publishCommand, null, 'published: nothing left to do');
});
