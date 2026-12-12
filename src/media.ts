// Images stay out of git (ADR 0008). A rendered mockup, a design board or a screenshot is a binary that every clone
// downloads forever, even after it is deleted, so the factory's own folders hold text only, and `media` in factory.json
// says which other images a repo may commit and how large. Rendered design frames that headless agents need go to a
// folder git ignores, `.factory/design/<slug>/`, and, with `media.store: "s3"`, to the evidence bucket (ADR 0007), so
// every worktree and machine gets them. Pure, except `pushDesign` and `pullDesign`, which run the AWS CLI.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { globRe } from './checks.js';
import { awsArgs, NO_CACHE, type S3Target } from './publish.js';
import { errText } from './types.js';

/** factory.json `media`. */
export interface MediaConfig {
  /** The largest image, in KB, a repo may commit outside `allow`. */
  maxKb?: number;
  /** Globs where any image may be committed: screenshot baselines, app icons. */
  allow?: string[];
  /** Where rendered design frames are kept besides this machine: `s3` (the evidence bucket) or `none`. */
  store?: 'none' | 's3';
}

export const DEFAULT_MAX_KB = 100;
/** Binary images and video by extension. SVG is text, diffs and stays small, so it is not one. */
export const MEDIA = /\.(png|jpe?g|gif|webp|avif|bmp|tiff?|heic|mp4|webm|mov|m4v)$/i;
/** Where design frames live on a machine, relative to the repo root or a worktree; git ignores `.factory/`. */
export const DESIGN_DIR = '.factory/design';

/** The folders the factory writes its artifacts to: text only. The product docs' folders count, the repo root never. */
export function factoryFolders(product: Record<string, string>): string[] {
  const own = ['docs/epics/', 'docs/specs/', 'docs/deferred/'];
  for (const p of Object.values(product)) {
    const dir = path.posix.dirname(p.split(path.sep).join('/'));
    if (dir && dir !== '.') own.push(`${dir}/`);
  }
  return [...new Set(own)];
}

export interface MediaProblem {
  file: string;
  rule: 'media/in-docs' | 'media/too-large';
  message: string;
}

const kb = (bytes: number) => Math.ceil(bytes / 1024);

/**
 * The committed images that break the rules: any image in the factory's folders, and, when factory.json has `media`,
 * any image outside `allow` larger than `maxKb`. Without `media` only the first rule applies.
 */
export function mediaProblems(
  files: { file: string; bytes: number }[],
  media: MediaConfig | undefined,
  folders: string[],
): MediaProblem[] {
  const allow = (media?.allow ?? []).map(globRe);
  const max = (media?.maxKb ?? DEFAULT_MAX_KB) * 1024;
  const out: MediaProblem[] = [];
  for (const { file, bytes } of files) {
    if (!MEDIA.test(file)) continue;
    if (folders.some((d) => file.startsWith(d)))
      out.push({
        file,
        rule: 'media/in-docs',
        message: `an image (${String(kb(bytes))} KB) in the factory's docs: keep the text here and link the page that shows it (a Claude artifact, or ${DESIGN_DIR}/ with media.store), ADR 0008`,
      });
    else if (media && bytes > max && !allow.some((re) => re.test(file)))
      out.push({
        file,
        rule: 'media/too-large',
        message: `an image of ${String(kb(bytes))} KB, over media.maxKb (${String(media.maxKb ?? DEFAULT_MAX_KB)}): host it outside git, or add its folder to media.allow`,
      });
  }
  return out;
}

// ---------- design frames in the evidence bucket ----------

/** The bucket folder of an epic's frames, or of every epic's: `<prefix>/design/<slug>/`. */
export function designKey(t: Pick<S3Target, 'prefix'>, slug?: string): string {
  const prefix = (t.prefix ?? '').replace(/^\/+|\/+$/g, '');
  return `${prefix ? `${prefix}/` : ''}design/${slug ? `${slug}/` : ''}`;
}

/** An epic slug as the factory names them: lower case, digits and `-`. */
export const isSlug = (s: string | undefined): boolean => !!s && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  css: 'text/css',
  json: 'application/json',
  md: 'text/markdown; charset=utf-8',
};
const typeOf = (f: string) => TYPES[(f.split('.').pop() ?? '').toLowerCase()];

/** What `factory design push` uploads: the folder's own files of a known type, no dotfiles, no subfolders. */
export function designUploads(t: S3Target, slug: string, files: string[]) {
  const at = designKey(t, slug);
  return [...new Set(files)]
    .filter((f) => f === path.basename(f) && !f.startsWith('.') && typeOf(f))
    .sort()
    .map((f) => ({
      file: f,
      key: `${at}${f}`,
      contentType: typeOf(f) ?? '',
      // A frame is redrawn when the owner picks another option: never cached for long.
      cacheControl: f === 'index.html' ? NO_CACHE : 'public, max-age=300',
    }));
}

/** The AWS CLI's arguments to bring the bucket's frames down into `dir` (only what changed). */
export function syncArgs(t: S3Target, dir: string, slug?: string): string[] {
  return [
    's3',
    'sync',
    `s3://${t.bucket}/${designKey(t, slug)}`,
    dir,
    '--only-show-errors',
    ...(t.profile ? ['--profile', t.profile] : []),
    ...(t.region ? ['--region', t.region] : []),
  ];
}

