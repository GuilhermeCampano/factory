// The CI fix loop: once a card's PR is handed over, a failing required check or a conflict with the base sends it back
// to the Builder for a fix round (counted toward `maxFixRounds`), and the Reviewer then reviews only the new commits.
// Pure: the loop gives it the PR as the snapshot read it.
import type { GhPr } from './snapshot.js';

const FAILED = ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];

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
