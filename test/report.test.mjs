// The evidence report (EVD-06, src/report.ts, src/diagrams.ts, src/svgsafe.ts): diagrams checked by kind and drawn as
// theme-aware SVG, a Verifier-written SVG cut down to an allow-list, the score counted from the cases, and a screenshot
// that belongs to no case failing the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { diagramProblems } from '../dist/answer.js';
import { renderDiagram } from '../dist/diagrams.js';
import { evidenceRecord, orphanShots, scoreOf, settledCases, weakProofAsk } from '../dist/evidence.js';
import { checkText } from '../dist/format.js';
import { sanitizeSvg } from '../dist/svgsafe.js';
import { factory } from './fakes/factory.mjs';

const DIAGRAMS = {
  flow: {
    kind: 'flow',
    title: 'Saving an edit',
    cases: ['H3'],
    nodes: [
      { id: 'type', label: 'Type', ref: 'src/Editor.tsx:174' },
      { id: 'store', label: 'Store decides', text: 'trim, NFC, length', ref: 'src/store.ts:276', tone: 'main' },
      { id: 'long', label: 'Too long', tone: 'bad' },
      { id: 'kept', label: 'Edit kept', tone: 'ok' },
    ],
    edges: [
      { from: 'type', to: 'store', label: 'Save' },
      { from: 'store', to: 'long', label: '> 300', tone: 'bad' },
      { from: 'store', to: 'kept' },
      { from: 'long', to: 'type', label: 'fix it', tone: 'muted' },
    ],
  },
  sequence: {
    kind: 'sequence',
    title: 'One signed-in save',
    lanes: [
      { id: 'ui', label: 'Editor' },
      { id: 'api', label: 'API', text: 'PATCH route' },
    ],
    messages: [
      { from: 'ui', to: 'ui', label: 'putItem', ref: 'src/store.ts:286' },
      { from: 'ui', to: 'api', label: 'PATCH /items/1', ref: 'src/client.ts:228' },
      { from: 'api', to: 'ui', label: '200 SavedRecord', tone: 'muted' },
    ],
    spans: [{ from: 2, to: 3, label: 'shape from the contract, not captured' }],
  },
  layers: {
    kind: 'layers',
    title: 'Where it runs',
    layers: [
      { label: 'Browser', nodes: [{ id: 'web', label: 'Web app', ref: 'apps/web' }] },
      {
        label: 'AWS',
        nodes: [
          { id: 'api', label: 'API' },
          { id: 'db', label: 'Table' },
        ],
      },
    ],
    edges: [
      { from: 'web', to: 'api', label: 'HTTPS' },
      { from: 'api', to: 'db' },
    ],
  },
  state: {
    kind: 'state',
    title: 'A word’s life',
    initial: 'new',
    states: [
      { id: 'new', label: 'New' },
      { id: 'studying', label: 'Studying' },
      { id: 'mastered', label: 'Mastered', ref: 'src/review.ts:40' },
    ],
    transitions: [
      { from: 'new', to: 'studying', label: 'Good' },
      { from: 'studying', to: 'mastered', label: 'fifth Good' },
      { from: 'mastered', to: 'studying', label: 'Study again' },
      { from: 'studying', to: 'studying', label: 'Again' },
    ],
  },
  tree: {
    kind: 'tree',
    title: 'Routes',
    root: {
      label: '/v1',
      children: [
        { label: '/me', children: [{ label: 'GET', ref: 'me.py:12' }, { label: 'DELETE' }] },
        { label: '/lookup' },
      ],
    },
  },
  svg: {
    kind: 'svg',
    title: 'Hand drawn',
    svg: '<svg viewBox="0 0 100 40" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="96" height="36" fill="var(--card)" stroke="currentColor"/><text x="10" y="25" fill="currentColor">A &amp; B</text></svg>',
  },
  text: { kind: 'text', title: 'In words', text: 'UI -> store -> API\n   \\-> memory' },
};

test('every diagram kind is accepted by the answer check and the evidence schema', () => {
  for (const [kind, d] of Object.entries(DIAGRAMS)) assert.deepEqual(diagramProblems(d), [], kind);
  const record = evidenceRecord(
    { number: 4, title: 'Edit', pr: 9, fixRounds: 0 },
    {
      status: 'pass',
      summary: 'Edits save.',
      cases: [{ id: 'H3', kind: 'happy', text: 'saves', check: 'unit', result: 'pass', proof: 'test' }],
      diagrams: Object.values(DIAGRAMS),
    },
    'docs/specs/x.md',
    new Date('2026-12-14T10:00:00Z'),
  );
  assert.equal(record.diagrams.length, 7);
  assert.deepEqual(checkText(JSON.stringify(record, null, 2), { json: true }).problems, []);
});

