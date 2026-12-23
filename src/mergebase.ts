// Merging the base branch into a card's branch (ADR 0009): what git merges alone is merged, conflicts that a rule in
// factory.json `conflicts` settles are settled by it (src/conflicts.ts), and only a conflict no rule covers is left for
// the Builder. Used by Gate A before its checks and by Gate B when a handed-over PR conflicts.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, sh } from './config.js';
import { commandsFor, rulesOf, settle, type ConflictRule } from './conflicts.js';
import type { Card } from './types.js';

export type MergeResult =
  | { ok: true; merged: boolean; settled: { file: string; rule: ConflictRule }[] }
  | { ok: false; left: string[]; why?: string };

/** Whether origin/<base> has commits the worktree's HEAD lacks (fetched first). */
export async function behindBase(c: Card): Promise<boolean> {
  await sh('git', ['fetch', '-q', 'origin', cfg.base], c.worktree);
  return sh('git', ['merge-base', '--is-ancestor', `origin/${cfg.base}`, 'HEAD'], c.worktree).then(
    () => false,
    () => true,
  );
}

/** Merges origin/<base> into the card's branch and pushes it. Never leaves a merge half done. */
export async function mergeBase(c: Card, { push = true } = {}): Promise<MergeResult> {
  const git = (...a: string[]) => sh('git', a, c.worktree);
  try {
    if (!(await behindBase(c))) return { ok: true, merged: false, settled: [] };
  } catch (e) {
    return { ok: false, left: [], why: (e as Error).message };
  }
  let settled: { file: string; rule: ConflictRule }[] = [];
  try {
    await git('merge', '--no-edit', `origin/${cfg.base}`);
  } catch {
    const conflicted = (await git('diff', '--name-only', '--diff-filter=U').catch(() => ''))
      .split('\n')
      .filter(Boolean);
    const plan = settle(conflicted, rulesOf(cfg.conflicts));
    if (!conflicted.length || plan.left.length) {
      await git('merge', '--abort').catch(() => '');
      return { ok: false, left: plan.left };
    }
    try {
      for (const { file, rule } of plan.settled) await take(c, file, rule);
      for (const cmd of commandsFor(plan.settled)) await sh('sh', ['-c', cmd], c.worktree);
      await git('add', '--', ...plan.settled.map((s) => s.file).filter((f) => fs.existsSync(path.join(c.worktree, f))));
      await git('commit', '--no-edit', '--no-verify', '-q');
    } catch (e) {
      await git('merge', '--abort').catch(() => '');
      return { ok: false, left: plan.settled.map((s) => s.file), why: (e as Error).message };
    }
    settled = plan.settled;
  }
  if (push) await git('push', '-q', 'origin', `HEAD:refs/heads/${c.branch}`);
  return { ok: true, merged: true, settled };
}

/** One conflicted file settled by its rule. A side that deleted the file wins with that delete. */
async function take(c: Card, file: string, rule: ConflictRule) {
  const git = (...a: string[]) => sh('git', a, c.worktree);
  const stage = (n: 1 | 2 | 3) =>
    git('show', `:${String(n)}:${file}`).then(
      (s) => s,
      () => null,
    );
  // During `git merge origin/<base>` "ours" is the branch and "theirs" the base.
  if (rule.take === 'both') {
    const [base, ours, theirs] = await Promise.all([stage(1), stage(2), stage(3)]);
    if (ours != null && theirs != null) {
      const dir = fs.mkdtempSync(path.join(c.worktree, '.git-union-'));
      try {
        const f = (n: string, s: string) => (fs.writeFileSync(path.join(dir, n), `${s}\n`), path.join(dir, n));
        const o = f('ours', ours);
        await sh('git', ['merge-file', '--union', o, f('base', base ?? ''), f('theirs', theirs)]).catch(() => '');
        fs.copyFileSync(o, path.join(c.worktree, file));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
  }
  const side = rule.take === 'branch' ? '--ours' : '--theirs';
  await git('checkout', side, '--', file).catch(() => git('rm', '-q', '--', file));
}
