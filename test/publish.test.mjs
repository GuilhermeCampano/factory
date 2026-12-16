// Evidence publishers (EVD-01, src/publish.ts): evidence.json rendered to one static page, the board by default, and
// a short summary, never a case table, in the PR when factory.json asks for `pr`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { caseSummary, evidenceSection, publishersOf, staticPage } from '../dist/publish.js';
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

test('the PR summary: the score and the cases left for the owner, no per-case table', () => {
  const t = caseSummary(record);
  // Counted from the cases: the record's own `score` string is not trusted.
  assert.match(t, /^\*\*1 pass · 0 partial · 1 for you · 1 fail of 3\*\*/);
  assert.match(t, /For you to check by hand: A1\./);
  assert.match(t, /Failing: F1\./);
  assert.doesNotMatch(t, /\||sorted A|\.png/, 'no row, no case text, no images');
  assert.match(caseSummary({ number: 1 }), /no cases were recorded/);
});

test('the Evidence section follows the publishers, and drops a table the Verifier wrote', () => {
  const both = evidenceSection(record, 'H1 passed.', ['board', 'pr'], '`/evidence?n=3`');
  assert.match(
    both,
    /^## Evidence\n\nH1 passed\.\n\n\*\*1 pass · 0 partial · 1 for you · 1 fail of 3\*\*[\s\S]*\n\nScreenshots and every case's proof: the evidence page on the factory board \(`\/evidence\?n=3`\)\.$/,
  );
  assert.doesNotMatch(evidenceSection(record, 'x', ['board'], 'l'), /\| Case \|/);
  assert.doesNotMatch(evidenceSection(record, 'x', ['pr'], 'l'), /factory board/);
  const table = '2 / 2 passed.\n\n| id | case |\n|---|---|\n| H1 | sorted |\n\nOne thing found.';
  const s = evidenceSection(record, table, ['s3', 'pr'], 'l', undefined, 'https://x/p/3/R/');
  assert.doesNotMatch(s, /\| H1 \||\|---\|/);
  assert.match(s, /2 \/ 2 passed\.\n\nOne thing found\./);
  assert.match(s, /Evidence report:\*\* https:\/\/x\/p\/3\/R\//);
});

test('the static page is the rendered report: its record escaped, its screenshots inline, nothing from the board', () => {
  const template = fs.readFileSync(new URL('../public/evidence.html', import.meta.url), 'utf8');
  const evil = {
    ...record,
    title: '</script><script>alert(1)</script>',
    cases: [
      ...record.cases,
      {
        id: 'H2',
        kind: 'happy',
        text: '<img src=x onerror=alert(1)>',
        check: 'unit',
        result: 'pass',
        proof: 'the `<b>` tag',
        code: { file: 'src/a.ts:12', snippet: "if (x) return '<b>';" },
        dom: '- button "Save" <script>',
      },
    ],
  };
  const html = staticPage(template, evil, { 'a.png': 'data:image/png;base64,AAAA' });
  assert.doesNotMatch(html, /<script>alert|<img src=x/, 'record text is escaped');
  assert.match(html, /&lt;\/script&gt;&lt;script&gt;alert\(1\)/);
  assert.match(html, /<img src="data:image\/png;base64,AAAA" alt="H1: sorted A \| Z \(a\.png\)"/);
  assert.doesNotMatch(html, /\/vendor\/|rel="icon"|__EVIDENCE__/, 'nothing from the board, no data script');
  assert.equal(html.match(/<script>/g).length, 1, 'only the page’s own small script');
  // A case's code shows coloured, numbered from its line, and its screen snapshot beside it.
  assert.match(html, /<span class="l" data-n="12"><span class="hljs-keyword">if<\/span>/);
  assert.match(html, /The screen, as the browser exposes it[\s\S]*- button &quot;Save&quot; &lt;script&gt;/);
  assert.throws(() => staticPage('<html></html>', {}, {}), /report/);
});

test('the report: an honest score bar, cases grouped and open, partial cases name their gap', async () => {
  const { renderReport } = await import('../dist/report.js');
  const html = renderReport(
    {
      number: 5,
      title: 'Edit',
      cases: [
        {
          id: 'H1',
          kind: 'happy',
          text: 'opens',
          result: 'pass',
          proof: 'ok',
          group: 'Opens the editor',
          learn: 'autoFocus.',
        },
        { id: 'W2', kind: 'edge', text: 'recovers', result: 'partial', gap: 'no failing PATCH test', group: 'Saves' },
        { id: 'H8', kind: 'edge', text: 'looks right', result: 'manual', proof: 'compare', group: 'Opens the editor' },
        {
          id: 'W3',
          kind: 'edge',
          text: 'sends',
          result: 'pass',
          proof: 'shape',
          wire: 'PATCH /v1/x\nIf-Match: "2"\n\n200 {"id":"a"}',
          wireFrom: 'openapi.json',
          group: 'Saves',
        },
      ],
      excerpts: [{ file: 'src/e.ts:10-12', why: 'decides H1 and W2', snippet: 'a\nb\nc', cases: ['H1', 'W2'] }],
    },
    { shot: (f) => f },
  );
  assert.match(html, /<strong>2<\/strong> pass[\s\S]*<strong>1<\/strong> partial[\s\S]*<strong>1<\/strong> for you/);
  assert.doesNotMatch(html, /data-f="fail"/, 'no empty segment');
  assert.match(html, /2 pass · 1 partial · 1 for you · 0 fail, of 4/);
  // Grouped in the order the groups first appear, each card open.
  assert.match(
    html,
    /Opens the editor <span class="n">2<\/span>[\s\S]*id="case-H1"[\s\S]*id="case-H8"[\s\S]*Saves <span/,
  );
  assert.equal(html.match(/<details open>/g).length, 4);
  assert.match(html, /<p class="gap"><strong>Gap:<\/strong> no failing PATCH test<\/p>/);
  assert.match(html, /Shape from openapi\.json, not captured by this run/);
  assert.match(html, /<span class="hljs-keyword">PATCH<\/span>/);
  // The excerpt shows once, with H1; W2 points to it.
  assert.equal(html.match(/data-n="10"/g).length, 1);
  assert.match(html, /id="case-W2"[\s\S]*Decided by the code shown with <a href="#case-H1">H1<\/a>/);
});

test('a verified card has a static page, and with `pr` the PR gets the score summary', async (t) => {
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
  assert.match(page, /<h1>#1 [^<]*<\/h1>/);
  assert.match(page, /id="case-H1"/);
  const body = f.ghState().prs['7'].body;
  assert.match(
    body,
    /## Evidence\n\nH1 passed\.\n\n\*\*1 pass · 0 partial · 0 for you · 0 fail of 1\*\*\n\nScreenshots/,
  );
  assert.doesNotMatch(body, /\| Case \|/);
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

// ---------- the `s3` publisher (ADR 0007) ----------

test('s3: a run is named from the record’s time; keys, links and the pointer page', async () => {
  const { runId, s3Folders, s3Url, s3Uploads, pointerPage, awsArgs, IMMUTABLE, NO_CACHE } =
    await import('../dist/publish.js');
  assert.equal(runId('2026-12-12T12:30:05.123Z'), '20261212T123005Z');
  assert.equal(runId('nope', new Date('2026-01-02T03:04:05Z')), '20260102T030405Z');
  assert.deepEqual(s3Folders({ prefix: '/saolora/' }, 510, 'R'), { card: 'saolora/510/', run: 'saolora/510/R/' });
  assert.deepEqual(s3Folders({}, 7, 'R'), { card: '7/', run: '7/R/' });
  assert.equal(s3Url({ baseUrl: 'https://d1.cloudfront.net/' }, 'a b/7/'), 'https://d1.cloudfront.net/a%20b/7/');
  const t = { bucket: 'b', baseUrl: 'https://x', prefix: 'p', profile: 'ev', region: 'eu-west-1' };
  const ups = s3Uploads(
    t,
    3,
    'R',
    ['index.html', 'a.png', 'evidence.json', 'a.png', '../x.png', 'sub/y.png', '.hidden.png', 'trace.zip'],
    '/tmp/ptr/index.html',
  );
  assert.deepEqual(
    ups.map((u) => [u.key, u.contentType, u.cacheControl]),
    [
      ['p/3/R/a.png', 'image/png', IMMUTABLE],
      ['p/3/R/evidence.json', 'application/json', IMMUTABLE],
      ['p/3/R/index.html', 'text/html; charset=utf-8', IMMUTABLE],
      ['p/3/index.html', 'text/html; charset=utf-8', NO_CACHE],
    ],
    'plain names of known types only, the page after its pictures, the pointer last',
  );
  assert.deepEqual(awsArgs(t, '/e/a.png', ups[0]), [
    's3',
    'cp',
    '/e/a.png',
    's3://b/p/3/R/a.png',
    '--content-type',
    'image/png',
    '--cache-control',
    IMMUTABLE,
    '--only-show-errors',
    '--profile',
    'ev',
    '--region',
    'eu-west-1',
  ]);
  assert.doesNotMatch(awsArgs({ bucket: 'b', baseUrl: 'https://x' }, 'f', ups[0]).join(' '), /--profile|--region/);
  const ptr = pointerPage(3, '20261212T123005Z');
  assert.match(ptr, /<meta http-equiv="refresh" content="0; url=\.\/20261212T123005Z\/">/);
  assert.match(ptr, /<a href="\.\/20261212T123005Z\/">run 20261212T123005Z<\/a>/);
});

test('s3: the Evidence section links the report, or says it could not be uploaded', () => {
  const linked = evidenceSection(record, 'H1 passed.', ['s3', 'pr'], 'l', undefined, 'https://x/p/3/R/');
  assert.match(linked, /^## Evidence\n\nH1 passed\.\n\n\*\*Evidence report:\*\* https:\/\/x\/p\/3\/R\/\n\n\*\*1 pass/);
  assert.match(evidenceSection(record, 'x', ['s3'], 'l'), /could not be uploaded/);
  assert.doesNotMatch(evidenceSection(record, 'x', ['pr'], 'l', undefined, 'https://x/'), /Evidence report/);
});

const s3Run = async (t, { fail = false, config } = {}) => {
  const bucket = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-aws-'));
  t.after(() => fs.rmSync(bucket, { recursive: true, force: true }));
  const shot = path.join(import.meta.dirname, 'fakes', 'shots');
  const pic = fs.readdirSync(shot).find((f) => f.endsWith('.png'));
  const pass = {
    status: 'pass',
    summary: 'Passed.',
    evidence: 'H1 passed.',
    cases: [
      { id: 'H1', kind: 'happy', text: 'sorted', check: 'screenshot', result: 'pass', proof: 'look', shots: [pic] },
    ],
  };
  const f = await factory(
    {
      planner: [{ status: 'ready', summary: 'Sort.', impact: 'low' }],
      builder: [{ status: 'built', summary: 'Built.', pr: 7 }],
      reviewer: [{ status: 'clean', summary: 'Clean.' }],
      verifier: [pass],
    },
    {
      config: config ?? {
        evidence: {
          publish: ['board', 's3'],
          s3: { bucket: 'ev-bucket', baseUrl: 'https://ev.example.com/', prefix: 'app', profile: 'ev' },
        },
      },
      env: {
        FACTORY_AWS_CLI: path.join(import.meta.dirname, 'fakes', 'aws.mjs'),
        FAKE_AWS: bucket,
        ...(fail ? { FAKE_AWS_FAIL: '1' } : {}),
      },
    },
  );
  t.after(f.close);
  // The scripted Verifier saves its screenshot where the real one's Playwright would.
  fs.mkdirSync(path.join(f.proj, '.factory', 'evidence', '1'), { recursive: true });
  fs.copyFileSync(path.join(shot, pic), path.join(f.proj, '.factory', 'evidence', '1', pic));
  await f.run();
  const c = await f.until('merge');
  const calls = fs.existsSync(path.join(bucket, 'calls.jsonl'))
    ? fs
        .readFileSync(path.join(bucket, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  return { f, c, bucket, calls, pic };
};

test('s3: a verified card uploads its page, record and screenshots, and the PR links the report', async (t) => {
  const { f, c, bucket, calls, pic } = await s3Run(t);
  const run = fs.readdirSync(path.join(bucket, 'ev-bucket', 'app', '1')).find((d) => /^\d{8}T\d{6}Z$/.test(d));
  assert.ok(run, 'a run folder');
  assert.deepEqual(
    fs.readdirSync(path.join(bucket, 'ev-bucket', 'app', '1', run)).sort(),
    [pic, 'evidence.json', 'index.html'].sort(),
  );
  const page = fs.readFileSync(path.join(bucket, 'ev-bucket', 'app', '1', run, 'index.html'), 'utf8');
  assert.match(page, /id="case-H1"/);
  assert.match(
    fs.readFileSync(path.join(bucket, 'ev-bucket', 'app', '1', 'index.html'), 'utf8'),
    new RegExp(`url=\\./${run}/`),
  );
  assert.ok(calls.every((a) => a.includes('--profile') && a[a.indexOf('--profile') + 1] === 'ev'));
  assert.match(calls.at(-1)[3], /^s3:\/\/ev-bucket\/app\/1\/index\.html$/, 'the pointer goes last');
  const url = `https://ev.example.com/app/1/${run}/`;
  assert.equal(c.evidenceReport, url);
  assert.ok(f.ghState().prs['7'].body.includes(`**Evidence report:** ${url}`));
  assert.ok(f.comments().some((b) => b.includes('ready for you') && b.includes(`Evidence report: ${url}`)));
});

test('s3: a failed upload does not hold the card, and the PR says so', async (t) => {
  const { f, c, calls } = await s3Run(t, { fail: true });
  assert.equal(calls.length, 1, 'stops at the first failure');
  assert.equal(c.evidenceReport, null);
  assert.match(f.ghState().prs['7'].body, /The evidence report could not be uploaded/);
  const log = await f.api('GET', '/api/activity');
  assert.ok(JSON.stringify(log).includes('AccessDenied'), 'the reason is on the board');
});

test('s3: the report link replaces an older one or the failure line, else opens the Evidence section', async () => {
  const { withReportLink } = await import('../dist/publish.js');
  assert.equal(withReportLink('Body.', 'https://x/1/'), 'Body.\n\n## Evidence\n\n**Evidence report:** https://x/1/\n');
  assert.equal(
    withReportLink('Body.\n\n## Evidence\n\nH1 passed.', 'https://x/1/'),
    'Body.\n\n## Evidence\n\n**Evidence report:** https://x/1/\n\nH1 passed.',
  );
  const old = 'B\n\n## Evidence\n\nH1.\n\n**Evidence report:** https://x/old/\n\nmore';
  assert.equal(withReportLink(old, 'https://x/new/'), old.replace('https://x/old/', 'https://x/new/'));
  assert.equal(
    withReportLink('## Evidence\n\nThe evidence report could not be uploaded (why).', 'https://x/2/'),
    '## Evidence\n\n**Evidence report:** https://x/2/',
  );
});

test('s3: `factory evidence publish` uploads earlier evidence and links it in each PR', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-evcli-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo'),
    bin = path.join(tmp, 'bin'),
    ghDir = path.join(tmp, 'gh'),
    bucket = path.join(tmp, 'aws');
  for (const d of [
    bin,
    ghDir,
    bucket,
    path.join(repo, '.factory', 'evidence', '3'),
    path.join(repo, '.factory', 'evidence', '4'),
  ])
    fs.mkdirSync(d, { recursive: true });
  fs.symlinkSync(path.join(import.meta.dirname, 'fakes', 'gh.mjs'), path.join(bin, 'gh'));
  fs.writeFileSync(
    path.join(ghDir, 'state.json'),
    JSON.stringify({
      repo: 'me/app',
      issues: [],
      prs: { 7: { state: 'MERGED', body: 'Body.\n\n## Evidence\n\nH1 passed.' } },
    }),
  );
  fs.writeFileSync(
    path.join(repo, 'factory.json'),
    JSON.stringify({
      repo: 'me/app',
      evidence: { publish: ['board'], s3: { bucket: 'ev', baseUrl: 'https://ev.example.com', prefix: 'app' } },
    }),
  );
  const at = '2026-12-10T09:08:07.000Z';
  fs.writeFileSync(
    path.join(repo, '.factory/evidence/3/evidence.json'),
    JSON.stringify({ number: 3, pr: 7, at, cases: [] }),
  );
  fs.writeFileSync(path.join(repo, '.factory/evidence/3/index.html'), '<p>page</p>');
  fs.writeFileSync(path.join(repo, '.factory/evidence/4/evidence.json'), JSON.stringify({ number: 4, pr: null, at }));
  const run = (...args) => {
    try {
      return {
        code: 0,
        out: execFileSync(
          process.execPath,
          [path.join(import.meta.dirname, '../dist/server.js'), 'evidence', ...args],
          {
            cwd: repo,
            env: {
              ...process.env,
              PATH: `${bin}${path.delimiter}${process.env.PATH}`,
              FAKE_GH: ghDir,
              FAKE_AWS: bucket,
              FACTORY_AWS_CLI: path.join(import.meta.dirname, 'fakes', 'aws.mjs'),
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        ).toString(),
      };
    } catch (e) {
      return { code: e.status, out: String(e.stdout), err: String(e.stderr) };
    }
  };
  const dry = run('publish', '3', '--dry-run');
  assert.match(
    dry.out,
    /#3: would upload to https:\/\/ev\.example\.com\/app\/3\/20261210T090807Z\/ and link it in PR #7/,
  );
  assert.ok(!fs.existsSync(path.join(bucket, 'calls.jsonl')), 'a dry run uploads nothing');
  const all = run('publish');
  assert.equal(all.code, 1, 'card 4 has no page');
  assert.match(all.err, /#4: no evidence\.json and index\.html/);
  assert.equal(fs.readFileSync(path.join(bucket, 'ev/app/3/20261210T090807Z/index.html'), 'utf8'), '<p>page</p>');
  const body = JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8')).prs['7'].body;
  assert.equal(
    body,
    'Body.\n\n## Evidence\n\n**Evidence report:** https://ev.example.com/app/3/20261210T090807Z/\n\nH1 passed.',
  );
  assert.equal(run('publish', 'x').code, 2);
});

test('#237 the evidence summary names the cases the PR checks prove', () => {
  const t = caseSummary({
    cases: [
      { id: 'H1', result: 'pass' },
      { id: 'A2', result: 'ci' },
    ],
  });
  assert.match(t, /1 pass · 0 partial · 0 for you · 1 by CI · 0 fail of 2/);
  assert.match(t, /Proven by the PR's CI checks: A2\./);
  assert.doesNotMatch(t, /For you to check/);
});
