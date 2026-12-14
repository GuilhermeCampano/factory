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
  assert.equal(pages.length, 11);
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

// ---------- the schemas (FMT-02) ----------
const { checkText, KINDS } = await import('../dist/format.js');
const { readSpecLog, renderRound, renderRunResult } = await import('../dist/speclog.js');
const { evidenceRecord } = await import('../dist/evidence.js');

const exampleOf = (kind) => {
  const md = fs.readFileSync(path.join(dir, `${kind}.md`), 'utf8');
  const m = /^## Example\s*\n+(`{3,})(markdown|json)\n([\s\S]*?)\n\1$/m.exec(md);
  assert.ok(m, `${kind}.md: no example block`);
  return { json: m[2] === 'json', text: m[3] + '\n' };
};

test('every example in docs/format passes its schema', () => {
  for (const kind of KINDS) {
    const { json, text } = exampleOf(kind);
    const r = checkText(text, { json });
    assert.equal(r.kind, kind);
    assert.deepEqual(r.problems, [], `${kind}: ${JSON.stringify(r.problems)}`);
  }
});

const spec = exampleOf('spec').text;
const problems = (text, opts) => checkText(text, opts).problems;
const lineOf = (text, needle) => text.split('\n').findIndex((l) => l.includes(needle)) + 1;

test('a spec with a missing or unknown status fails on the status line, naming the rule', () => {
  const unknown = spec.replace('status: done', 'status: reviewing');
  const [p, ...rest] = problems(unknown);
  assert.equal(rest.length, 0);
  assert.equal(p.line, lineOf(unknown, 'status: reviewing'));
  assert.equal(p.rule, 'spec#/properties/status/enum');
  assert.match(p.message, /planned, building, in-review, verifying, done, stopped/);

  const missing = spec.replace('status: done\n', '');
  assert.deepEqual(
    problems(missing).map((x) => [x.rule, x.message]),
    [['spec#/required', 'missing required field `status`']],
  );
});

test('a spec needs its baseline as a quoted SHA and a whole review_round', () => {
  const p = problems(
    spec.replace("baseline: '4f2c9e1'", 'baseline: 4e12').replace('review_round: 2', 'review_round: -1'),
  );
  assert.deepEqual(
    p.map((x) => x.rule),
    ['common#/$defs/sha/type', 'spec#/properties/review_round/minimum'],
  );
});

test('a file without a format, an old one and a newer one say what to do', () => {
  const none = problems(spec.replace('format: factory/spec@1\n', ''), { kind: 'spec' });
  assert.equal(none[0].rule, 'format/version');
  assert.match(none[0].message, /before v1 \(migrate it to factory\/spec@1\)/);
  assert.match(problems(spec.replace('spec@1', 'spec@0'))[0].message, /factory migrate/);
  assert.match(problems(spec.replace('spec@1', 'spec@2'))[0].message, /update the factory/);
  assert.equal(problems('# no frontmatter\n')[0].rule, 'format/frontmatter');
  assert.equal(problems('---\nformat: [oops\n---\n')[0].rule, 'format/yaml');
  assert.equal(
    problems(spec.replace('format: factory/spec@1\ncode: PAY-03', 'code: PAY-03\nformat: factory/spec@1'))[0].rule,
    'format/first-key',
  );
  assert.equal(problems(spec.replace('impact: high', 'impact: high\nowner: gui'))[0].message, 'unknown field `owner`');
});

test('conditional fields: a decided forge needs a verdict, an approved retro an acceptance, a ready epic its issue', () => {
  const forge = exampleOf('forge').text;
  assert.equal(problems(forge.replace(/verdict: \w+\n/, ''))[0].message, 'missing required field `verdict`');
  const retro = exampleOf('retro')
    .text.replace(/status: \w+/, 'status: approved')
    .replace(/acceptance: [\w-]+\n/, '');
  assert.equal(problems(retro)[0].message, 'missing required field `acceptance`');
  const epic = exampleOf('epic')
    .text.replace(/status: \w+/, 'status: ready')
    .replace(/issue: .*\n/, '');
  assert.equal(problems(epic)[0].message, 'missing required field `issue`');
});

