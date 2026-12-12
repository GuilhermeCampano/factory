// `factory evidence publish [<n>...] [--dry-run]` (ADR 0007): uploads evidence already in `.factory/evidence/` with the
// `s3` publisher and puts each report's link in its PR. For cards verified before `s3` was on, or after an upload
// failed. Runs without the board, from factory.json alone.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { publishRun, s3Target } from './s3publish.js';
import { runId, s3Folders, s3Url, withReportLink } from './publish.js';

const exec = promisify(execFile);
interface Out {
  out: string[];
  err: string[];
  code: number;
}
const USAGE = 'Usage: factory evidence publish [<card>...] [--dry-run]   (no card: every card in .factory/evidence/)';

/** The cards with a page and a record in the evidence folder, numbered, in order. */
export function evidenceCards(root: string): number[] {
  const dir = path.join(root, '.factory', 'evidence');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((d) => /^\d+$/.test(d) && fs.existsSync(path.join(dir, d, 'evidence.json')))
    .map(Number)
    .sort((a, b) => a - b);
}

export async function evidenceCli(args: string[], root: string): Promise<Out> {
  const r: Out = { out: [], err: [], code: 0 };
  const [verb, ...rest] = args;
  if (verb !== 'publish') return { ...r, err: [USAGE], code: 2 };
  const dry = rest.includes('--dry-run');
  const asked = rest.filter((a) => a !== '--dry-run');
  if (asked.some((a) => !/^\d+$/.test(a))) return { ...r, err: [USAGE], code: 2 };
  let cfg: { repo?: string; evidence?: { s3?: unknown } };
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(root, 'factory.json'), 'utf8')) as typeof cfg;
  } catch {
    return { ...r, err: ['No readable factory.json here: run this in the repo the factory runs on.'], code: 2 };
  }
  const target = s3Target(cfg.evidence?.s3);
  if (typeof target === 'string') return { ...r, err: [`${target}.`], code: 2 };
  const cards = asked.length ? asked.map(Number) : evidenceCards(root);
  if (!cards.length) return { ...r, out: ['No evidence in .factory/evidence/ to publish.'] };
  for (const n of cards) {
    const dir = path.join(root, '.factory', 'evidence', String(n));
    const file = path.join(dir, 'evidence.json');
    if (!fs.existsSync(file) || !fs.existsSync(path.join(dir, 'index.html'))) {
      r.err.push(`#${String(n)}: no evidence.json and index.html in ${path.relative(root, dir)}, skipped.`);
      r.code = 1;
      continue;
    }
    const record = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const pr = typeof record.pr === 'number' ? record.pr : null;
    if (dry) {
      const url = s3Url(target, s3Folders(target, n, runId(record.at)).run);
      r.out.push(`#${String(n)}: would upload to ${url}${pr ? ` and link it in PR #${String(pr)}` : ' (no PR)'}`);
      continue;
    }
    const up = await publishRun(target, n, dir, record);
    if (!up.ok) {
      r.err.push(`#${String(n)}: could not upload: ${up.why}`);
      r.code = 1;
      continue;
    }
    if (!pr) {
      r.out.push(`#${String(n)}: ${up.url} (no PR to link)`);
      continue;
    }
    try {
      const repo = cfg.repo ? ['-R', cfg.repo] : [];
      const body = (await exec('gh', ['pr', 'view', String(pr), ...repo, '--json', 'body', '-q', '.body'])).stdout;
      const next = withReportLink(body.replace(/\n$/, ''), up.url);
      if (next !== body.replace(/\n$/, '')) await exec('gh', ['pr', 'edit', String(pr), ...repo, '--body', next]);
      r.out.push(`#${String(n)}: ${up.url} → PR #${String(pr)}`);
    } catch (e) {
      r.err.push(
        `#${String(n)}: uploaded to ${up.url}, but PR #${String(pr)} was not updated: ${(e as Error).message.split('\n')[0] ?? ''}`,
      );
      r.code = 1;
    }
  }
  return r;
}
