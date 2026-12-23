// The spec's history, kept by the factory as the card moves (docs/format/spec.md): `status`, `review_round`, one
// `## Review log` round per review or fix round, and the `## Run result` at hand-off. The agents never write these.
// Each change is a commit on the card's branch; the hand-off pushes them with the run result. Only a v1 spec is
// touched, and a failure here is logged, never fatal: bookkeeping must not stop a card.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sh } from './config.js';
import { evidenceDir } from './crew.js';
import { passedLine, scoreOf } from './evidence.js';
import { readFrontmatter, setFields } from './format.js';
import { setPush } from './limits.js';
import { appendRound, putSection, readSpecLog, renderRunResult, type Finding, type Round } from './speclog.js';
import { resolveTakenIn, writeItem } from './deferred.js';
import { emit, today } from './state.js';
import type { Answer, Card, OpenRound, Stage } from './types.js';

export const specPath = (c: Card) => c.spec || `docs/specs/${c.change}.md`;

/** The spec status each stage means; a stage not listed leaves it as it is. */
export const STAGE_STATUS: Partial<Record<Stage, string>> = {
  build: 'building',
  review: 'in-review',
  verify: 'verifying',
};

const LETTER: Record<string, string> = {
  blocker: 'B',
  question: 'Q',
  nit: 'N',
  deferred: 'D',
  'pre-existing': 'P',
};

function readV1(c: Card): string | null {
  const f = path.join(c.worktree, specPath(c));
  if (!fs.existsSync(f)) return null;
  const text = fs.readFileSync(f, 'utf8');
  return readFrontmatter(text).data?.format === 'factory/spec@1' ? text : null;
}

async function edit(
  c: Card,
  what: string,
  change: (text: string) => string,
  also: () => string[] = () => [],
): Promise<boolean> {
  try {
    const text = readV1(c);
    if (text == null) return false;
    const next = change(text);
    const files = [specPath(c), ...also()];
    if (next === text && files.length === 1) return true;
    fs.writeFileSync(path.join(c.worktree, specPath(c)), next);
    // The factory's own bookkeeping: the repo's commit hooks (formatters, linters) are for the agents' work.
    await sh('git', ['add', '--', ...files], c.worktree);
    await sh('git', ['commit', '--no-verify', '-q', '-m', `docs(spec): ${what}`, '--', ...files], c.worktree);
    return true;
  } catch (e) {
    emit(c.number, { kind: 'progress', text: `could not record ${what} in the spec: ${(e as Error).message}` });
    return false;
  }
}

/** Sets the spec's `status` for the stage the card just moved to. */
export function recordStage(c: Card): Promise<boolean> {
  const status = STAGE_STATUS[c.stage];
  if (!status) return Promise.resolve(false);
  return edit(c, `status ${status}`, (t) =>
    readFrontmatter(t).data?.status === status ? t : setFields(t, { status, updated: today() }),
  );
}

/** Numbers findings by bucket (B1, N1, D1...), in the order given. */
export function numbered(
  findings: { bucket: string; text: string; where?: string; settle?: string; lens?: string }[],
  letter?: string,
): Finding[] {
  const seen: Record<string, number> = {};
  return findings.map((f) => {
    const l = letter ?? LETTER[f.bucket] ?? 'X';
    seen[l] = (seen[l] ?? 0) + 1;
    return {
      id: `${l}${seen[l]}`,
      bucket: f.bucket,
      text: f.text,
      ...(f.where ? { where: f.where } : {}),
      ...(f.settle ? { settle: f.settle } : {}),
      ...(f.lens?.trim() ? { lens: f.lens.trim() } : {}),
      verdict: '',
    };
  });
}

/** A round's reviewers as the reviewer reported them: `solo`, or the lenses it ran. */
export function reviewersOf(r: Answer): OpenRound['reviewers'] {
  const list = (r.reviewers || []).filter((x) => x.trim());
  return !list.length || (list.length === 1 && list[0] === 'solo') ? 'solo' : list;
}

