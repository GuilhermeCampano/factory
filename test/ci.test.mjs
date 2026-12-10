// CI runs the e2e tests in Playwright's own image, the one the screenshot baselines were made in. The image's
// browser must be the one @playwright/test drives, so its tag has to follow the package's version.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { factory } from './fakes/factory.mjs';

const root = path.join(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the Playwright image in CI matches @playwright/test, pinned exactly', () => {
  const want = pkg.devDependencies['@playwright/test'];
  assert.match(want, /^\d+\.\d+\.\d+$/, 'pin @playwright/test to one version: the image tag must match it');
  for (const file of ['ci.yml', 'e2e-baselines.yml']) {
    const yml = fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8');
    const tags = [...yml.matchAll(/mcr\.microsoft\.com\/playwright:v([\d.]+)-/g)].map((m) => m[1]);
    assert.ok(tags.length > 0, `${file} runs in the Playwright image`);
    for (const tag of tags) assert.equal(tag, want, `${file} uses Playwright ${tag}, package.json ${want}`);
  }
});

test('the board loads its fonts from the factory, not from a CDN', () => {
  for (const page of ['index.html', 'evidence.html']) {
    const html = fs.readFileSync(path.join(root, 'public', page), 'utf8');
    assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/, page);
    assert.match(html, /href="\/vendor\/fonts\.css"/, page);
  }
});

test('the server serves the fonts, and only font files of its own packages', async () => {
  const f = await factory({ planner: [] });
  try {
    const css = await fetch(f.url + '/vendor/fonts.css');
    assert.equal(css.headers.get('content-type'), 'text/css');
    const text = await css.text();
    for (const family of ['Atkinson Hyperlegible Next', 'Atkinson Hyperlegible Mono'])
      assert.ok(text.includes(`font-family: '${family}'`), family);
    const urls = [...text.matchAll(/url\((\/vendor\/fonts\/[^)]+\.woff2)\)/g)].map((m) => m[1]);
    assert.ok(urls.length >= 4);
    const font = await fetch(f.url + urls[0]);
    assert.equal(font.status, 200);
    assert.equal(font.headers.get('content-type'), 'font/woff2');
    for (const bad of [
      '/vendor/fonts/atkinson-hyperlegible-next/..%2Fpackage.json',
      '/vendor/fonts/atkinson-hyperlegible-next/../../package.json',
      '/vendor/fonts/left-pad/index.woff2',
      '/vendor/fonts/atkinson-hyperlegible-next/missing.woff2',
    ])
      assert.notEqual((await fetch(f.url + bad)).headers.get('content-type'), 'font/woff2', bad);
  } finally {
    f.close();
  }
});
