import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// The format reference is a contract: the schemas and `factory validate` are built from it.
// These checks keep every page complete and the index in step with the pages.
const dir = 'docs/format';
const pages = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.md') && f !== 'README.md')
  .sort();
const index = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');

const headings = (md) =>
  md
    .replace(/^```[\s\S]*?^```/gm, '')
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) => l.slice(3).trim());

test('the index lists every page, and every page it lists exists', () => {
  const linked = [...index.matchAll(/\]\(([a-z-]+\.md)\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(linked)].sort(), pages);
  assert.equal(pages.length, 10);
});

test('every page has its fields, its sections and a full example', () => {
  for (const p of pages) {
    const md = fs.readFileSync(path.join(dir, p), 'utf8');
    const h = headings(md);
    assert.ok(h.includes('Frontmatter') || h.includes('Fields'), `${p}: no Frontmatter or Fields section`);
    assert.ok(h.includes('Example'), `${p}: no Example section`);
    if (h.includes('Frontmatter')) assert.ok(h.includes('Sections'), `${p}: no Sections table`);
    const example = md.slice(md.indexOf('## Example'));
    assert.match(example, /```/, `${p}: the example has no code block`);
  }
});

test('every Markdown example names its format version, and it has every required section the page lists', () => {
  for (const p of pages) {
    const md = fs.readFileSync(path.join(dir, p), 'utf8');
    if (!headings(md).includes('Sections')) continue;
    const kind = p.replace('.md', '');
    const example = md.slice(md.indexOf('## Example'));
    assert.match(example, new RegExp(`format: factory/${kind}@1`), `${p}: the example lacks format: factory/${kind}@1`);
    const table = md.slice(md.indexOf('## Sections'), md.indexOf('## Example'));
    const listed = [...table.matchAll(/^\| `## ([^`]+)` \| yes \|/gm)].map((m) => m[1]);
    assert.ok(listed.length > 0, `${p}: the Sections table lists no required headings`);
    const inExample = [...example.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim()).filter((s) => s !== 'Example');
    for (const s of listed) assert.ok(inExample.includes(s), `${p}: the example has no ## ${s}`);
  }
});
