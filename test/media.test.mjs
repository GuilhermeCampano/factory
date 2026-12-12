// Images stay out of git (ADR 0008, src/media.ts): the factory's docs hold text only, `media` limits images elsewhere,
// and rendered design frames go to `.factory/design/` and, with `media.store: "s3"`, to the evidence bucket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyDesign,
  designCli,
  designKey,
  designUploads,
  factoryFolders,
  mediaProblems,
  syncArgs,
} from '../dist/media.js';

const bin = path.join(import.meta.dirname, '../dist/server.js');
const fakeAws = path.join(import.meta.dirname, 'fakes', 'aws.mjs');
const FOLDERS = factoryFolders({ design: 'docs/product/DESIGN.md', prd: 'PRD.md' });
const KB = 1024;

test("the factory's folders: epics, specs, deferred work and the product docs' folder, never the repo root", () => {
  assert.deepEqual(FOLDERS, ['docs/epics/', 'docs/specs/', 'docs/deferred/', 'docs/product/']);
});

test("any image in the factory's docs is refused, with or without media", () => {
  const files = [
    { file: 'docs/epics/pay/mockups/list.png', bytes: 3 * KB },
    { file: 'docs/product/board.JPG', bytes: 1 },
    { file: 'docs/epics/pay/mockups/frame.svg', bytes: 900 * KB },
    { file: 'docs/epics/pay.md', bytes: 4 * KB },
    { file: 'docs/design/big.png', bytes: 900 * KB },
  ];
  const p = mediaProblems(files, undefined, FOLDERS);
  assert.deepEqual(
    p.map((x) => [x.file, x.rule]),
    [
      ['docs/epics/pay/mockups/list.png', 'media/in-docs'],
      ['docs/product/board.JPG', 'media/in-docs'],
    ],
  );
  assert.match(p[0].message, /3 KB.*Claude artifact.*ADR 0008/);
});

test('with media, an image over maxKb outside allow is refused; one in allow or under the limit is not', () => {
  const media = { maxKb: 50, allow: ['web/e2e/**/*-snapshots/**', 'web/public/**'] };
  const files = [
    { file: 'docs/design/board.png', bytes: 51 * KB },
    { file: 'docs/design/icon.png', bytes: 50 * KB },
    { file: 'web/e2e/visual.spec.ts-snapshots/home-linux.png', bytes: 400 * KB },
    { file: 'web/public/icon-512.png', bytes: 120 * KB },
    { file: 'demo.mp4', bytes: 2000 * KB },
  ];
  assert.deepEqual(
    mediaProblems(files, media, FOLDERS).map((x) => [x.file, x.rule, x.message.split(',')[0]]),
    [
      ['docs/design/board.png', 'media/too-large', 'an image of 51 KB'],
      ['demo.mp4', 'media/too-large', 'an image of 2000 KB'],
    ],
  );
  // The default limit is 100 KB.
  assert.equal(mediaProblems([{ file: 'a.png', bytes: 101 * KB }], {}, FOLDERS).length, 1);
  assert.equal(mediaProblems([{ file: 'a.png', bytes: 100 * KB }], {}, FOLDERS).length, 0);
});

test('design keys sit under the prefix; uploads take plain files of a known type, index.html never cached', () => {
  const t = { bucket: 'ev', baseUrl: 'https://ev.example.com', prefix: '/app/', profile: 'p', region: 'eu-west-1' };
  assert.equal(designKey(t, 'pay'), 'app/design/pay/');
  assert.equal(designKey({}, undefined), 'design/');
  const u = designUploads(t, 'pay', ['b.png', 'index.html', '.DS_Store', 'notes.txt', 'sub/x.png', 'b.png']);
  assert.deepEqual(
    u.map((x) => [x.file, x.key, x.contentType, x.cacheControl]),
    [
      ['b.png', 'app/design/pay/b.png', 'image/png', 'public, max-age=300'],
      ['index.html', 'app/design/pay/index.html', 'text/html; charset=utf-8', 'no-cache'],
    ],
  );
  assert.deepEqual(syncArgs(t, '/tmp/d', 'pay'), [
    's3',
    'sync',
    's3://ev/app/design/pay/',
    '/tmp/d',
    '--only-show-errors',
    '--profile',
    'p',
    '--region',
    'eu-west-1',
  ]);
});

function project(cfg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-media-'));
  fs.writeFileSync(path.join(root, 'factory.json'), JSON.stringify({ repo: 'o/r', ...cfg }));
  return root;
}
const S3 = {
  media: { store: 's3' },
  evidence: { s3: { bucket: 'ev-bucket', baseUrl: 'https://ev.example.com/', prefix: 'app' } },
};

