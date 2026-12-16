// Before / after (factory.json `evidence.baselines`): the committed screenshot baselines a PR changes, each one from
// the base branch next to the PR's version, so the owner sees at a glance which screens move and how much. Computed
// from git, never by an agent: the files matching the globs in the diff between the merge-base and the head, the
// "before" blob from the merge-base (none: a new screen) and the "after" blob from the head (none: removed). The
// images are copied into the card's evidence folder under reserved names, so the report carries them the way it
// carries the Verifier's screenshots. Pure, except `collectBaselines`, which runs git and writes the images.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { globRe } from './checks.js';

const exec = promisify(execFile);

/** factory.json `evidence.baselines`. */
export interface BaselineConfig {
  /** Globs of the committed screenshot baselines, from the repo root. */
  paths: string[];
  /** Globs left out, such as one huge board. */
  exclude?: string[];
  /** The most pairs a report shows (default 40). */
  max?: number;
}

export type BaselineChange = 'changed' | 'new' | 'removed';
export interface BaselinePair {
  /** The baseline's path in the repo. */
  file: string;
  change: BaselineChange;
  /** The image from the merge-base, in the evidence folder; absent for a new screen or one too large to show. */
  before?: string;
  /** The image from the head, in the evidence folder; absent when removed or too large to show. */
  after?: string;
  /** Why a side that exists is not shown. */
  note?: string;
}
/** `baselines` in evidence.json. */
export interface Baselines {
  /** The merge-base and the head the pairs were read from. */
  base: string;
  head: string;
  /** Every matching baseline the PR changes, shown or not. */
  total: number;
  pairs: BaselinePair[];
  /** How many were left out by the cap on pairs or on the images' size. */
  leftOut: number;
}

export const DEFAULT_MAX_PAIRS = 40;
/** One image larger than this is named but not copied. */
export const MAX_IMAGE_BYTES = 3 << 20;
/** All the images of one report together: past it, the remaining pairs are left out. */
export const MAX_TOTAL_BYTES = 24 << 20;

const IMAGE = /\.(png|jpe?g|webp)$/i;
const SHOT = /^baseline-\d{2,3}-(before|after)\.(png|jpe?g|webp)$/i;
/** A before / after image's name in the evidence folder: never a case's screenshot, never an orphan. */
export const isBaselineShot = (f: string) => SHOT.test(f);
/** `baseline-07-before.png`: the pair's place, the side, the baseline's own extension. */
export const shotName = (i: number, side: 'before' | 'after', file: string) =>
  `baseline-${String(i + 1).padStart(2, '0')}-${side}.${(file.split('.').pop() ?? 'png').toLowerCase()}`;

const base = (f: string) => f.split('/').pop() ?? f;
const isPhone = (f: string) => /phone|mobile/i.test(base(f));
/** Phone (or mobile) screens first, then the rest; by file name within each, then by path. */
export function baselineOrder(a: string, b: string): number {
  return Number(isPhone(b)) - Number(isPhone(a)) || base(a).localeCompare(base(b), 'en') || a.localeCompare(b, 'en');
}

/** factory.json `evidence.baselines` when it names any glob, else null (the section is off). */
export function baselineConfig(raw: unknown): BaselineConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Partial<BaselineConfig>;
  const paths = (Array.isArray(c.paths) ? c.paths : []).filter((g) => typeof g === 'string' && g.trim());
  if (!paths.length) return null;
  const exclude = (Array.isArray(c.exclude) ? c.exclude : []).filter((g) => typeof g === 'string' && g.trim());
  const max = typeof c.max === 'number' && Number.isInteger(c.max) && c.max > 0 ? c.max : DEFAULT_MAX_PAIRS;
  return { paths, exclude, max };
}

const STATUS: Record<string, BaselineChange> = { A: 'new', D: 'removed', M: 'changed', T: 'changed' };

/**
 * The baselines a diff changes, in the report's order, from `git diff --name-status -z` output: images matching a
 * path glob and no exclude glob. Every one is counted in `total`; the first `max` are picked.
 */
