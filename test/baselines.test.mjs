// Before / after (factory.json `evidence.baselines`, src/baselines.ts): the screenshot baselines a PR changes, read
// from git (merge-base against head), phone screens first, capped, copied into the evidence folder and drawn in the
// report next to each other; nothing at all when the setting is unset or no baseline changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  baselineConfig,
  baselineOrder,
  baselineShots,
  collectBaselines,
  isBaselineShot,
  pickBaselines,
  screensLine,
} from '../dist/baselines.js';
import { otherShots } from '../dist/evidence.js';
import { prBody } from '../dist/prbody.js';
import { baselinesSection, renderReport } from '../dist/report.js';
import { configProblems } from '../dist/settings.js';

const SNAP = 'web/e2e/visual.spec.ts-snapshots';
const CONF = { paths: ['web/e2e/**/*-snapshots/*.png'], exclude: ['web/e2e/**/design-system-*.png'] };
const shot = (f) => `/api/shot?f=${f}`;

/** A repo with `main` holding the base baselines and `feature` (checked out) changing them. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-baselines-'));
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' }).toString();
  const put = (f, body) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), body);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Test');
  put(`${SNAP}/texts-desktop-chromium-linux.png`, 'texts desktop v1');
  put(`${SNAP}/texts-phone-chromium-linux.png`, 'texts phone v1');
  put(`${SNAP}/old-phone-chromium-linux.png`, 'old phone');
  put(`${SNAP}/design-system-phone-chromium-linux.png`, 'board v1');
  put(`${SNAP}/same-desktop-chromium-linux.png`, 'unchanged');
  put('web/src/app.ts', 'v1');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feature');
  put(`${SNAP}/texts-desktop-chromium-linux.png`, 'texts desktop v2');
  put(`${SNAP}/texts-phone-chromium-linux.png`, 'texts phone v2');
  put(`${SNAP}/study-mobile-chromium-linux.png`, 'study mobile new');
  put(`${SNAP}/design-system-phone-chromium-linux.png`, 'board v2');
  put('web/src/app.ts', 'v2');
  put('docs/shot.png', 'not a baseline');
  fs.rmSync(path.join(root, SNAP, 'old-phone-chromium-linux.png'));
  git('add', '-A');
  git('commit', '-q', '-m', 'change');
  return { root, git, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'factory-evidence-')) };
}

test('phone and mobile screens come first, then the rest, by file name', () => {
  const files = ['a/z-desktop.png', 'b/texts-phone.png', 'a/b-desktop.png', 'c/study-mobile.png', 'a/a-phone.png'];
  assert.deepEqual(files.sort(baselineOrder), [
    'a/a-phone.png',
    'c/study-mobile.png',
    'b/texts-phone.png',
    'a/b-desktop.png',
    'a/z-desktop.png',
  ]);
});

test('the picked baselines: matching globs, not excluded, images only, capped at max with every one counted', () => {
  const ns = [
    ['M', `${SNAP}/b-desktop.png`],
    ['A', `${SNAP}/c-phone.png`],
    ['D', `${SNAP}/a-desktop.png`],
    ['M', `${SNAP}/design-system-phone.png`],
    ['M', `${SNAP}/notes.txt`],
    ['M', 'docs/x.png'],
  ]
    .flat()
    .join('\0');
  const all = pickBaselines(`${ns}\0`, baselineConfig(CONF));
  assert.equal(all.total, 3);
  assert.deepEqual(all.picked, [
    { file: `${SNAP}/c-phone.png`, change: 'new' },
    { file: `${SNAP}/a-desktop.png`, change: 'removed' },
    { file: `${SNAP}/b-desktop.png`, change: 'changed' },
  ]);
  const capped = pickBaselines(`${ns}\0`, baselineConfig({ ...CONF, max: 2 }));
  assert.equal(capped.total, 3);
  assert.equal(capped.picked.length, 2);
});

test('the setting is off without a glob', () => {
  assert.equal(baselineConfig(undefined), null);
  assert.equal(baselineConfig({ paths: [] }), null);
  assert.equal(baselineConfig({ paths: ['x/*.png'] }).max, 40);
});

test('the pairs come from git: the merge-base before, the head after, new and removed said as such', async () => {
  const { root, git, dir } = fixture();
  // Main moves on after the branch: its later images are not the "before".
  git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(root, SNAP, 'texts-phone-chromium-linux.png'), 'texts phone on main later');
  git('commit', '-q', '-am', 'main later');
  git('checkout', '-q', 'feature');
  fs.writeFileSync(path.join(dir, 'baseline-09-after.png'), 'an earlier run');
  fs.writeFileSync(path.join(dir, 'H1-list.png'), 'a case shot');

  const b = await collectBaselines(root, 'main', dir, baselineConfig(CONF));
  assert.equal(b.total, 4);
  assert.equal(b.leftOut, 0);
  assert.equal(b.head, git('rev-parse', 'feature').trim());
  assert.equal(b.base, git('merge-base', 'main', 'feature').trim());
  assert.deepEqual(
    b.pairs.map((p) => [p.file.split('/').pop(), p.change, p.before, p.after]),
    [
      ['old-phone-chromium-linux.png', 'removed', 'baseline-01-before.png', undefined],
      ['study-mobile-chromium-linux.png', 'new', undefined, 'baseline-02-after.png'],
      ['texts-phone-chromium-linux.png', 'changed', 'baseline-03-before.png', 'baseline-03-after.png'],
      ['texts-desktop-chromium-linux.png', 'changed', 'baseline-04-before.png', 'baseline-04-after.png'],
    ],
  );
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  assert.equal(read('baseline-03-before.png'), 'texts phone v1');
  assert.equal(read('baseline-03-after.png'), 'texts phone v2');
  assert.equal(read('baseline-01-before.png'), 'old phone');
  assert.equal(fs.existsSync(path.join(dir, 'baseline-09-after.png')), false, "an earlier run's image is removed");
  assert.equal(fs.existsSync(path.join(dir, 'H1-list.png')), true);
  assert.deepEqual(baselineShots(b).sort(), fs.readdirSync(dir).filter(isBaselineShot).sort());
  assert.deepEqual(otherShots(fs.readdirSync(dir), []), ['H1-list.png'], 'never "other" or orphan screenshots');

  const capped = await collectBaselines(root, 'main', dir, baselineConfig({ ...CONF, max: 1 }));
  assert.equal(capped.pairs.length, 1);
  assert.equal(capped.leftOut, 3);
  assert.deepEqual(fs.readdirSync(dir).filter(isBaselineShot).sort(), ['baseline-01-before.png']);
});

test('no matching baseline changed: no pairs and no images', async () => {
  const { root, dir } = fixture();
  fs.writeFileSync(path.join(dir, 'baseline-01-before.png'), 'stale');
  assert.equal(await collectBaselines(root, 'main', dir, baselineConfig({ paths: ['nothing/**/*.png'] })), null);
  assert.deepEqual(fs.readdirSync(dir).filter(isBaselineShot), []);
});