test('the Review log and Run result are read into JSON and checked line by line', () => {
  const { log, problems: none } = readSpecLog(spec);
  assert.deepEqual(none, []);
  assert.equal(log.reviewLog.length, 2);
  assert.deepEqual(log.reviewLog[0].reviewers, ['blind', 'edge cases', 'verification gap', 'acceptance']);
  assert.equal(log.reviewLog[1].reviewers, 'solo');
  assert.deepEqual(
    log.reviewLog[0].findings.map((f) => [f.id, f.bucket, f.where, f.verdict]),
    [
      ['B1', 'blocker', 'src/jobs/payouts.ts:41', 'fixed'],
      ['N1', 'nit', 'src/db/payouts.ts:12', 'posted'],
      ['D1', 'pre-existing', 'src/checkout/charge.ts:88', 'logged as DW-7'],
    ],
  );
  assert.deepEqual(
    { ...log.runResult, line: 0 },
    { line: 0, score: '7 / 7 passed', pr: '#31', evidence: '.factory/evidence/21/evidence.json', fixRounds: 1 },
  );

  const badBucket = spec.replace('[nit]', '[minor]');
  const [b] = problems(badBucket);
  assert.equal(b.line, lineOf(badBucket, '[minor]'));
  assert.match(b.message, /bucket must be one of: blocker, question, nit, deferred, pre-existing/);

  // An arrow inside the finding's text (a menu path, a redirect) is text: the verdict follows the last arrow.
  const arrowInText = spec.replace('→ posted', 'via Actions → Refresh baselines → posted');
  assert.deepEqual(problems(arrowInText), []);
  assert.equal(readSpecLog(arrowInText).log.reviewLog[0].findings[1].verdict, 'posted');
  assert.match(readSpecLog(arrowInText).log.reviewLog[0].findings[1].text, /via Actions → Refresh baselines$/);

  const badVerdict = spec.replace('→ posted', '→ maybe');
  assert.equal(problems(badVerdict)[0].line, lineOf(badVerdict, '→ maybe'));

  const noFixed = spec.replace('Fixed: nothing', '');
  assert.match(problems(noFixed)[0].message, /round 2 has no `Fixed:` line/);
  const skipped = spec.replace('### Round 2', '### Round 3');
  assert.match(problems(skipped)[0].message, /round 3 should be round 2/);
  const noScore = spec.replace('Score: 7 / 7 passed\n', '');
  assert.match(problems(noScore)[0].message, /no `Score:` line/);
  const oddLine = spec.replace('Fix rounds: 1', 'Fix rounds: 1\nMerged: yes');
  assert.equal(problems(oddLine)[0].line, lineOf(oddLine, 'Merged: yes'));
});

test('a written round and run result read back as they were', () => {
  const round = {
    round: 1,
    date: '2026-12-09',
    reviewers: ['blind', 'acceptance'],
    findings: [
      { id: 'B1', bucket: 'blocker', text: 'no guard', where: 'src/a.ts:3', verdict: 'rejected: covered by AC2' },
    ],
    fixed: 'nothing',
  };
  const run = { score: '3 / 4 passed', pr: '#9', evidence: '.factory/evidence/9/evidence.json', fixRounds: 0 };
  const text = `---\n---\n# x\n\n## Review log\n\n${renderRound(round)}\n\n## Run result\n${renderRunResult(run)}\n`;
  const { log, problems: p } = readSpecLog(text);
  assert.deepEqual(p, []);
  const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'line' ? undefined : v)));
  assert.deepEqual(strip(log), { reviewLog: [round], runResult: run });
});

test('the evidence the factory writes passes the evidence schema, and a bad case names its line', () => {
  const card = { number: 21, title: 'Payout schedule', code: 'PAY-03', pr: 31, fixRounds: 1 };
  const answer = {
    status: 'pass',
    summary: 'Paid once a week.',
    cases: [
      { id: 'H1', kind: 'happy', text: 'paid', check: 'unit', result: 'pass', proof: 'test ok' },
      { id: 'A1', kind: 'edge', text: 'read aloud', check: 'manual', result: 'manual', proof: 'listen' },
    ],
    ran: ['npm test'],
    found: [],
    excerpts: [{ file: 'src/a.ts', why: 'H1', snippet: 'pay()' }],
  };
  const e = evidenceRecord(card, answer, 'docs/specs/issue-21-x.md', new Date('2026-12-09T10:00:00Z'));
  // Counted from the cases; the owner's case is `for-you` (it was written `manual`).
  assert.deepEqual(e.score, { pass: 1, partial: 0, forYou: 1, fail: 0, total: 2 });
  assert.equal(e.cases[1].result, 'for-you');
  const text = JSON.stringify(e, null, 2);
  assert.deepEqual(problems(text, { json: true }), []);

  const bad = text.replace('"kind": "edge"', '"kind": "corner"');
  const [p] = problems(bad, { json: true });
  assert.equal(p.line, lineOf(bad, '"corner"'));
  assert.equal(p.rule, 'evidence#/$defs/case/properties/kind/enum');
  assert.equal(problems('{"format": 3}', { json: true })[0].rule, 'format/version');
  assert.equal(problems('{ nope', { json: true })[0].rule, 'format/json');
});

// ---------- one spec reader (FMT-04) ----------
const { parseSpec } = await import('../dist/spec.js');
const golden = path.join(import.meta.dirname, 'golden/spec');

test('the spec reader gives the pinned output for each golden spec (UPDATE_GOLDEN=1 rewrites them)', () => {
  const specs = fs.readdirSync(golden).filter((f) => f.endsWith('.md'));
  assert.ok(specs.length >= 3);
  for (const f of specs) {
    const got = JSON.parse(JSON.stringify(parseSpec(fs.readFileSync(path.join(golden, f), 'utf8'))));
    const want = path.join(golden, f.replace(/\.md$/, '.json'));
    if (process.env.UPDATE_GOLDEN) fs.writeFileSync(want, JSON.stringify(got, null, 2) + '\n');
    assert.deepEqual(got, JSON.parse(fs.readFileSync(want, 'utf8')), f);
  }
});

test('the board reads specs only through the one reader', () => {
  const views = fs.readFileSync('src/views.ts', 'utf8');
  const board = fs.readFileSync('public/index.html', 'utf8');
  for (const [name, src] of [
    ['src/views.ts', views],
    ['public/index.html', board],
  ])
    assert.doesNotMatch(src, /QA matrix\/|Tasks\/i|\^##\\s\*Why|\^Impact:/, `${name} still parses the spec itself`);
});
