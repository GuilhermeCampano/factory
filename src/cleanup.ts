// What a finished card leaves on the machine (#289): its worktree and its local branch once the card merged, was
// split or its issue was closed, and the Local CI run folders a crash or a reboot left under .factory/ci/. Nothing
// with uncommitted changes or unpushed commits is ever removed: such a worktree is kept, and the board says why.
// A removal that fails is said too, and tried again at the next read of GitHub.
import fs from 'node:fs';
import path from 'node:path';
import { record } from './activity.js';
import { DATA, cfg, sh } from './config.js';
import { straysOf } from './gate.js';
import { gh } from './github.js';
import { inMainCheckout } from './pipeline.js';
import { emit, save } from './state.js';
import { errText, type Card } from './types.js';

/** Why a card's leftovers may go: the card is finished in one of these ways. */
export type Finished = 'merged' | 'split' | 'closed';

const git = (cwd: string, ...args: string[]) => sh('git', args, cwd);

/**
 * What in a worktree would be lost if it were removed, in words, or '' when nothing would: files not committed
 * (the factory's own `.factory/` aside), or commits that are on no remote branch and not in the base branch.
 * A head equal to `merged` (the merged PR's head) is safe whatever the remote now holds.
 */
export async function unsaved(dir: string, base: string, merged = ''): Promise<string> {
  let porcelain: string, head: string;
  try {
    porcelain = await git(dir, 'status', '--porcelain', '--untracked-files=all');
    head = await git(dir, 'rev-parse', 'HEAD');
  } catch (e) {
    return `git can't read it (${errText(e).split('\n')[0] ?? ''})`;
  }
  const strays = straysOf(porcelain, ['.factory/']);
  if (strays.length)
    return `${String(strays.length)} uncommitted file${strays.length === 1 ? '' : 's'} (${strays.slice(0, 3).join(', ')}${strays.length > 3 ? ', …' : ''})`;
  if (merged && head === merged) return '';
  const ahead = await commitsOnlyHere(dir, 'HEAD', base).catch(() => -1);
  if (ahead < 0) return `git can't tell whether its commits are pushed (no origin/${base})`;
  return ahead ? `${String(ahead)} commit${ahead === 1 ? '' : 's'} not pushed` : '';
}

/** How many commits of `ref` are on no remote branch and not in `origin/<base>`. */
async function commitsOnlyHere(cwd: string, ref: string, base: string): Promise<number> {
  const out = await git(cwd, 'rev-list', '--count', ref, '--not', `refs/remotes/origin/${base}`, '--remotes=origin');
  return Number(out) || 0;
}

/**
 * Whether the local branch may be deleted: its head is the merged PR's head, or it holds no commit beyond the base.
 * A closed card's pushed branch is kept, so reopening its issue carries on from it.
 */
async function branchGoes(branch: string, base: string, merged: string): Promise<'gone' | 'delete' | 'keep'> {
  const sha = await sh('git', ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]).catch(() => '');
  if (!sha) return 'gone';
  if (merged && sha === merged) return 'delete';
  const beyond = await sh('git', [
    'rev-list',
    '--count',
    `refs/heads/${branch}`,
    '--not',
    `refs/remotes/origin/${base}`,
  ]);
  return Number(beyond) ? 'keep' : 'delete';
}

/**
 * Removes a worktree the factory made, trying a second way when `git worktree remove` fails (a folder git no longer
 * knows, a lock): the folder is deleted and git's record of it pruned. Throws only when the folder is still there.
 */
