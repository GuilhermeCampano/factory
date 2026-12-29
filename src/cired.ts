// A handed-over PR that is red: only a check that judged the code and failed costs a fix round (#234). A run that never
// judged the code (cancelled, refused, crashed) runs once more and is then reported as CI unavailable, and a conflict
// alone is merged by the factory when git can do it cleanly. The rules are pure in src/cifix.ts; this does the work.
import { record } from './activity.js';
import { ciKey, ciTrouble, latestChecks, runIdOf } from './cifix.js';
import { cfg } from './config.js';
import { gh } from './github.js';
import { gateOf } from './gate.js';
import { conflictItem, settledLine } from './conflicts.js';
import { mergeBase } from './mergebase.js';
import { failedContexts } from './localci.js';
import { localCiBusy, localCiFailing, localCiMachine, logFileFor, retryLocalCi } from './localcirun.js';
import { stop } from './stops.js';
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
    const m = await mergeBase(c);
    if (m.ok) {
      record(
        'factory',
        m.settled.length
          ? `${settledLine(cfg.base, m.settled)} PR #${String(c.pr)} no longer conflicts.`
          : `Merged ${cfg.base} into PR #${String(c.pr)}: it no longer conflicts.`,
        { card: c.number },
      );
      return;
    }
    // Only the files no rule settles are the Builder's: say which.
    const items = m.left.length
      ? problems.map((p) => (/^The branch conflicts with /.test(p) ? conflictItem(cfg.base, m.left) : p))
      : problems;
    return ciFix(c, items, head, { count: false });
  }
  // A red head runs once more first: a flaky test or a refused run should not cost a fix round.
  const ref = { card: c.number, pr: c.pr ?? 0, sha: head, branch: c.branch };
  if (
    local
      ? retryLocalCi(ref, failedContexts(pr.checks, cfg.requiredChecks))
      : c.ciRetried !== head && (await rerunActions(c, pr))
  ) {
    c.ciRetried = head;
    save();
    return;
  }
  c.ciSent = key;
  save();
  // A full disk or a stopped Docker is the machine's, not the code's: the owner fixes it, the Builder gets no round.
  const machine = local && trouble === 'failing' ? localCiMachine(head) : null;
  if (machine) {
    c.ciMachine = head;
    save();
    record(
      'factory',
      `Gate B could not judge PR #${String(c.pr)} (${head.slice(0, 7)}): ${machine}. Not a fix round.`,
      { card: c.number, kind: 'error' },
    );
    return stop(c, `Gate B could not run: ${machine}`, [
      {
        text: `Local CI failed on ${head.slice(0, 7)} because ${machine}, not because of the code (the log is \`${logFileFor(head)}\`). Fix it on this machine, then reply "rerun" to run the failed checks again.`,
        options: [],
      },
    ]);
  }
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

/**
 * The owner answered a Gate B machine stop: the failed checks run again on the same head, at no cost to the Builder.
 * A head that moved on in the meantime needs nothing: its own run starts as usual.
 */
export function answerGateB(c: Card, pr: GhPr): boolean {
  if (c.stage !== 'merge' || !c.answer || !c.ciMachine) return false;
  const head = pr.head ?? '';
  const same = c.ciMachine === head;
  c.answer = null;
  c.ciMachine = undefined;
  c.ciSent = undefined;
  save();
  if (same)
    retryLocalCi(
      { card: c.number, pr: c.pr ?? 0, sha: head, branch: c.branch },
      failedContexts(pr.checks, cfg.requiredChecks),
      true,
    );
  return true;
}
