// The CI fix loop: once a card's PR is handed over, a failing required check sends it back to the Builder for a fix
// round (counted toward `maxFixRounds`), and the Reviewer then reviews only the new commits. A run that never judged
// the code (cancelled, refused, crashed) is retried instead, and a conflict alone is merged by the factory (#234).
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

/** Statuses that say the run never got to judge the code: it was stopped or could not start. */
const NOT_RUN = ['CANCELLED', 'STARTUP_FAILURE'];

/**
 * Why a handed-over PR is red, so only a real failure costs a fix round (#234):
 * - `infra`: the run never judged the code. Every failing check was cancelled or could not start, or every required
 *   check (two or more) failed at once, as when Actions is refused or the local runner crashes. Retried, then reported.
 * - `conflict`: no check fails, but the branch conflicts with the base. The factory merges the base itself when it can.
 * - `failing`: a check judged the code and failed. A fix round for the Builder.
 * - `none`: nothing to do.
 */
export function ciTrouble(
  pr: GhPr,
  required: string[] | undefined,
  statusesOnly = false,
): 'none' | 'infra' | 'conflict' | 'failing' {
  const named = latestChecks(statusesOnly ? pr.checks.filter(isStatus) : pr.checks).map((k) => ({
    name: nameOf(k),
    status: (k.conclusion || k.state || '').toUpperCase(),
  }));
  const counted = required?.length ? named.filter((k) => required.includes(k.name)) : named;
  const failed = counted.filter((k) => FAILED.includes(k.status));
  if (!failed.length) return pr.mergeable === 'CONFLICTING' ? 'conflict' : 'none';
  if (failed.every((k) => NOT_RUN.includes(k.status))) return 'infra';
  const all = required?.length ?? 0;
  if (all >= 2 && required?.every((r) => failed.some((k) => k.name === r))) return 'infra';
  return 'failing';
}

/** The Actions run behind a failing check, from its details link, so it can be re-run once; null for a status. */
export const runIdOf = (k: GhCheck) => /\/actions\/runs\/(\d+)/.exec(k.detailsUrl ?? '')?.[1] ?? null;

/** The key that says this head's problems were sent back already, so one failing head starts one fix round. */
export const ciKey = (pr: GhPr, problems: string[]) => `${pr.head ?? ''}:${problems.join('|')}`;

/** How often a PR waiting in Merge is read (FACTORY_MERGE_POLL_MS in tests). */
export const mergePollMs = () => Number(process.env.FACTORY_MERGE_POLL_MS) || 15_000;
/** Whether a card waits for its PR to be merged: in Merge with a PR, and no stop or pause holding it. */
export const awaitingMerge = (cards: { stage: string; pr?: number | null; waiting?: unknown; paused?: boolean }[]) =>
  cards.some((c) => c.stage === 'merge' && !!c.pr && !c.waiting && !c.paused);

// ---------- CI on the base branch's head (src/mainci.ts), from the REST answers ----------
export interface RestRun {
  name: string;
  status?: string;
  conclusion?: string | null;
  started_at?: string | null;
  details_url?: string;
}
export interface RestStatus {
  context: string;
  state: string;
  created_at?: string;
  target_url?: string;
}

/** The REST answers in the snapshot's shape, so cifix's rules read them as they read a PR's checks. */
export function checksOf(runs: RestRun[], statuses: RestStatus[]): GhCheck[] {
  return [
    ...runs.map((r) => ({
      name: r.name,
      conclusion: r.conclusion ? r.conclusion.toUpperCase() : null,
      state: r.status === 'completed' ? undefined : 'PENDING',
      startedAt: r.started_at ?? null,
      detailsUrl: r.details_url,
    })),
    // The REST list holds every status ever posted, newest first, with times to the second: the first of each context
    // is its state now, so a pending and a success posted in one second do not tie.
    ...statuses
      .filter((s, i) => statuses.findIndex((x) => x.context === s.context) === i)
      .map((s) => ({
        context: s.context,
        state: s.state.toUpperCase(),
        createdAt: s.created_at,
        targetUrl: s.target_url,
      })),
  ];
}

/**
 * How CI stands on one commit. With local CI on, only commit statuses count (as on a PR). No check at all is `none`:
 * nothing ran on it, which a nightly CI leaves after every merge. Nothing running but a required check that never
 * reported is `incomplete` (a PR-only job, say), with those checks in `missing`: not running, and CI can run again.
 */
export function mainCiOf(
  checks: GhCheck[],
  required: string[] | undefined,
  statusesOnly: boolean,
): {
  state: 'passing' | 'failing' | 'pending' | 'none' | 'incomplete';
  checks: { name: string; status: string }[];
  missing?: string[];
} {
  const seen = latestChecks(statusesOnly ? checks.filter(isStatus) : checks);
  const counted = required?.length ? seen.filter((k) => required.includes(k.name || k.context || '')) : seen;
  const list = counted.map((k) => ({
    name: k.name || k.context || 'check',
    status: (k.conclusion || k.state || 'PENDING').toUpperCase(),
  }));
  if (!list.length) return { state: 'none', checks: [] };
  const state = ciState(checks, required, statusesOnly);
  const missing = (required ?? []).filter((r) => !list.some((k) => k.name === r));
  const going = list.some((k) => !k.status || ['PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED'].includes(k.status));
  if (state === 'pending' && missing.length && !going) return { state: 'incomplete', checks: list, missing };
  return { state, checks: list };
}
