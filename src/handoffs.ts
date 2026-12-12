// The pure half of the hand-off workflows (src/workflows.ts): which ones apply to a change, and how the hand-off
// names them. No config or GitHub here, so the tests import it directly.
import { parse } from 'yaml';
import { applies } from './checks.js';

export interface HandoffWorkflow {
  /** The workflow file under .github/workflows/, or its id. */
  workflow: string;
  /** Run it only when the branch changes one of these globs (any change when unset). */
  paths?: string[];
  inputs?: Record<string, string>;
  /** How long to wait for the run, in minutes (default 30). */
  timeoutMin?: number;
  /**
   * The command that does the same job on this machine, run instead of the workflow while `localCi` is on (GitHub
   * Actions unavailable): in the card's worktree, placeholders {sha} {branch} {pr}. What it changes or commits is pushed.
   */
  run?: string;
}
export interface WorkflowResult {
  workflow: string;
  url: string;
  conclusion: string;
  files: string[];
}
/** The workflows that apply to these changed files, in the order factory.json lists them. */
export const workflowsFor = (list: HandoffWorkflow[], files: string[]) =>
  list.filter((w) => applies({ run: w.workflow, paths: w.paths ?? [] }, files));

/** The hand-off's line about the workflows: each one, how it ended and the files it changed. */
export function describeResults(results: WorkflowResult[]): string {
  return results
    .map(
      (r) =>
        `- [${r.workflow}](${r.url || '#'}): ${r.conclusion}${r.files.length ? `; changed ${r.files.map((f) => `\`${f}\``).join(', ')}` : '; changed no files'}`,
    )
    .join('\n');
}

/** Whether a workflow file starts on a draft PR being marked ready (`pull_request` with `ready_for_review`). */
export function listensToReady(text: string): boolean {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return false;
  }
  const on = (doc as { on?: unknown } | null)?.on;
  const pr = on && typeof on === 'object' && !Array.isArray(on) ? (on as Record<string, unknown>).pull_request : null;
  const types = pr && typeof pr === 'object' ? (pr as { types?: unknown }).types : null;
  return Array.isArray(types) ? types.includes('ready_for_review') : types === 'ready_for_review';
}

/**
 * How CI comes to run on the PR's head once a hand-off workflow committed to it. That commit is pushed with
 * GITHUB_TOKEN, and GitHub starts no `pull_request` run for it (or one that waits for approval), so the required
 * checks never run on the head by themselves.
 * - `none`: no hand-off workflow committed; the head's own CI stands.
 * - `ready`: the PR is a draft and the CI workflow listens to `ready_for_review`, so marking it ready starts CI.
 * - `dispatch`: start `handoff.ci` on the branch.
 * - `missing`: nothing would start it; the owner has to name `handoff.ci`.
 */
export function ciStart(o: { committed: boolean; draft: boolean; ci?: string; readyListens: boolean }) {
  if (!o.committed) return 'none';
  if (o.draft && o.readyListens) return 'ready';
  return o.ci ? 'dispatch' : 'missing';
}
