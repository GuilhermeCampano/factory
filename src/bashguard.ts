// What a read-only agent (the Reviewer, the Verifier) may not run through Bash (SAFE-08). Pure: no config, no repo,
// so the guard is checked the same in a test, on CI and in the hook script.

// Commands a read-only agent may not run: anything that writes git history or a remote, or changes the PR or issue.
const WRITES = [
  /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|push|merge|rebase|reset|revert|cherry-pick|am|apply|stash|tag|branch\s+-[dDmM]|checkout\s+-[bB]|switch\s+-[cC]|restore|rm|mv|add|worktree)\b/,
  // A comment on the PR is the Reviewer's walkthrough; everything else that changes the PR or the issue is refused.
  /\bgh\s+(?:pr\s+(?:merge|edit|ready|close|reopen|create)|issue\s+(?:edit|close|reopen|comment|create|delete)|repo\s+(?:edit|delete)|release\s+create)\b/,
  /\bgh\s+pr\s+review\b(?=.*--(?:approve|request-changes))/,
  /\bgh\s+api\b(?=.*(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE))/i,
];
// Editing the walkthrough in place (`gh api -X PATCH repos/<o>/<r>/issues/comments/<id>`) is the one mutating `gh api`
// call a reviewer may make; it is cut out of the command before the rest is checked, so it cannot hide another.
const EDIT_COMMENT =
  /\bgh\s+api\s+(?:-X|--method)\s*PATCH\s+repos\/(?:[\w.-]+|\{owner\})\/(?:[\w.-]+|\{repo\})\/issues\/comments\/\d+/gi;
/** Why a read-only agent may not run `command`, or null when it may. */
export function refuseBash(command: string): string | null {
  return WRITES.some((r) => r.test(command.replace(EDIT_COMMENT, 'gh api')))
    ? 'Refused: this agent is read-only. It may not change the code, git history, the PR or the issue.'
    : null;
}
