// The CI fix loop: once a card's PR is handed over, a failing required check or a conflict with the base sends it back
// to the Builder for a fix round (counted toward `maxFixRounds`), and the Reviewer then reviews only the new commits.
// Pure: the loop gives it the PR as the snapshot read it.
import { isStatus } from './localci.js';
import type { GhCheck, GhPr } from './snapshot.js';

const FAILED = ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
const PASSED = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];

const nameOf = (k: GhCheck) => k.name || k.context || 'check';
/** When a check began: a queued run (no start yet) is the newest of all; a check with no time keeps its list order. */
const began = (k: GhCheck) => (k.startedAt === null ? Infinity : Date.parse(k.startedAt ?? k.createdAt ?? '') || 0);

/**
 * The newest run of each check on the commit. One commit can carry several runs of the same check: a workflow run that
 * `concurrency` cancelled when a newer one started, a re-run, or the hand-off's dispatched run next to the
 * `pull_request` one. Only the newest says how the check stands; an older one, cancelled or not, is history.
 */
export function latestChecks(checks: GhCheck[]): GhCheck[] {
  const newest = new Map<string, GhCheck>();
  for (const k of checks) {
    const seen = newest.get(nameOf(k));
    if (!seen || began(k) >= began(seen)) newest.set(nameOf(k), k);
  }
  return [...newest.values()];
}

/**
 * The PR's CI on its latest commit (the checks the snapshot read are that commit's). Passing needs proof: at least one
 * check, every one finished green, and each required check among them. No checks yet, a required check that has not
 * reported, or one still running is pending; any failure is failing. With `required` set, only those checks count.
 */
export function ciState(
  checks: GhCheck[],
  required: string[] | undefined,
  statusesOnly = false,
): 'failing' | 'passing' | 'pending' {
  const named = latestChecks(statusesOnly ? checks.filter(isStatus) : checks).map((k) => ({
    name: nameOf(k),
    status: (k.conclusion || k.state || '').toUpperCase(),
  }));
  const counted = required?.length ? named.filter((k) => required.includes(k.name)) : named;
  if (counted.some((k) => FAILED.includes(k.status))) return 'failing';
  if (!counted.length) return 'pending';
  if (required?.some((r) => !counted.some((k) => k.name === r))) return 'pending';
  return counted.every((k) => PASSED.includes(k.status)) ? 'passing' : 'pending';
}

/** Whether a handed-over PR is the owner's to merge: CI passed on its latest commit and it does not conflict. */
export const mergeReady = (ci: string | undefined, mergeable: string | undefined) =>
  ci === 'passing' && mergeable !== 'CONFLICTING';

/** What the Builder has to fix on this PR: each failing required check, and a conflict with the base. */
export function ciProblems(pr: GhPr, required: string[] | undefined, base: string, statusesOnly = false): string[] {
  const out: string[] = [];
  for (const k of latestChecks(statusesOnly ? pr.checks.filter(isStatus) : pr.checks)) {
    const name = nameOf(k);
    const status = (k.conclusion || k.state || '').toUpperCase();
    if (!FAILED.includes(status)) continue;
    if (required?.length && !required.includes(name)) continue;
    const url = k.detailsUrl || k.targetUrl || '';
    out.push(
      status === 'CANCELLED'
        ? `CI check \`${name}\` was cancelled${url ? ` (${url})` : ''} and no newer run replaced it: find out why (a timeout, a manual cancel), fix the cause if there is one, and push or re-run it.`
        : `CI check \`${name}\` failed${url ? ` (${url})` : ''}: read its log (\`gh run view --log-failed\` or the job's page), fix the cause, and run it locally first.`,
    );
  }
  if (pr.mergeable === 'CONFLICTING')
    out.push(
      `The branch conflicts with ${base}: merge origin/${base} into it, resolve the conflicts, and run the verify commands.`,
    );
  return out;
}

/** The key that says this head's problems were sent back already, so one failing head starts one fix round. */
export const ciKey = (pr: GhPr, problems: string[]) => `${pr.head ?? ''}:${problems.join('|')}`;

/** How often a PR waiting in Merge is read (FACTORY_MERGE_POLL_MS in tests). */
export const mergePollMs = () => Number(process.env.FACTORY_MERGE_POLL_MS) || 15_000;
/** Whether a card waits for its PR to be merged: in Merge with a PR, and no stop or pause holding it. */
export const awaitingMerge = (cards: { stage: string; pr?: number | null; waiting?: unknown; paused?: boolean }[]) =>
  cards.some((c) => c.stage === 'merge' && !!c.pr && !c.waiting && !c.paused);