const RECORD = {
  base: 'a'.repeat(40),
  head: 'b'.repeat(40),
  total: 5,
  leftOut: 2,
  pairs: [
    {
      file: `${SNAP}/texts-phone.png`,
      change: 'changed',
      before: 'baseline-01-before.png',
      after: 'baseline-01-after.png',
    },
    { file: `${SNAP}/study-phone.png`, change: 'new', after: 'baseline-02-after.png' },
    { file: `${SNAP}/old-desktop.png`, change: 'removed', before: 'baseline-03-before.png' },
  ],
};

test('the report shows each pair side by side, labelled, with new, removed and the left-out count', () => {
  const html = baselinesSection(RECORD, { shot });
  assert.match(html, /<h2 id="beforeafter">Before \/ after<\/h2>/);
  assert.match(html, /5 screenshot baselines change in this PR, phone first/);
  assert.match(html, /2 more are left out/);
  assert.match(html, /<code>aaaaaaa<\/code>/);
  assert.equal((html.match(/class="bapair"/g) ?? []).length, 3);
  assert.equal((html.match(/>Before \(base\)<\/figcaption>/g) ?? []).length, 3);
  assert.equal((html.match(/>After \(PR\)<\/figcaption>/g) ?? []).length, 3);
  assert.match(html, /<code>texts-phone\.png<\/code>/);
  assert.match(html, /src="\/api\/shot\?f=baseline-01-before\.png"/);
  assert.match(html, /New screen: no baseline on the base branch/);
  assert.match(html, /Removed by this PR/);
  assert.ok(html.indexOf('texts-phone.png') < html.indexOf('old-desktop.png'), 'in the record order');
});

test('the section is absent without baselines, and drawn before the cases when present', () => {
  assert.equal(baselinesSection(undefined, { shot }), '');
  assert.equal(baselinesSection({ ...RECORD, pairs: [] }, { shot }), '');
  const base = { number: 7, title: 'T', cases: [{ id: 'H1', text: 'x', result: 'pass' }] };
  assert.doesNotMatch(renderReport(base, { shot }), /Before \/ after/);
  const html = renderReport({ ...base, baselines: RECORD }, { shot });
  assert.ok(html.indexOf('id="beforeafter"') > 0 && html.indexOf('id="beforeafter"') < html.indexOf('id="cases"'));
});

test('a file name is escaped in the report', () => {
  const html = baselinesSection(
    { ...RECORD, pairs: [{ file: 'x/<img src=x>.png', change: 'new', after: 'baseline-01-after.png' }] },
    { shot },
  );
  assert.doesNotMatch(html, /<img src=x>/);
});

test('the PR body and the hand-off say how many screens change', () => {
  assert.equal(screensLine(undefined), '');
  assert.equal(screensLine({ total: 1 }), '1 screen changes: see Before / after in the evidence report.');
  const line = screensLine(RECORD);
  assert.equal(line, '5 screens change: see Before / after in the evidence report.');
  const body = prBody({
    issue: 3,
    notes: { does: 'Moves the list.', beforeAfter: 'The list moves up.' },
    screens: line,
  });
  assert.match(
    body,
    /## Before and after\n\n5 screens change: see Before \/ after in the evidence report\.\n\nThe list/,
  );
  assert.doesNotMatch(prBody({ issue: 3, notes: { does: 'Moves the list.' } }), /Before and after/);
});

test('factory.json takes evidence.baselines and refuses one without paths', () => {
  const ok = {
    repo: 'o/r',
    evidence: { baselines: { paths: ['web/**/*.png'], exclude: ['web/**/big.png'], max: 10 } },
  };
  assert.deepEqual(configProblems(ok), []);
  assert.notDeepEqual(configProblems({ repo: 'o/r', evidence: { baselines: { exclude: ['x'] } } }), []);
  assert.notDeepEqual(configProblems({ repo: 'o/r', evidence: { baselines: { paths: ['x'], max: 0 } } }), []);
});
