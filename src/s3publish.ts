// The `s3` evidence publisher's I/O (ADR 0007): uploads a verify run's folder with the AWS CLI and gives back the
// report's link. The plan (keys, types, the pointer page) is src/publish.ts; this file only runs it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { baselineShots } from './baselines.js';
import { otherShots } from './evidence.js';
import { awsArgs, pointerPage, runId, s3Folders, s3Uploads, s3Url, type S3Target } from './publish.js';
import { errText } from './types.js';

/** The AWS CLI to run: `aws` on the PATH, or FACTORY_AWS_CLI (tests point it at a fake). */
const awsCli = () => process.env.FACTORY_AWS_CLI || 'aws';
const PER_FILE_MS = 120_000;
// Its own exec, not config.ts's: `factory evidence` runs this without loading the board's config.
const exec = promisify(execFile);

/** factory.json `evidence.s3` when it is usable, or why not. */
export function s3Target(raw: unknown): S3Target | string {
  if (!raw || typeof raw !== 'object') return 'factory.json has `s3` in evidence.publish but no evidence.s3';
  const t = raw as Partial<S3Target>;
  if (!t.bucket || !t.baseUrl) return 'evidence.s3 needs a bucket and a baseUrl';
  return t as S3Target;
}

export type Published = { ok: true; url: string; run: string; files: number } | { ok: false; why: string };

/**
 * Uploads one run of a card's evidence folder: the page, its record and its screenshots under a new run folder, then
 * the card's pointer. Never throws: a failure is reported, and the card goes on without the link.
 */
export async function publishRun(
  t: S3Target,
  n: number,
  dir: string,
  record: Record<string, unknown>,
): Promise<Published> {
  if (!fs.existsSync(path.join(dir, 'index.html'))) return { ok: false, why: 'there is no evidence page to upload' };
  const run = runId(record.at);
  const cases = (record.cases ?? []) as { shots?: string[] }[];
  const named = cases.flatMap((k) => k.shots ?? []);
  const present = new Set(fs.readdirSync(dir));
  const files = [
    'index.html',
    'evidence.json',
    ...named,
    ...otherShots([...present], cases),
    ...baselineShots(record.baselines),
  ].filter((f) => present.has(f));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-evidence-'));
  const pointer = path.join(tmp, 'index.html');
  fs.writeFileSync(pointer, pointerPage(n, run));
  const uploads = s3Uploads(t, n, run, files, pointer);
  try {
    for (const u of uploads) {
      const local = path.isAbsolute(u.file) ? u.file : path.join(dir, u.file);
      await exec(awsCli(), awsArgs(t, local, u), { timeout: PER_FILE_MS, maxBuffer: 1 << 20 });
    }
    return { ok: true, url: s3Url(t, s3Folders(t, n, run).run), run, files: uploads.length - 1 };
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    const why =
      code === 'ENOENT'
        ? `the AWS CLI (${awsCli()}) is not installed or not on the PATH`
        : ((e as { stderr?: string }).stderr || errText(e)).trim().split('\n').slice(-3).join(' ');
    return { ok: false, why };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
