// What each agent may touch (SAFE-08). A read-only agent (the Reviewer and the Verifier, `access: read-only` in
// agents/*.md) gets no editing tools, a Bash guard that refuses commands that change the repo or GitHub, and git
// hooks in the card's worktree that refuse a commit or push from it. Every agent runs with an allowlisted
// environment: what Claude Code, git, gh and a build need, plus the names in factory.json's `agentEnv`, and no other
// secrets of the owner's shell.
import fs from 'node:fs';
import path from 'node:path';
import type { HookCallbackMatcher, HookEvent } from '@anthropic-ai/claude-agent-sdk';
import type { Card } from './types.js';
import { DATA, cfg, sh } from './config.js';
import { hookScript } from './hookscript.js';

/** Variables every agent gets when the factory has them: the shell, locale, proxies, and the Claude Code and gh logins. */
const BASE = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'TERM',
  'TMPDIR',
  'TZ',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_HOST',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CONFIG_DIR',
];
const PREFIXES = ['LC_', 'XDG_', 'CLAUDE_CODE_'];

/** The environment an agent's session runs with. */
export function agentEnv(name: string, extra: Record<string, string> = {}): Record<string, string> {
  const allowed = new Set([...BASE, ...cfg.agentEnv]);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && (allowed.has(k) || PREFIXES.some((p) => k.startsWith(p)))) env[k] = v;
  return { ...env, ...extra, FACTORY_AGENT: name };
}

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

/** The SDK hooks a read-only agent runs with: every Bash command is checked before it runs. */
export function readOnlyHooks(): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  return {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [
          (input) => {
            const raw = (input as { tool_input?: { command?: unknown } }).tool_input?.command;
            const command = typeof raw === 'string' ? raw : '';
            const reason = refuseBash(command);
            return Promise.resolve(
              reason
                ? {
                    hookSpecificOutput: {
                      hookEventName: 'PreToolUse' as const,
                      permissionDecision: 'deny' as const,
                      permissionDecisionReason: reason,
                    },
                  }
                : {},
            );
          },
        ],
      },
    ],
  };
}

const HOOKS = ['pre-commit', 'pre-push', 'pre-merge-commit', 'pre-rebase'];
/**
 * While a read-only agent runs, the worktree's push URL points nowhere, so even a push that skips the hooks
 * (`--no-verify`) fails. One agent works on a card at a time, so this never blocks the Builder; the next run of any
 * agent sets it again for itself, so a crash cannot leave it behind.
 */
export async function setPush(c: Card, allowed: boolean): Promise<void> {
  if (!fs.existsSync(c.worktree)) return;
  if (allowed)
    await sh('git', ['config', '--worktree', '--unset-all', 'remote.origin.pushurl'], c.worktree).catch(() => '');
  else
    await sh('git', ['config', '--worktree', 'remote.origin.pushurl', '/dev/null/the-agent-is-read-only'], c.worktree);
}

/** HEAD and the tracked files' state, to see whether a read-only agent changed the worktree. */
export const snapshotTree = async (c: Card) =>
  fs.existsSync(c.worktree)
    ? `${await sh('git', ['rev-parse', 'HEAD'], c.worktree)}\n${await sh('git', ['status', '--porcelain', '--untracked-files=no'], c.worktree)}`
    : '';
/** Puts the worktree back to `head`, undoing a read-only agent's commits and edits to tracked files. */
export const undoChanges = (c: Card, head: string) => sh('git', ['reset', '--hard', head], c.worktree);

/**
 * Puts the factory's hooks in front of the card's worktree (its own core.hooksPath, so the main checkout and other
 * worktrees keep theirs), chaining to the hooks the repo already used. Safe to run again.
 */
export async function guardWorktree(c: Card, readOnly: string[]): Promise<void> {
  if (!fs.existsSync(c.worktree)) return;
  const git = (...args: string[]) => sh('git', args, c.worktree);
  await git('config', 'extensions.worktreeConfig', 'true');
  const dir = path.join(DATA, 'hooks', String(c.number));
  // The repo's own hooks: its shared core.hooksPath (husky and the like), else the common .git/hooks.
  const shared = await git('config', '--local', '--get', 'core.hooksPath').catch(() => '');
  const common = path.resolve(c.worktree, await git('rev-parse', '--git-common-dir'));
  const original = shared ? path.resolve(c.worktree, shared) : path.join(common, 'hooks');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of HOOKS)
    fs.writeFileSync(path.join(dir, name), hookScript(name, readOnly, original), { mode: 0o755 });
  await git('config', '--worktree', 'core.hooksPath', dir);
}