test('factory design push then pull: the frames go up under <prefix>/design/<slug>/ and come back down', async (t) => {
  const bucket = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-aws-'));
  const root = project(S3);
  t.after(() => [bucket, root].forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const env = { FACTORY_AWS_CLI: process.env.FACTORY_AWS_CLI, FAKE_AWS: process.env.FAKE_AWS };
  process.env.FACTORY_AWS_CLI = fakeAws;
  process.env.FAKE_AWS = bucket;
  t.after(() => Object.assign(process.env, env));
  const frames = path.join(root, '.factory/design/pay');
  fs.mkdirSync(frames, { recursive: true });
  fs.writeFileSync(path.join(frames, 'payouts-empty-390.png'), 'png');
  fs.writeFileSync(path.join(frames, 'index.html'), '<p>page</p>');

  const up = await designCli(['push', 'pay'], root);
  assert.deepEqual(up, { code: 0, out: ['2 files uploaded: https://ev.example.com/app/design/pay/'], err: [] });
  assert.equal(fs.readFileSync(path.join(bucket, 'ev-bucket/app/design/pay/payouts-empty-390.png'), 'utf8'), 'png');

  fs.rmSync(path.join(root, '.factory'), { recursive: true });
  const down = await designCli(['pull'], root);
  assert.equal(down.code, 0, down.err.join('\n'));
  assert.equal(fs.readFileSync(path.join(root, '.factory/design/pay/payouts-empty-390.png'), 'utf8'), 'png');

  process.env.FAKE_AWS_FAIL = '1';
  t.after(() => delete process.env.FAKE_AWS_FAIL);
  const denied = await designCli(['push', 'pay'], root);
  assert.equal(denied.code, 1);
  assert.match(denied.err[0], /factory design push: .*AccessDenied/);
});

test('factory design refuses without media.store s3, a bad slug, or no frames', async (t) => {
  const none = project({});
  const s3 = project(S3);
  t.after(() => [none, s3].forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  assert.match((await designCli(['push', 'pay'], none)).err[0], /media\.store is not "s3"/);
  assert.match(
    (await designCli(['push', 'pay'], project({ media: { store: 's3' } }))).err[0],
    /needs evidence\.s3 with a bucket/,
  );
  assert.equal((await designCli(['push', '../etc'], s3)).code, 2);
  assert.equal((await designCli(['wipe'], s3)).code, 2);
  assert.match((await designCli(['push', 'pay'], s3)).err[0], /no folder/);
  const r = spawnSync(process.execPath, [bin, 'design'], { cwd: s3, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Usage: factory design push/);
});

test("copyDesign puts the main checkout's frames in a worktree, and does nothing without them", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-media-'));
  const wt = path.join(root, '.factory/worktrees/7');
  assert.equal(copyDesign(root, wt), 0);
  fs.mkdirSync(path.join(root, '.factory/design/pay'), { recursive: true });
  fs.writeFileSync(path.join(root, '.factory/design/pay/a.png'), 'png');
  assert.equal(copyDesign(root, wt), 1);
  assert.equal(fs.readFileSync(path.join(wt, '.factory/design/pay/a.png'), 'utf8'), 'png');
  fs.rmSync(root, { recursive: true, force: true });
});

test('factory validate names committed images: in the docs always, over maxKb with media', () => {
  const root = project({});
  const put = (rel, bytes) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), Buffer.alloc(bytes));
  };
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  put('docs/epics/pay/mockups/list.png', 10);
  put('docs/design/board.png', 300 * KB);
  put('docs/design/untracked.png', 300 * KB);
  git('add', 'factory.json', 'docs/epics', 'docs/design/board.png');
  const run = () =>
    spawnSync(process.execPath, [bin, 'validate'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_ACTIONS: '' },
    });

  let r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /docs\/epics\/pay\/mockups\/list\.png:1: media\/in-docs:/);
  assert.doesNotMatch(r.stdout, /board\.png/, 'without media only the docs rule applies');

  fs.writeFileSync(path.join(root, 'factory.json'), JSON.stringify({ repo: 'o/r', media: { maxKb: 200 } }));
  git('rm', '-q', '--cached', 'docs/epics/pay/mockups/list.png');
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /docs\/design\/board\.png:1: media\/too-large: an image of 300 KB/);
  assert.doesNotMatch(r.stdout, /untracked|list\.png/, 'only tracked files count');

  fs.writeFileSync(
    path.join(root, 'factory.json'),
    JSON.stringify({ repo: 'o/r', media: { maxKb: 200, allow: ['docs/design/**'] } }),
  );
  r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  fs.rmSync(root, { recursive: true, force: true });
});