/** The rounds the card's spec records so far, oldest first; none without a spec. */
export const reviewLogOf = (c: Card): Round[] => {
  const file = path.join(c.worktree, specPath(c));
  return fs.existsSync(file) ? (readSpecLog(fs.readFileSync(file, 'utf8')).log.reviewLog ?? []) : [];
};

/** Starts a round whose blockers or questions go to the Builder; it is written when the fix ends. */
export function openRound(c: Card, reviewers: OpenRound['reviewers'], findings: Finding[]): void {
  c.openRound = { reviewers, findings };
}

/** What the Builder is asked to fix, each with its id so it can say which it rejected. */
export const toFix = (findings: Finding[]) =>
  findings
    .filter((f) => f.bucket === 'blocker' || f.bucket === 'question')
    .map((f) => `${f.id}: ${f.text}${f.where ? ` (${f.where})` : ''}`);

/**
 * Closes the open round (or a clean review's) and writes it: blockers and questions are fixed unless the Builder
 * rejected them; nits and deferred items were posted on the PR.
 */
export async function closeRound(c: Card, fixed: string, rejected: { id: string; why: string }[] = []): Promise<void> {
  const open = c.openRound;
  if (!open) return;
  c.openRound = undefined; // written or not (an older spec, a failed commit), the round is over
  const spec = readV1(c);
  // Deferred and pre-existing findings each become an item in the deferred-work log, on this branch.
  const logged = new Map<string, string>();
  const items: string[] = [];
  if (spec != null) {
    const round = (readSpecLog(spec).log.reviewLog?.length ?? 0) + 1;
    for (const f of open.findings)
      if (f.bucket === 'deferred' || f.bucket === 'pre-existing')
        try {
          const item = await writeItem(c, f, round, today());
          logged.set(f.id, item.id);
          items.push(item.file);
        } catch (e) {
          emit(c.number, { kind: 'progress', text: `could not log ${f.id} as deferred work: ${(e as Error).message}` });
        }
  }
  const findings = open.findings.map((f) => {
    const no = rejected.find((x) => x.id === f.id);
    const acted = f.bucket === 'blocker' || f.bucket === 'question';
    const dw = logged.get(f.id);
    const verdict = acted
      ? no
        ? `rejected: ${no.why.trim() || 'no reason given'}`
        : 'fixed'
      : dw
        ? `logged as ${dw}`
        : 'posted';
    return { id: f.id, bucket: f.bucket, text: f.text, ...(f.where ? { where: f.where } : {}), verdict };
  });
  await edit(
    c,
    'review log',
    (t) => {
      const r = appendRound(t, {
        date: today(),
        reviewers: open.reviewers,
        findings,
        fixed: oneLine(fixed) || 'nothing',
      });
      return setFields(r.text, { review_round: r.round, updated: today() });
    },
    () => items,
  );
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The hand-off: the Run result, `status: done`, and a push of the spec's commits. */
export async function recordRunResult(c: Card): Promise<void> {
  const file = path.join(evidenceDir(c.number), 'evidence.json');
  let score = '0 / 0 passed';
  try {
    const e = JSON.parse(fs.readFileSync(file, 'utf8')) as { score?: unknown; cases?: unknown };
    // Counted from the cases: an older record's string score is only a fallback.
    if (Array.isArray(e.cases)) score = passedLine(scoreOf(e.cases as { result?: unknown }[]));
    else if (typeof e.score === 'string') score = e.score;
  } catch {
    // no evidence: the score says nothing was proved
  }
  const run = {
    score,
    pr: `#${c.pr ?? 0}`,
    evidence: path.relative(ROOT, file),
    fixRounds: c.fixRounds,
  };
  let resolved: string[] = [];
  const ok = await edit(
    c,
    'run result',
    (t) => {
      resolved = resolveTakenIn(c, t, today()); // the deferred items this story took in
      return setFields(putSection(t, 'Run result', renderRunResult(run)), { status: 'done', updated: today() });
    },
    () => resolved,
  );
  if (!ok) return;
  try {
    await setPush(c, true);
    await sh('git', ['push', '-q', 'origin', `HEAD:refs/heads/${c.branch}`], c.worktree);
  } catch (e) {
    emit(c.number, { kind: 'progress', text: `could not push the spec's history: ${(e as Error).message}` });
  }
}
