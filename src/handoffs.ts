// The pure half of the hand-off workflows (src/workflows.ts): which ones apply to a change, and how the hand-off
// names them. No config or GitHub here, so the tests import it directly.
import { applies } from './checks.js';

export interface HandoffWorkflow {
  /** The workflow file under .github/workflows/, or its id. */
  workflow: string;
  /** Run it only when the branch changes one of these globs (any change when unset). */
  paths?: string[];
  inputs?: Record<string, string>;
  /** How long to wait for the run, in minutes (default 30). */
  timeoutMin?: number;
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