export function pickBaselines(
  nameStatus: string,
  c: BaselineConfig,
): { picked: { file: string; change: BaselineChange }[]; total: number } {
  const parts = nameStatus.split('\0');
  const include = c.paths.map(globRe);
  const exclude = (c.exclude ?? []).map(globRe);
  const all: { file: string; change: BaselineChange }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const change = STATUS[(parts[i] ?? '').trim().charAt(0)];
    const file = parts[i + 1] ?? '';
    if (!change || !IMAGE.test(file)) continue;
    if (include.some((r) => r.test(file)) && !exclude.some((r) => r.test(file))) all.push({ file, change });
  }
  all.sort((a, b) => baselineOrder(a.file, b.file));
  return { picked: all.slice(0, c.max ?? DEFAULT_MAX_PAIRS), total: all.length };
}

async function git(cwd: string, args: string[]): Promise<string> {
  return (await exec('git', args, { cwd, maxBuffer: 64 << 20 })).stdout;
}
async function blob(cwd: string, rev: string, file: string): Promise<Buffer> {
  return (await exec('git', ['show', `${rev}:${file}`], { cwd, encoding: 'buffer', maxBuffer: 256 << 20 })).stdout;
}

/**
 * Reads the pairs from the repo at `cwd` (the card's worktree) against `baseRef` (`origin/main`) and copies their
 * images into `dir`, after removing an earlier run's. Null when the PR changes no matching baseline. Throws on a git
 * failure; the caller goes on without the section.
 */
export async function collectBaselines(
  cwd: string,
  baseRef: string,
  dir: string,
  c: BaselineConfig,
): Promise<Baselines | null> {
  const mergeBase = (await git(cwd, ['merge-base', baseRef, 'HEAD'])).trim();
  const head = (await git(cwd, ['rev-parse', 'HEAD'])).trim();
  const diff = await git(cwd, ['diff', '--name-status', '--no-renames', '-z', mergeBase, head]);
  const { picked, total } = pickBaselines(diff, c);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (isBaselineShot(f)) fs.rmSync(path.join(dir, f), { force: true });
  if (!total) return null;
  const pairs: BaselinePair[] = [];
  let bytes = 0;
  for (const [i, p] of picked.entries()) {
    const sides = {
      before: p.change === 'new' ? null : await blob(cwd, mergeBase, p.file),
      after: p.change === 'removed' ? null : await blob(cwd, head, p.file),
    };
    const shown = Object.values(sides).reduce((n, b) => n + (b && b.length <= MAX_IMAGE_BYTES ? b.length : 0), 0);
    if (bytes + shown > MAX_TOTAL_BYTES) break;
    bytes += shown;
    const pair: BaselinePair = { file: p.file, change: p.change };
    const large: string[] = [];
    for (const side of ['before', 'after'] as const) {
      const b = sides[side];
      if (!b) continue;
      if (b.length > MAX_IMAGE_BYTES) {
        large.push(`${side} is ${String(Math.ceil(b.length / 1024))} KB`);
        continue;
      }
      const name = shotName(i, side, p.file);
      fs.writeFileSync(path.join(dir, name), b);
      pair[side] = name;
    }
    if (large.length) pair.note = `too large to show: ${large.join(', ')}`;
    pairs.push(pair);
  }
  return { base: mergeBase, head, total, pairs, leftOut: total - pairs.length };
}

/** The pair names a record's `baselines` holds, for the static page and the upload. */
export function baselineShots(b: unknown): string[] {
  const pairs = (b as Partial<Baselines> | undefined)?.pairs;
  return Array.isArray(pairs)
    ? pairs.flatMap((p) => [p.before, p.after]).filter((f): f is string => typeof f === 'string' && isBaselineShot(f))
    : [];
}

/** The line the PR body and the hand-off comment carry: `3 screens change: see Before / after in the evidence report.` */
export function screensLine(b: unknown): string {
  const n = (b as Partial<Baselines> | undefined)?.total;
  if (typeof n !== 'number' || n < 1) return '';
  return `${String(n)} ${n === 1 ? 'screen changes' : 'screens change'}: see Before / after in the evidence report.`;
}
