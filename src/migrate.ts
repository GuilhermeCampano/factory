// `factory migrate [--write] [--status <s>] [path ...]`: carries files from before v1 up to the current formats.
// A dry run (the default) prints the diff of every file it would change; --write rewrites them and validates them.
// Specs and evidence have migrations; other kinds from before v1 are named for a hand rewrite.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { checkText, readFrontmatter } from './format.js';
import { scoreOf } from './evidence.js';
import { findArtifacts, kindFromPath } from './validate.js';

export interface SpecFacts {
  file: string; // the path, for the issue number in `issue-<n>-<slug>.md`
  baseline: string; // a short commit SHA
  status: string;
  today: string;
}

const yamlString = (s: string) =>
  /^[\w][\w .,()/-]*$/.test(s) && !/: |\s$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`;

/** A spec from before v1 (`# Title (#n)`, an `Impact:` line) rewritten as factory/spec@1. Null if it is not one. */
export function migrateSpec(text: string, facts: SpecFacts): string | null {
  if (readFrontmatter(text).data) return null; // it has frontmatter: v1 already, or not a spec this knows
  const body = text.replace(/\r\n/g, '\n');
  const heading = /^# (.+)$/m.exec(body);
  const n = /\(#(\d+)\)\s*$/.exec(heading?.[1] ?? '')?.[1] ?? /issue-(\d+)/.exec(path.basename(facts.file))?.[1];
  if (!heading || !n) return null;
  const rawTitle = (heading[1] ?? '').replace(/\s*\(#\d+\)\s*$/, '').trim();
  const code = /^([A-Z]{2,5}-\d{2,}):\s*/.exec(rawTitle);
  const title = code ? rawTitle.slice(code[0].length) : rawTitle;
  const impactLine = /^Impact:\s*(high|medium|low)\b\.?[ \t]*(.*)\n?/im.exec(body);
  const impact = impactLine?.[1]?.toLowerCase() ?? 'medium';
  const reason = impactLine?.[2]?.trim() || 'Not recorded before v1.';
  const rest = impactLine ? body.replace(impactLine[0], '').replace(/\n{3,}/g, '\n\n') : body;
  const fields = [
    'format: factory/spec@1',
    ...(code?.[1] ? [`code: ${code[1]}`, `epic: ${code[1].split('-')[0] ?? ''}`] : []),
    `issue: '#${n}'`,
    `title: ${yamlString(title)}`,
    `impact: ${impact}`,
    `impact_reason: ${yamlString(reason)}`,
    `status: ${facts.status}`,
    `baseline: '${facts.baseline}'`,
    'review_round: 0',
    `updated: ${facts.today}`,
  ];
  return `---\n${fields.join('\n')}\n---\n${rest.replace(/^\n+/, '')}`;
}

/** Evidence from before v1 rewritten as factory/evidence@1. Null if it is not one. */
export function migrateEvidence(text: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || 'format' in parsed) return null;
  const e = parsed as Record<string, unknown>;
  const cases = (Array.isArray(e.cases) ? e.cases : []) as Record<string, unknown>[];
  const { code, ...rest } = e;
  const out: Record<string, unknown> = {
    format: 'factory/evidence@1',
    ...rest,
    ...(typeof code === 'string' ? { code } : {}),
    score: scoreOf(cases),
    // Before v1 a case could leave out how it was checked and its proof.
    cases: cases.map((c) => ({ ...c, check: c.check ?? 'manual', proof: c.proof ?? 'not recorded before v1' })),
    ran: e.ran ?? [],
    found: e.found ?? [],
    excerpts: Array.isArray(code) ? code : (e.excerpts ?? []),
  };
  return JSON.stringify(out, null, 2) + '\n';
}

const git = (root: string, ...args: string[]) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

/** The base commit a spec was planned on: the parent of the commit that added it, else HEAD. */
function baselineOf(root: string, file: string): string {
  const added = git(root, 'log', '--diff-filter=A', '--format=%h', '-1', '--', file);
  return (
    (added && git(root, 'rev-parse', '--short', `${added}^`)) ||
    added ||
    git(root, 'rev-parse', '--short', 'HEAD') ||
    '0000000'
  );
}

function diff(file: string, before: string, after: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-migrate-'));
  const a = path.join(dir, 'a'),
    b = path.join(dir, 'b');
  fs.writeFileSync(a, before);
  fs.writeFileSync(b, after);
  const r = spawnSync('git', ['diff', '--no-index', '--no-color', '--', a, b], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  return r.stdout
    .replace(/^diff --git .*\n/m, '')
    .replace(/^index .*\n/m, '')
    .replace(/^--- .*$/m, `--- a/${file}`)
    .replace(/^\+\+\+ .*$/m, `+++ b/${file}`)
    .trimEnd();
}

const USAGE = `Usage: factory migrate [--write] [--status <status>] [path ...]

Rewrites files from before v1 (specs and evidence) in the current formats. Without --write it only prints the diff.
With no path: every artifact where the formats put them.

  --write            rewrite the files, then validate them
  --status <status>  the status old specs get (default: done, since a spec on the base branch was merged)

Exit status: 0 nothing left to do or all written and valid, 1 a file needs a hand rewrite or fails after it, 2 bad usage.`;

const STATUSES = ['planned', 'building', 'in-review', 'verifying', 'done', 'stopped'];

export function migrate(
  argv: string[],
  root: string,
  today = new Date().toISOString().slice(0, 10),
): { out: string[]; err: string[]; code: number } {
  const args = [...argv];
  let write = false;
  let status = 'done';
  const paths: string[] = [];
  while (args.length) {
    const a = args.shift() ?? '';
    if (a === '--help' || a === '-h') return { out: [USAGE], err: [], code: 0 };
    else if (a === '--write') write = true;
    else if (a === '--status') status = args.shift() ?? '';
    else if (a.startsWith('-')) return { out: [], err: [`factory migrate: unknown option ${a}`, USAGE], code: 2 };
    else paths.push(a);
  }
  if (!STATUSES.includes(status))
    return { out: [], err: [`factory migrate: --status must be one of ${STATUSES.join(', ')}`], code: 2 };
  const missing = paths.find(
    (p) => !fs.existsSync(path.resolve(root, p)) || !fs.statSync(path.resolve(root, p)).isFile(),
  );
  if (missing) return { out: [], err: [`factory migrate: no such file: ${missing}`], code: 2 };
  const files = paths.length ? paths.map((p) => path.relative(root, path.resolve(root, p))) : findArtifacts(root);

  const out: string[] = [];
  const err: string[] = [];
  let changed = 0,
    handWork = 0,
    failed = 0;
  for (const file of files) {
    const before = fs.readFileSync(path.join(root, file), 'utf8');
    const kind = kindFromPath(file);
    const isJson = file.endsWith('.json');
    if (
      !checkText(before, { json: isJson, ...(kind ? { kind } : {}) }).problems.some(
        (p) => p.rule === 'format/frontmatter' || p.rule === 'format/version',
      )
    )
      continue; // already in a current format (or only wrong in ways a migration doesn't fix: `factory validate` says)
    const after =
      kind === 'spec'
        ? migrateSpec(before, { file, baseline: baselineOf(root, file), status, today })
        : kind === 'evidence'
          ? migrateEvidence(before)
          : null;
    if (after == null) {
      handWork++;
      err.push(`${file}: no migration for this file${kind ? ` (${kind})` : ''}: rewrite it by hand (docs/format/)`);
      continue;
    }
    changed++;
    out.push(diff(file, before, after));
    if (!write) continue;
    fs.writeFileSync(path.join(root, file), after);
    const problems = checkText(after, { json: isJson }).problems;
    if (problems.length) {
      failed++;
      for (const p of problems) err.push(`${file}:${p.line}: ${p.rule}: ${p.message}`);
    }
  }
  err.push(
    changed || handWork
      ? `factory migrate: ${changed} file${changed === 1 ? '' : 's'} ${write ? 'rewritten' : 'to rewrite'}${handWork ? `, ${handWork} to rewrite by hand` : ''}${failed ? `, ${failed} still invalid` : ''}${!write && changed ? '. Run again with --write to apply.' : ''}`
      : 'factory migrate: nothing to migrate',
  );
  return { out, err, code: handWork || failed ? 1 : 0 };
}