// Not config.js's exec: importing config.js reads factory.json and makes .factory/ where it runs.
const exec = promisify(execFile);
const awsCli = () => process.env.FACTORY_AWS_CLI || 'aws';
const why = (e: unknown) => {
  if ((e as { code?: unknown }).code === 'ENOENT')
    return `the AWS CLI (${awsCli()}) is not installed or not on the PATH`;
  return ((e as { stderr?: string }).stderr || errText(e)).trim().split('\n').slice(-3).join(' ');
};

export type DesignResult = { ok: true; files: number; url?: string } | { ok: false; why: string };

/** Uploads `<dir>`'s frames to `<prefix>/design/<slug>/`. Never throws. */
export async function pushDesign(t: S3Target, slug: string, dir: string): Promise<DesignResult> {
  if (!fs.existsSync(dir)) return { ok: false, why: `no folder ${dir}` };
  const uploads = designUploads(t, slug, fs.readdirSync(dir));
  if (!uploads.length) return { ok: false, why: `${dir} holds no frames (png, jpg, webp, svg or html)` };
  try {
    for (const u of uploads)
      await exec(awsCli(), awsArgs(t, path.join(dir, u.file), u), { timeout: 120_000, maxBuffer: 1 << 20 });
    return { ok: true, files: uploads.length, url: `${t.baseUrl.replace(/\/+$/, '')}/${designKey(t, slug)}` };
  } catch (e) {
    return { ok: false, why: why(e) };
  }
}

/** Brings the bucket's frames (one epic's, or all) down into `dir`. Never throws. */
export async function pullDesign(t: S3Target, dir: string, slug?: string): Promise<DesignResult> {
  try {
    fs.mkdirSync(dir, { recursive: true });
    await exec(awsCli(), syncArgs(t, dir, slug), { timeout: 300_000, maxBuffer: 1 << 20 });
    return { ok: true, files: countFiles(dir) };
  } catch (e) {
    return { ok: false, why: why(e) };
  }
}

function countFiles(dir: string): number {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }))
    n += e.isDirectory() ? countFiles(path.join(dir, e.name)) : 1;
  return n;
}

/** Copies the main checkout's design frames into a worktree, so its agents read them. Nothing when there are none. */
export function copyDesign(root: string, worktree: string): number {
  const from = path.join(root, DESIGN_DIR);
  if (!fs.existsSync(from) || path.resolve(from) === path.resolve(worktree, DESIGN_DIR)) return 0;
  fs.cpSync(from, path.join(worktree, DESIGN_DIR), { recursive: true });
  return countFiles(from);
}

// ---------- `factory design push|pull` ----------

const USAGE = `Usage: factory design push <epic slug> [folder]   upload the epic's frames (default ${DESIGN_DIR}/<slug>/)
       factory design pull [epic slug]            bring the frames down into ${DESIGN_DIR}/

Rendered mockups and design boards stay out of git (ADR 0008). With media.store "s3" in factory.json they go to the
evidence bucket (evidence.s3) under <prefix>/design/<slug>/, and every new worktree gets them in ${DESIGN_DIR}/.`;

/** factory.json's `media` and the bucket it stores frames in, or why there is none. */
export function designTarget(root: string): S3Target | string {
  let cfg: { media?: MediaConfig; evidence?: { s3?: Partial<S3Target> } };
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(root, 'factory.json'), 'utf8')) as typeof cfg;
  } catch {
    return 'no readable factory.json here';
  }
  if (cfg.media?.store !== 's3')
    return `media.store is not "s3" in factory.json: the frames stay in ${DESIGN_DIR}/ on this machine`;
  const t = cfg.evidence?.s3;
  if (!t?.bucket || !t.baseUrl) return 'media.store "s3" needs evidence.s3 with a bucket and a baseUrl';
  return t as S3Target;
}

/** The CLI, as a function: the lines it prints and its exit code. */
export async function designCli(args: string[], root: string): Promise<{ code: number; out: string[]; err: string[] }> {
  const [verb, slug, folder] = args;
  if (verb !== 'push' && verb !== 'pull') return { code: 2, out: [], err: [USAGE] };
  if ((verb === 'push' || slug) && !isSlug(slug))
    return { code: 2, out: [], err: [`factory design: "${slug ?? ''}" is not an epic slug`, USAGE] };
  const t = designTarget(root);
  if (typeof t === 'string') return { code: 1, out: [], err: [`factory design: ${t}`] };
  if (verb === 'push') {
    const dir = path.resolve(root, folder ?? path.join(DESIGN_DIR, slug ?? ''));
    const r = await pushDesign(t, slug ?? '', dir);
    return r.ok
      ? { code: 0, out: [`${String(r.files)} files uploaded: ${r.url ?? ''}`], err: [] }
      : { code: 1, out: [], err: [`factory design push: ${r.why}`] };
  }
  const dir = path.join(root, DESIGN_DIR, slug ?? '');
  const r = await pullDesign(t, dir, slug);
  return r.ok
    ? { code: 0, out: [`${path.relative(root, dir) || '.'}: ${String(r.files)} files`], err: [] }
    : { code: 1, out: [], err: [`factory design pull: ${r.why}`] };
}