test('a diagram that cannot be drawn is named and left out of the record, never drawn wrong', () => {
  assert.deepEqual(diagramProblems({ kind: 'mermaid', title: 'x' }), [
    'diagram: kind must be one of flow, sequence, layers, state, tree, svg, text',
  ]);
  assert.match(
    diagramProblems({ kind: 'flow', title: 'x', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'b' }] })[0],
    /goes to b, which is not an id/,
  );
  assert.match(
    diagramProblems({
      kind: 'flow',
      title: 'x',
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'a', label: 'B' },
      ],
    })[0],
    /used twice/,
  );
  assert.match(
    diagramProblems({ ...DIAGRAMS.sequence, spans: [{ from: 2, to: 9, label: 'x' }] })[0],
    /span must name messages 1 to 3/,
  );
  assert.match(
    diagramProblems({ kind: 'sequence', title: 'x', lanes: [{ id: 'a', label: 'A' }], messages: [] }).join(),
    /two lanes/,
  );
  assert.match(
    diagramProblems({ kind: 'state', title: 'x', states: [{ id: 's', label: 'S' }], initial: 'z' })[0],
    /initial/,
  );
  assert.match(diagramProblems({ kind: 'svg', title: 'x' })[0], /needs svg/);
  const r = evidenceRecord(
    { number: 4, title: 'Edit', pr: 9, fixRounds: 0 },
    {
      status: 'pass',
      summary: 's',
      cases: [{ id: 'H1', kind: 'happy', text: 't', check: 'unit', result: 'pass', proof: 'p' }],
      diagrams: [DIAGRAMS.text, { kind: 'tree', title: 'no root' }],
    },
    'x.md',
  );
  assert.equal(r.diagrams.length, 1);
  assert.deepEqual(r.found, ['left out diagram 2: a tree needs a root']);
});

