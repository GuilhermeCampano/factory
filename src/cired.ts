// A handed-over PR that is red: only a check that judged the code and failed costs a fix round (#234). A run that never
// judged the code (cancelled, refused, crashed) runs once more and is then reported as CI unavailable, and a conflict
// alone is merged by the factory when git can do it cleanly. The rules are pure in src/cifix.ts; this does the work.
import { record } from './activity.js';
import { ciKey, ciTrouble, latestChecks, runIdOf } from './cifix.js';
import { cfg, sh } from './config.js';
import { gh } from './github.js';
import { gateOf } from './gate.js';
import { localCiBusy, localCiFailing, retryLocalCi } from './localcirun.js';
import { ciFix } from './pipeline.js';
import type { GhPr } from './snapshot.js';
import { emit, save } from './state.js';
import type { Card } from './types.js';

/** Re-runs the failed jobs of each Actions run behind a failing check, once per head; false when there is none. */
async function rerunActions(c: Card, pr: GhPr): Promise<boolean> {
  const runs = new Set(
    latestChecks(pr.checks)
      .map(runIdOf)
      .filter((id): id is string => !!id),
  );
  if (!runs.size) return false;
  for (const id of runs) await gh('run', 'rerun', id, '--failed', '-R', cfg.repo).catch(() => '');
  emit(c.number, { kind: 'progress', text: `CI did not run on ${(pr.head ?? '').slice(0, 7)}: re-running it once` });
  return true;
}

/** Merges the base into the card's branch and pushes it; false when git can't do it alone (a real conflict). */
async function mergeBase(c: Card): Promise<boolean> {
  try {
    await sh('git', ['fetch', '-q', 'origin', cfg.base], c.worktree);
    await sh('git', ['merge', '--no-edit', `origin/${cfg.base}`], c.worktree);
    await sh('git', ['push', '-q', 'origin', `HEAD:refs/heads/${c.branch}`], c.worktree);
    return true;
  } catch {
    await sh('git', ['merge', '--abort'], c.worktree).catch(() => '');
    return false;
  }
}

/**
 * What to do about a red or conflicting PR, once per head. `problems` are the Builder's items (src/cifix.ts
 * ciProblems). Retries first; only a real failure, or a conflict git can't merge, goes to the Builder.
 */
export async function handleRed(c: Card, pr: GhPr, problems: string[], local: boolean): Promise<void> {
  const head = pr.head ?? '';
  const trouble = ciTrouble(pr, cfg.requiredChecks, local);
  if (trouble === 'none' || (local && localCiBusy(head))) return;
  const key = ciKey(pr, problems);
  if (trouble === 'conflict') {
    c.ciSent = key;
    save();
    if (await mergeBase(c)) {
      record('factory', `Merged ${cfg.base} into PR #${String(c.pr)}: it no longer conflicts.`, { card: c.number });
      return;
    }
    return ciFix(c, problems, head, { count: false });
  }
  // A red head runs once more first: a flaky test or a refused run should not cost a fix round.
  const ref = { card: c.number, pr: c.pr ?? 0, sha: head, branch: c.branch };
  if (local ? retryLocalCi(ref) : c.ciRetried !== head && (await rerunActions(c, pr))) {
    c.ciRetried = head;
    save();
    return;
  }
  c.ciSent = key;
  save();
  // With local CI the log is on this machine: the Builder gets its failing lines, not a link to read it all.
  const lines = local && trouble === 'failing' ? localCiFailing(head, gateOf(cfg.gate)?.maxLines) : null;
  if (lines) problems = [...problems, lines];
  if (trouble === 'infra') {
    record(
      'factory',
      `CI did not run on PR #${String(c.pr)} (${head.slice(0, 7)}), twice: cancelled, refused or crashed. Not a fix round: re-run CI when it is back.`,
      { card: c.number, kind: 'error' },
    );
    return;
  }
  return ciFix(c, problems, head);
}
