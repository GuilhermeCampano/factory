// A split the owner approved: one issue per slice, each a sub-issue of the story it came from, with its code and its
// `Depends on` line. The parent card is parked (stage `split`): the parent issue stays open as the slices' parent,
// labelled `factory:split`, and the slices reach the Inbox as cards of their own. Safe to repeat after a restart:
// each slice's issue number is saved as soon as it exists.
import { record } from './activity.js';
import { cfg, sh } from './config.js';
import { addSubIssue, commentOnce, epics, gh, issues, repo } from './github.js';
import { inMainCheckout } from './pipeline.js';
import { tick } from './loop.js';
import { needsFirst, sliceCodes, sliceIssue } from './slicing.js';
import { TYPE } from './rating.js';
import { save } from './state.js';
import { move } from './transitions.js';
import type { Card } from './types.js';

export const SPLIT_LABEL = 'factory:split';

/** The codes the slices of `c` get, given every code the repo's issues and epics use. */
export function codesFor(c: Card): string[] {
  const taken = [...issues.map((i) => i.code), ...epics.flatMap((e) => e.stories.map((x) => x.code))];
  return sliceCodes(c.code || '', taken, c.slices?.length ?? 0);
}

export async function splitCard(c: Card): Promise<void> {
  const slices = c.slices ?? [];
  const codes = (c.sliceCodes ??= codesFor(c));
  const made = (c.sliceIssues ??= []);
  const parent = issues.find((i) => i.number === c.number);
  const parentDeps = parent?.dependsOn ?? [];
  const type = parent?.labels.find((l) => TYPE.test(l));
  for (const [k, s] of slices.entries()) {
    if (made[k]) continue;
    const after = needsFirst(s, k).flatMap((j) => (made[j] ? [made[j]] : []));
    // A slice that needs no other slice first still needs what the whole story needed.
    const { title, body } = sliceIssue(s, codes[k] ?? '', c.number, after.length ? after : parentDeps);
    const url = await gh(
      'issue',
      'create',
      ...repo,
      '--title',
      title,
      '--body',
      body,
      // A slice is the same kind of work as the story it came from.
      ...(type ? ['--label', type] : []),
      ...(cfg.inboxLabel ? ['--label', cfg.inboxLabel] : []),
    );
    const n = Number(/(\d+)\s*$/.exec(url.trim())?.[1]);
    if (!n) throw new Error(`gh issue create gave no issue number: ${url}`);
    made[k] = n;
    save();
    await addSubIssue(c.number, n);
  }
  const list = made.map((n, k) => `- #${String(n)} ${codes[k] ? `${codes[k] ?? ''} ` : ''}${slices[k]?.title ?? ''}`);
  await commentOnce(
    c.number,
    'split',
    `Factory · split into ${String(made.length)} stories, as you approved:\n\n${list.join('\n')}\n\nThis issue stays open as their parent; the factory closes it once every slice is closed.`,
  );
  await gh('issue', 'edit', String(c.number), ...repo, '--add-label', SPLIT_LABEL).catch(() => '');
  await inMainCheckout(() => sh('git', ['worktree', 'remove', '--force', c.worktree]).catch(() => ''));
  move(c, 'split');
  c.doneAt = Date.now();
  save();
  void tick(); // read GitHub again now: the slices reach the Inbox without waiting for the next tick
  record('factory', `Split it into ${made.map((n) => `#${String(n)}`).join(', ')}; the card is parked.`, {
    card: c.number,
  });
}