test('each kind renders theme-aware SVG with numbered steps, labelled arrows and file:line', () => {
  const html = Object.values(DIAGRAMS).map((d, i) => renderDiagram(d, i));
  for (const h of html.slice(0, 5)) {
    assert.match(h, /^<figure class="fig" id="diagram-\d"><h3>/);
    assert.match(h, /<svg class="dg" viewBox="0 0 \d+ \d+"/);
    assert.doesNotMatch(h, /#[0-9a-f]{6}|rgb\(/i, 'colours come from the page’s CSS variables, not the SVG');
  }
  const [flow, seq, layers, state, tree, svg, text] = html;
  assert.match(flow, /<g class="dg-step"><circle[^>]*\/><text[^>]*>1<\/text><\/g>/);
  assert.match(flow, /class="dg-arl"[^>]*>&gt; 300<\/text>/);
  assert.match(flow, /class="dg-box bad"/);
  assert.match(flow, /<title>src\/store\.ts:276<\/title>/);
  assert.match(flow, /Explains <a href="#case-H3">H3<\/a>/);
  assert.match(seq, /class="dg-life"/);
  assert.match(seq, /class="dg-span"[\s\S]*shape from the contract, not captured/);
  assert.match(seq, /class="dg-msg back"/);
  assert.match(layers, /class="dg-layer"[\s\S]*Browser[\s\S]*AWS/);
  assert.match(layers, />HTTPS<\/text>/);
  assert.match(state, /class="dg-start"/);
  assert.match(state, />Study again<\/text>/);
  assert.match(tree, />\/lookup<\/text>/);
  assert.match(svg, /<rect x="2" y="2" width="96" height="36" fill="var\(--card\)" stroke="currentColor"\/>/);
  assert.match(svg, />A &amp; B<\/text>/);
  assert.match(text, /<pre class="dg-text" tabindex="0">UI -&gt; store -&gt; API\n {3}\\-&gt; memory<\/pre>/);
  // Labels are text, never markup.
  const evil = renderDiagram({ kind: 'flow', title: '<b>t</b>', nodes: [{ id: 'a', label: '<script>x</script>' }] }, 9);
  assert.doesNotMatch(evil, /<script>|<b>/);
});

test('the SVG sanitiser keeps an allow-list and drops scripts, handlers, external references and foreignObject', () => {
  const hostile = [
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 10 10">',
    '<script>alert(2)</script>',
    '<foreignObject><div onclick="x()">html</div></foreignObject>',
    '<style>@import url(https://evil.example/x.css)</style>',
    '<image href="https://evil.example/p.png"/>',
    '<use href="#a"/>',
    '<a href="javascript:alert(3)"><rect width="5" height="5"/></a>',
    '<rect width="5" height="5" fill="url(https://evil.example/#g)" style="fill:red" onmouseover="y()"/>',
    '<rect width="5" height="5" fill="url(#ok)" stroke="jav&#x61;script:alert(4)"/>',
    '<path d="M0 0 L10 10" class="dg-ar" transform="rotate(45 5 5)"/>',
    '<text x="1" y="9">&lt;b&gt; ok</text>',
    '<!-- <script>alert(5)</script> -->',
    '<![CDATA[<script>alert(6)</script>]]>',
    '</svg><script>alert(7)</script><rect width="1"/>',
  ].join('');
  const { svg, dropped } = sanitizeSvg(hostile);
  assert.ok(svg);
  assert.doesNotMatch(
    svg.replace(' xmlns="http://www.w3.org/2000/svg"', ''),
    /script|onload|onclick|onmouseover|foreignObject|style|image|<use|href|https?:|evil|alert/i,
  );
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 10 10">/);
  assert.match(svg, /<rect width="5" height="5" fill="url\(#ok\)"\/>/);
  assert.match(svg, /<path d="M0 0 L10 10" class="dg-ar" transform="rotate\(45 5 5\)"\/>/);
  assert.match(svg, /<text x="1" y="9">&lt;b&gt; ok<\/text><\/svg>$/, 'nothing after the root closes');
  for (const what of [
    '<script>',
    'onload=',
    '<foreignObject>',
    '<style>',
    '<image>',
    '<use>',
    '<a>',
    'style= on <rect>',
  ])
    assert.ok(
      dropped.some((d) => d.startsWith(what)),
      what,
    );
  assert.ok(dropped.some((d) => /fill= on <rect>: an external url\(\)/.test(d)));
  assert.ok(
    dropped.some((d) => /stroke= on <rect>: a script/.test(d)),
    'a character reference cannot hide javascript:',
  );
  // No root <svg>, or too big: nothing is shown.
  assert.equal(sanitizeSvg('<div><svg></svg></div>').svg, null);
  assert.equal(sanitizeSvg(`<svg>${'x'.repeat(200_001)}</svg>`).svg, null);
  // A pathological tag ends quickly.
  const t0 = Date.now();
  sanitizeSvg(`<svg><rect ${'a="1" '.repeat(20_000)}`);
  assert.ok(Date.now() - t0 < 2000);
});

test('the score is counted from the cases; an open finding keeps a case from passing; partial needs its gap', () => {
  const cases = settledCases(
    [
      { id: 'H1', result: 'pass' },
      { id: 'A2', result: 'pass' },
      { id: 'H8', result: 'manual' },
      { id: 'W2', result: 'partial' },
      { id: 'F1', result: 'fail' },
    ],
    [{ text: 'the error line mounts with its text', where: 'Editor.tsx:212', cases: ['A2'] }],
  );
  assert.deepEqual(
    cases.map((c) => c.result),
    ['pass', 'partial', 'for-you', 'partial', 'fail'],
  );
  assert.equal(cases[1].gap, 'open review finding (Editor.tsx:212): the error line mounts with its text');
  assert.equal(cases[3].gap, 'the Verifier named no gap');
  assert.deepEqual(scoreOf(cases), { pass: 1, partial: 2, forYou: 1, fail: 1, total: 5 });
  assert.match(
    weakProofAsk([{ id: 'W2', check: 'unit', result: 'partial' }]),
    /^W2 is `partial` with no `gap`\. Name in `gap` the test or proof that is missing/,
  );
});

test('a screenshot this run took that no case names is asked about once, then fails the run', async (t) => {
  const now = Date.now();
  assert.deepEqual(
    orphanShots(
      [
        { name: 'old.png', mtimeMs: now - 60_000 },
        { name: 'h1.png', mtimeMs: now },
        { name: 'stray.png', mtimeMs: now },
        { name: 'notes.txt', mtimeMs: now },
      ],
      now - 1,
      [{ shots: ['h1.png'] }],
    ),
    ['stray.png'],
  );

  const answer = (shots) => ({
    status: 'pass',
    summary: 'Passed.',
    evidence: 'H1 passed.',
    cases: [{ id: 'H1', kind: 'happy', text: 'the list', check: 'unit', result: 'pass', proof: 'test H1', shots }],
  });
  const f = await factory({
    planner: [{ status: 'ready', summary: 'A list.', impact: 'low' }],
    builder: [
      { status: 'built', summary: 'Built it.', pr: 7 },
      { status: 'fixed', summary: 'Nothing to change.' },
    ],
    reviewer: [
      { status: 'clean', summary: 'Clean.' },
      { status: 'clean', summary: 'Clean.' },
    ],
    verifier: [answer([]), answer([]), answer(['stray.png'])],
  });
  t.after(f.close);
  // A picture written during the run (its time is in the future, so it counts as this run's) that no case names.
  const dir = path.join(f.proj, '.factory', 'evidence', '1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stray.png'), 'png');
  const later = new Date(Date.now() + 3_600_000);
  fs.utimesSync(path.join(dir, 'stray.png'), later, later);
  await f.run();
  await f.until('merge');
  const verifiers = f.sessions().filter((s) => s.agent === 'verifier');
  assert.match(verifiers[1].prompt, /This run took stray\.png, but no case names it\./);
  const builders = f.sessions().filter((s) => s.agent === 'builder');
  assert.equal(builders.length, 2, 'the run failed and went back');
  assert.match(builders[1].prompt, /screenshot stray\.png belongs to no case/);
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'evidence.json'), 'utf8'));
  assert.deepEqual(record.cases[0].shots, ['stray.png'], 'the third run named it');
  assert.equal(record.status, 'pass');
});

