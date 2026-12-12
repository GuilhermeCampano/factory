// The mockup step's checker (PLAN-12, src/mockups.ts): every screen EXPERIENCE gives the epic, in every state of its
// States table, at 390 and 1280; two or three layouts with one recommended; an art-direction board; the epic links the
// page; and no app code changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { checkMockups, extrasGaps, framesOf, outcomeOf } from '../dist/mockups.js';

const EPIC = (row) => `---
format: factory/epic@1
code: PAY
title: Payments
status: mockups
impact: high
created: 2026-12-02
updated: 2026-12-07
---
# Payments

## Idea

Sellers get paid on time.

## Steps

| Step | Status | Artifact | Outcome |
| --- | --- | --- | --- |
| UX | done | [EXPERIENCE](../product/EXPERIENCE.md#payouts) | Option B |
| Mockups | current | ${row} | |

## Decisions

None yet.

## Open questions

None.
`;

const EXPERIENCE = `---
format: factory/experience@1
status: current
epics: [PAY, BOOK]
updated: 2026-12-04
---
# Experience

## Screens

### Payouts
Stories: PAY-01, PAY-02

| State | What the user sees | What they can do |
| --- | --- | --- |
| Normal | the next payout on top | open one |
| Empty | "No payouts yet" | set a schedule |
| Signed out | n/a: the page needs an account | |

### Payout detail
Stories: PAY-03

| State | What the user sees | What they can do |
| --- | --- | --- |
| Normal | the amount and each share | go back |
| Failed | "We could not load it" with Retry | retry |

### Bookings
Stories: BOOK-01

| State | What the user sees | What they can do |
| --- | --- | --- |
| Normal | the list | book |
`;

const frame = (label) => `<figure data-frame="${label}"><div class="screen"></div></figure>`;
const PAGE = (labels) => `<!doctype html><html><head><style>.a{}</style></head><body>
<h2>Option A</h2><p>One list. Recommended: fewer taps.</p><h2>Option B</h2><p>Cards.</p>
<h2>Art direction</h2>
${labels.map(frame).join('\n')}
<figcaption>Payout detail &middot; Failed &middot; 1280</figcaption>
</body></html>`;
const ALL = [
  'Payouts · Normal · 390',
  'Payouts · Normal · 1280',
  'Payouts · Empty · 390',
  'Payouts · Empty · 1280',
  'Payout detail · Normal · 390',
  'Payout detail · Normal · 1280',
  'Payout detail · Failed · 390',
];

function repo(labels = ALL, row = '[PAY mockups](pay/mockups/index.html)') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mockups-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('docs/epics/pay.md', EPIC(row));
  put('docs/product/EXPERIENCE.md', EXPERIENCE);
  put('docs/epics/pay/mockups/index.html', PAGE(labels));
  return root;
}

test('frame labels come from captions and data-frame attributes, entities and case aside', () => {
  const f = framesOf(PAGE(['Payouts · Empty · 390']));
  assert.ok(f.has('payouts|empty|390'));
  assert.ok(f.has('payout detail|failed|1280'));
  assert.equal(f.size, 2);
  assert.ok(framesOf('<p>Payouts   ·  Normal ·  390</p>').has('payouts|normal|390'));
  assert.equal(framesOf('<script>"A · b · 390"</script>').size, 0);
});

test('the page needs two or three layouts, one recommended, and an art-direction board', () => {
  assert.deepEqual(extrasGaps(PAGE([])), []);
  assert.deepEqual(extrasGaps('<p>Option A</p>'), [
    'the page offers fewer than two layouts (label them "Option A", "Option B")',
    'no layout is marked "Recommended"',
    'no art-direction board (a section titled "Art direction")',
  ]);
  assert.match(extrasGaps('Option A Option B Option C Option D Recommended Art direction')[0], /4 layouts/);
});

test("a complete page passes, and only the epic's screens and states count", () => {
  const x = checkMockups(repo(), 'pay');
  assert.deepEqual(x.gaps, []);
  assert.deepEqual(x.screens, [
    { name: 'Payouts', states: ['Normal', 'Empty'] },
    { name: 'Payout detail', states: ['Normal', 'Failed'] },
  ]);
  assert.equal(outcomeOf(x), '2 screens, 2 states each, phone and desktop');
});

test('every missing frame, a missing page and a missing link are named', () => {
  const x = checkMockups(repo(ALL.slice(1), ''), 'pay');
  assert.deepEqual(x.gaps, ['missing frame: Payouts · Normal · 390', "the epic's Mockups row does not link the page"]);
  const root = repo();
  fs.rmSync(path.join(root, 'docs/epics/pay/mockups'), { recursive: true });
  assert.deepEqual(checkMockups(root, 'pay').gaps, ['no mockups page at docs/epics/pay/mockups/index.html']);
  assert.equal(checkMockups(root, 'nope'), null);
});

test('the CLI, an artifact page saved elsewhere, and app code changed since the base', () => {
  const root = repo();
  const cli = (...a) =>
    spawnSync('node', [path.resolve('dist/server.js'), 'mockups', ...a], { cwd: root, encoding: 'utf8' });
  let r = cli('pay');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /complete\. 2 screens, 2 states each, phone and desktop\./);
  const saved = path.join(os.tmpdir(), `artifact-${String(process.pid)}.html`);
  fs.writeFileSync(saved, PAGE(ALL.slice(0, 2)));
  r = cli('pay', '--page', saved);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /5 gaps/);
  assert.match(r.stderr, /- missing frame: Payouts · Empty · 390/);
  assert.equal(cli().status, 2);
  assert.equal(cli('nope').status, 2);
  // On a branch: docs only passes; a change to app code is named.
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  git('checkout', '-q', '-b', 'epic/pay');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'mockups');
  assert.equal(cli('pay', '--base', 'main').status, 0);
  fs.writeFileSync(path.join(root, 'index.html'), '<p>changed</p>');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'oops');
  r = cli('pay', '--base', 'main');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /app code changed: index\.html/);
});

test('a rendered image in the epic folder is a gap: frames live outside git (ADR 0008)', () => {
  const root = repo();
  assert.deepEqual(checkMockups(root, 'pay').gaps, []);
  fs.writeFileSync(path.join(root, 'docs/epics/pay/mockups/payouts-empty-390.png'), 'png');
  fs.writeFileSync(path.join(root, 'docs/epics/pay/mockups/frame.svg'), '<svg/>');
  const gaps = checkMockups(root, 'pay').gaps;
  assert.equal(gaps.length, 1);
  assert.match(gaps[0], /image in the repo: docs\/epics\/pay\/mockups\/payouts-empty-390\.png .*factory design push/);
});