export async function removeWorktree(dir: string): Promise<void> {
  let first = '';
  await sh('git', ['worktree', 'remove', '--force', '--force', dir]).catch((e: unknown) => {
    first = errText(e);
  });
  if (first || fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  await sh('git', ['worktree', 'prune']).catch(() => '');
  if (fs.existsSync(dir)) throw new Error(first || `${dir} is still there`);
}

/** The merged PR's head, read once from GitHub for a card merged before the factory kept it. */
async function mergedHead(c: Card): Promise<string> {
  if (c.mergedHead || !c.pr) return c.mergedHead ?? '';
  const sha = await gh('api', `repos/${cfg.repo}/pulls/${String(c.pr)}`, '--jq', '.head.sha').catch(() => '');
  if (sha) c.mergedHead = sha.trim();
  return c.mergedHead ?? '';
}

/** A line on the Activity log, said once while it stays the same. */
function tell(c: Card, note: string, kind: 'work' | 'error') {
  if (c.leftovers?.note === note) return;
  c.leftovers = { note };
  record('factory', note, { card: c.number, kind });
}

/**
 * Removes a finished card's worktree and local branch when nothing would be lost; otherwise keeps them and says why.
 * Safe to call again: a card whose leftovers are gone is skipped, and one that was kept or failed is looked at again.
 */
export async function tidy(c: Card, why: Finished): Promise<void> {
  if (c.leftovers?.cleared) return;
  await inMainCheckout(async () => {
    const merged = why === 'merged' ? await mergedHead(c) : '';
    if (c.worktree && fs.existsSync(c.worktree)) {
      const lost = await unsaved(c.worktree, cfg.base, merged);
      if (lost) {
        tell(c, `Kept its worktree ${c.worktree}: ${lost}. Commit and push it, or remove it by hand.`, 'error');
        return;
      }
      try {
        await removeWorktree(c.worktree);
      } catch (e) {
        tell(
          c,
          `Couldn't remove its worktree ${c.worktree}: ${errText(e)}. It is tried again at the next read.`,
          'error',
        );
        return;
      }
    } else await sh('git', ['worktree', 'prune']).catch(() => '');
    let branch = '';
    try {
      const goes = await branchGoes(c.branch, cfg.base, merged);
      if (goes === 'delete') await sh('git', ['branch', '-D', c.branch]);
      if (goes !== 'gone') branch = goes === 'delete' ? ` and branch ${c.branch}` : '';
      if (goes === 'keep' && why !== 'closed')
        emit(c.number, {
          kind: 'progress',
          text: `kept branch ${c.branch}: it has commits that are not in ${cfg.base}`,
        });
    } catch (e) {
      tell(c, `Couldn't delete branch ${c.branch}: ${errText(e)}. It is tried again at the next read.`, 'error');
      return;
    }
    c.leftovers = { cleared: true };
    // On the card's own log: the Activity log is for what the crew and the owner did, and what needs the owner.
    emit(c.number, { kind: 'progress', text: `removed its worktree${branch} (${why})` });
  });
  save();
}

/** How a card finished, if it did: merged (Done), split, or its issue closed while in flight. */
export function finishedAs(c: Card): Finished | null {
  if (c.stage === 'done') return 'merged';
  if (c.stage === 'split') return 'split';
  return c.closedAt ? 'closed' : null;
}

/** Tidies every finished card still holding a worktree or a branch; `busy` cards (an agent still running) wait. */
export async function tidyAll(cards: Card[], busy: (n: number) => boolean): Promise<void> {
  for (const c of cards) {
    const why = finishedAs(c);
    if (!why || c.leftovers?.cleared || busy(c.number) || c.running) continue;
    await tidy(c, why).catch((e: unknown) => {
      console.error(`tidy #${String(c.number)}:`, errText(e));
    });
  }
}

/**
 * At start, before any Local CI run: removes the run folders under .factory/ci/ that a crash or a reboot left. They
 * are detached checkouts of pushed PR heads, so nothing in them is lost.
 */
export async function clearCiLeftovers(root = path.join(DATA, 'ci')): Promise<string[]> {
  if (!fs.existsSync(root)) return [];
  const gone: string[] = [];
  for (const name of fs.readdirSync(root)) {
    const dir = path.join(root, name);
    try {
      await inMainCheckout(() => removeWorktree(dir));
      gone.push(name);
    } catch (e) {
      record('factory', `Couldn't remove the Local CI folder ${dir}: ${errText(e)}.`, { kind: 'error' });
    }
  }
  if (gone.length)
    record('factory', `Removed ${String(gone.length)} Local CI folder${gone.length === 1 ? '' : 's'} left by a stop.`);
  return gone;
}
