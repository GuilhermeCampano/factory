// A card's branch name from the `branch` template in factory.json (default `feature/{change}`). Saolora's is
// `{type}/{code}-{slug}`: `feature/pay-01-payout-list`, `bugfix/issue-12-login-loop`, `task/issue-9-ci-cache`.
// Pure, so the tests and the settings check share it.
import { triageOf } from './rating.js';

export const DEFAULT_BRANCH = 'feature/{change}';
/** Placeholders a template may use; it needs one that is unique per card ({n}, {code} or {change}). */
export const PLACEHOLDERS = ['type', 'code', 'slug', 'n', 'change'] as const;
const UNIQUE = /\{(n|code|change)\}/;

/** The issue's type label as a branch prefix: a bug is `bugfix`, chores and docs are `task`, the rest `feature`. */
export function branchType(labels: string[]): string {
  const t = triageOf(labels).type;
  return t === 'bug' ? 'bugfix' : t === 'chore' || t === 'docs' ? 'task' : 'feature';
}

export const slugOf = (title: string, max = 40) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');

/**
 * A card's change name: its spec is `docs/specs/<change>.md` and its worktree `.factory/worktrees/<change>`. The story
 * code leads when the issue has one (`ais-01-sentence-in-lookup`), so a spec reads as the story it is; an issue with no
 * code keeps `issue-<n>-<slug>`.
 */
export function changeName(n: number, title: string, code = ''): string {
  const slug = slugOf(title);
  const head = slugOf(code) || `issue-${String(n)}`;
  return `${head}${slug ? `-${slug}` : ''}`;
}

/** Why a template can't name branches, or '' when it can. */
export function templateProblem(template: string): string {
  const unknown = [...template.matchAll(/\{([^}]*)\}/g)]
    .map((m) => m[1] ?? '')
    .filter((p) => !(PLACEHOLDERS as readonly string[]).includes(p));
  if (unknown.length)
    return `Unknown placeholder {${unknown[0] ?? ''}}: use ${PLACEHOLDERS.map((p) => `{${p}}`).join(', ')}.`;
  if (!UNIQUE.test(template)) return 'Name each card apart: use {n}, {code} or {change}.';
  return '';
}

export interface BranchInput {
  n: number;
  title: string;
  code: string;
  labels: string[];
}

/**
 * The branch for a card. `{code}` is the story code in lower case (`pay-01`), or `issue-<n>` when the issue has none,
 * so a name is never left without its unique part. The result is a name git accepts.
 */
export function branchName(template: string, i: BranchInput): string {
  const t = templateProblem(template) ? DEFAULT_BRANCH : template;
  const slug = slugOf(i.title);
  const change = changeName(i.n, i.title, i.code);
  const values: Record<string, string> = {
    type: branchType(i.labels),
    code: i.code ? i.code.toLowerCase() : `issue-${String(i.n)}`,
    slug,
    n: String(i.n),
    change,
  };
  return t
    .replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9/._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/\/{2,}/g, '/')
    .replace(/-{2,}/g, '-')
    .replace(/(^|\/)[-.]+/g, '$1')
    .replace(/[-./]+(\/|$)/g, '$1')
    .replace(/\.lock(\/|$)/g, '-lock$1');
}