// ---------- a diagram by default (noDiagram, the warning) ----------
const cardX = { number: 7, title: 'Sign-up marker', pr: 3, fixRounds: 0 };
const answerX = (extra = {}) => ({
  status: 'pass',
  summary: 's',
  cases: [{ id: 'H1', kind: 'happy', text: 't', check: 'unit', result: 'pass', proof: 'p' }],
  ...extra,
});
const recordX = (extra, files) =>
  evidenceRecord(cardX, answerX(extra), 'x.md', new Date('2026-12-14T10:00:00Z'), files);
const WARNING = 'No diagram for a change across several areas';

test('the schema accepts a noDiagram reason and rejects an empty or long one', () => {
  const ok = recordX({ noDiagram: 'A copy change in one catalog.' });
  assert.equal(ok.noDiagram, 'A copy change in one catalog.');
  assert.deepEqual(checkText(JSON.stringify(ok, null, 2), { json: true }).problems, []);
  const bad = (v) => checkText(JSON.stringify({ ...ok, noDiagram: v }, null, 2), { json: true }).problems;
  assert.ok(bad('').length);
  assert.ok(bad('x'.repeat(201)).length);
  assert.ok(bad(3).length);
});

test('the report shows the noDiagram reason as one quiet line, and nothing when there is neither', async () => {
  const { renderReport } = await import('../dist/report.js');
  const opts = { shot: (f) => f };
  const html = renderReport(recordX({ noDiagram: 'Copy only <b>' }), opts);
  assert.match(html, /How it works<\/h2><p class="sub">No diagram: Copy only &lt;b&gt;<\/p>/);
  assert.doesNotMatch(renderReport(recordX({}), opts), /How it works|No diagram/);
  const withDiagram = renderReport(recordX({ diagrams: [DIAGRAMS.text], noDiagram: 'ignored' }), opts);
  assert.doesNotMatch(withDiagram, /No diagram:/);
});

test('a change across several areas with no diagram and no reason gets a warning, never a failure', () => {
  const multi = ['apps/api/src/a.py', 'apps/web/src/b.ts', 'infra/terraform/c.tf'];
  const r = recordX({}, multi);
  assert.deepEqual(r.found, [WARNING]);
  assert.equal(r.status, 'pass');
  assert.deepEqual(checkText(JSON.stringify(r, null, 2), { json: true }).problems, []);
  assert.deepEqual(recordX({}, ['apps/web/src/i18n/en.ts', 'apps/web/src/i18n/vi.ts', 'README.md']).found, []);
  assert.deepEqual(recordX({}, ['apps/api/a.py', 'docs/guide.md', 'package.json']).found, []);
  assert.deepEqual(recordX({ noDiagram: 'A rename.' }, multi).found, []);
  assert.deepEqual(recordX({ diagrams: [DIAGRAMS.text] }, multi).found, []);
  assert.deepEqual(recordX({}).found, []);
});
