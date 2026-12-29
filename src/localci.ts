// Local CI: when GitHub Actions can't run (a billing block, an outage, no minutes left), the factory runs the project's
// own CI command on this machine for each handed-over PR's head, and that command posts one GitHub commit status per
// check. Commit statuses are not part of Actions, so the PR, the factory and branch protection read them as usual.
// `localCi` in factory.json turns it on. Pure: the loop and src/localcirun.ts give it the PR and what already ran.
import type { GhCheck } from './snapshot.js';

export interface LocalCi {
  /** The command, run in a clean checkout of the head: placeholders {sha} {branch} {pr}. */
  run: string;
  /** Minutes before the run is stopped and its unreported checks are marked as errors (default 60). */
  timeoutMin?: number;
}

/** A commit status (`context`), not a check run (`name`): the only kind local CI counts. */
export const isStatus = (k: GhCheck) => !k.name && !!k.context;

/**
 * Whether local CI should run on this head: on, the PR open and handed over, the head known, not run on it already,
 * and no required check has a status on it yet (a status means someone ran the command by hand, or it is running).
 */
export function needsRun(o: {
  on: boolean;
  open: boolean;
  stage: string;
  head?: string;
  checks: GhCheck[];
  required?: string[];
  ran: Record<string, unknown>;
}): boolean {
  if (!o.on || !o.open || o.stage !== 'merge' || !o.head || o.ran[o.head]) return false;
  const statuses = o.checks.filter(isStatus).map((k) => k.context ?? '');
  const wanted = o.required?.length ? o.required : [];
  return wanted.length ? !wanted.some((r) => statuses.includes(r)) : !statuses.length;
}

/** The command with its placeholders filled; each value is shell-quoted, so a branch name can't run anything. */
export function expand(run: string, vars: { sha: string; branch: string; pr: number }): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return run
    .replaceAll('{sha}', q(vars.sha))
    .replaceAll('{branch}', q(vars.branch))
    .replaceAll('{pr}', q(String(vars.pr)));
}

/**
 * The required checks the run left without a final status: those get an `error` status, so a crashed or timed-out run
 * fails the PR instead of leaving it pending forever. `reported` is each context's newest state on the head.
 */
export function unreported(required: string[] | undefined, reported: Record<string, string>): string[] {
  return (required ?? []).filter((r) => !['success', 'failure', 'error'].includes(reported[r] ?? ''));
}

/**
 * The Gate A checks Gate B need not run again on this head: those that ran and passed (or passed on a rerun) on Gate
 * A's last passing head, when that head is an ancestor of this one, no merge came in between (the base merged in is
 * new code), and none of the files changed since is in the check's paths. A check with no paths holds only when
 * nothing changed at all. A check kept from an earlier head, or no longer in factory.json as it ran, never counts.
 * The command reads the list from FACTORY_GATE_PASSED, one command per line, exactly as factory.json writes it.
 */
export function provenByGate(o: {
  gate: { sha: string; state: string; checks: { run: string; result: string; kept?: boolean }[] } | undefined;
  checks: { run: string; paths: string[] }[];
  /** Whether Gate A's head is an ancestor of this one. */
  ancestor: boolean;
  /** Whether a merge commit lies between the two heads. */
  merged: boolean;
  /** The files changed between the two heads; null when git could not say. */
  changed: string[] | null;
  matches: (file: string, glob: string) => boolean;
}): string[] {
  const g = o.gate;
  if (!g || g.state !== 'pass' || !o.ancestor || o.merged || o.changed == null) return [];
  const changed = o.changed;
  return g.checks
    .filter((k) => (k.result === 'pass' || k.result === 'flaky') && !k.kept)
    .flatMap((k) => {
      const now = o.checks.find((x) => x.run === k.run);
      if (!now) return [];
      const touched = now.paths.length
        ? changed.some((f) => now.paths.some((p) => o.matches(f, p)))
        : changed.length > 0;
      return touched ? [] : [k.run];
    });
}

/**
 * The required checks that failed on a head, as its commit statuses say: what a rerun runs again (FACTORY_CI_ONLY),
 * while the passing ones keep their statuses. Empty when none failed or none is required.
 */
export function failedContexts(checks: GhCheck[], required: string[] | undefined): string[] {
  // The newest status of each context is how it stands: a rerun's statuses replace the first run's.
  const newest = new Map<string, { at: number; state: string }>();
  for (const k of checks.filter(isStatus)) {
    const at = Date.parse(k.createdAt ?? '') || 0;
    const seen = newest.get(k.context ?? '');
    if (!seen || at >= seen.at) newest.set(k.context ?? '', { at, state: (k.state ?? '').toUpperCase() });
  }
  return (required ?? []).filter((r) => ['FAILURE', 'ERROR'].includes(newest.get(r)?.state ?? ''));
}
