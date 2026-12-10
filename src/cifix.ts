// The CI fix loop: once a card's PR is handed over, a failing required check or a conflict with the base sends it back
// to the Builder for a fix round (counted toward `maxFixRounds`), and the Reviewer then reviews only the new commits.
// Pure: the loop gives it the PR as the snapshot read it.
import type { GhCheck, GhPr } from './snapshot.js';

const FAILED = ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
const PASSED = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];

/**
 * The PR's CI on its latest commit (the checks the snapshot read are that commit's). Passing needs proof: at least one
 * check, every one finished green, and each required check among them. No checks yet, a required check that has not
 * reported, or one still running is pending; any failure is failing. With `required` set, only those checks count.
 */
export function ciState(checks: GhCheck[], required: string[] | undefined): 'failing' | 'passing' | 'pending' {
  const named = checks.map((k) => ({
    name: k.name || k.context || 'check',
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
export function ciProblems(pr: GhPr, required: string[] | undefined, base: string): string[] {
  const out: string[] = [];
  for (const k of pr.checks) {
    const name = k.name || k.context || 'check';
    const status = (k.conclusion || k.state || '').toUpperCase();
    if (!FAILED.includes(status)) continue;
    if (required?.length && !required.includes(name)) continue;
    const url = k.detailsUrl || k.targetUrl || '';
    out.push(
      `CI check \`${name}\` failed${url ? ` (${url})` : ''}: read its log (\`gh run view --log-failed\` or the job's page), fix the cause, and run it locally first.`,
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
