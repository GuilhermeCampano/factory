// Keeps GitHub in step with what happened outside the factory: a pull request closed without merging stops its card.
import { record } from './activity.js';
import { commentOnce, gh, label, repo } from './github.js';
import { stop } from './stops.js';
import { emit, live, save } from './state.js';
import { move } from './transitions.js';
import { errText, type Card, type Epic, type Feature } from './types.js';
import type { GhPr } from './snapshot.js';

/** The options of the stop a closed pull request makes, in the order the owner answers them. */
export const PR_CLOSED_OPTIONS = [
  'I reopened it: carry on where the card was',
  'Plan it again: the Builder opens a new PR on the same branch',
  'Drop it: the factory closes the issue as not planned',
  'It landed in another PR: the card is done',
];

/** A card's PR was closed without merging: the card stops for the owner, once per close. */
export async function prClosed(c: Card, pr: GhPr): Promise<boolean> {
  if (pr.state !== 'CLOSED' || c.waiting || c.stage === 'done' || c.stage === 'split') return false;
  record('factory', `PR #${String(c.pr)} was closed without merging.`, { card: c.number, kind: 'error' });
  await stop(
    c,
    `PR #${String(c.pr)} was closed without merging`,
    [
      {
        text: `PR #${String(c.pr)} was closed without being merged, so the card can't go on as it is.`,
        options: PR_CLOSED_OPTIONS,
        recommended: 0,
      },
    ],
    'pr-closed',
  );
  return true;
}

/** The owner's answer to a closed-PR stop: carry on, plan again, or drop the story. */
export async function answerPrClosed(c: Card, text: string): Promise<'resume' | 'replan' | 'drop' | 'done'> {
  const pick = /^\s*1?([abcd])\b/i.exec(text)?.[1]?.toLowerCase();
  const replan = pick === 'b' || /^\s*(replan|plan)/i.test(text);
  const drop = pick === 'c' || /^\s*drop/i.test(text);
  const landed = pick === 'd' || /^\s*(done|landed|superseded)\b/i.test(text);
  c.waiting = null;
  // Its work merged through another PR (two stories landed together): nothing is left to build, and the issue is
  // the owner's to close as completed, so the factory leaves it alone.
  if (landed) {
    c.paused = false;
    move(c, 'done');
    record('you', `PR #${String(c.pr)} was closed: its work landed in another PR, so the card is done.`, {
      card: c.number,
      kind: 'decision',
    });
    save();
    emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
    return 'done';
  }
  if (drop) {
    await gh(
      'issue',
      'close',
      String(c.number),
      ...repo,
      '--reason',
      'not planned',
      '--comment',
      `Factory · dropped\n\nPR #${String(c.pr)} was closed without merging, and you chose to drop the story.`,
    );
    c.paused = true;
    record('you', 'You dropped it after its PR was closed.', { card: c.number, kind: 'decision' });
    save();
    return 'drop';
  }
  if (replan) {
    const was = c.pr;
    c.pr = undefined;
    c.ci = undefined;
    c.conflicting = undefined;
    c.checks = [];
    c.answer = `PR #${String(was)} was closed without merging. The owner asked to plan the story again: check the spec still holds, and update it where it does not.`;
    move(c, 'plan');
    record('you', `You asked to plan it again after PR #${String(was)} was closed.`, {
      card: c.number,
      kind: 'decision',
    });
    save();
    emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
    return 'replan';
  }
  record('you', 'You reopened the PR: the card carries on.', { card: c.number, kind: 'decision' });
  save();
  emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
  return 'resume';
}

/**
 * A story split into slices stays open as their parent while they are built. Once every slice is closed, the factory
 * closes it too, so its epic, its feature's journey and the Project see it finished.
 */
export async function closeSplitParents(cards: Card[], open: Set<number>): Promise<void> {
  for (const c of cards) {
    const slices = c.sliceIssues ?? [];
    if (c.stage !== 'split' || !open.has(c.number) || !slices.length || slices.some((n) => open.has(n))) continue;
    try {
      await gh(
        'issue',
        'close',
        String(c.number),
        ...repo,
        '--reason',
        'completed',
        '--comment',
        `Factory · every slice is closed\n\n${slices.map((n) => `- #${String(n)}`).join('\n')}\n\nThis story stood for them, so it closes too.`,
      );
      record('factory', `Closed it: every slice is closed (${slices.map((n) => `#${String(n)}`).join(', ')}).`, {
        card: c.number,
      });
    } catch (e) {
      record('factory', `Couldn't close it once its slices closed: ${errText(e)}`, { card: c.number, kind: 'error' });
    }
  }
}

/** The epic's slug, from the link to its file the hand-off writes in the epic issue's body. */
export const epicSlug = (body: string) => /docs\/(?:epics|ideas)\/([\w.-]+)\.md/.exec(body)?.[1] ?? '';

/**
 * An epic whose stories are all closed, and whose features have all proved their journey (their issues closed), is
 * finished: the factory comments the list and closes the epic issue, pointing at the retro.
 */
export async function closeDoneEpics(epicList: Epic[], featureList: Feature[]): Promise<void> {
  for (const e of epicList) {
    if (!e.stories.length || e.stories.some((s) => !s.closed)) continue;
    const mine = new Set(e.stories.map((s) => s.number));
    const waiting = featureList.filter((f) => f.stories.some((n) => mine.has(n)));
    if (waiting.length) continue; // a feature still open: its journey has not passed yet
    const slug = epicSlug(e.body);
    const list = e.stories.map((s) => `- #${String(s.number)}${s.code ? ` ${s.code}` : ''} ${s.title}`).join('\n');
    try {
      await gh(
        'issue',
        'close',
        String(e.number),
        ...repo,
        '--reason',
        'completed',
        '--comment',
        `Factory · every story is merged\n\n${list}\n\n${
          slug
            ? `Run the retro next: \`/factory:idea ${slug} --step retro\` in Claude Code. It writes \`docs/epics/${slug}/retro.md\` and sets the epic's status to done.`
            : 'Run the retro next with `/factory:idea <slug> --step retro`.'
        }`,
      );
      record('factory', `Closed the epic ${e.code ? `${e.code} ` : ''}${e.title}: every story is merged.`, {
        card: e.number,
      });
    } catch (err) {
      record('factory', `Couldn't close the epic #${String(e.number)}: ${errText(err)}`, {
        card: e.number,
        kind: 'error',
      });
    }
  }
}

/** A feature's journey passed, or the owner settled it with no fix card left to merge: its issue closes. */
export async function closeFeature(c: Card): Promise<void> {
  try {
    await gh('issue', 'close', String(c.number), ...repo, '--reason', 'completed');
    record('factory', 'Closed the feature: its journey is settled.', { card: c.number });
  } catch (e) {
    record('factory', `Couldn't close the feature: ${errText(e)}`, { card: c.number, kind: 'error' });
  }
}

/**
 * A card's issue was closed on GitHub while the card was in flight, without its PR merging: the card pauses (no agent
 * runs for a closed issue: one at work is stopped, and a stop it was about to make is not made) and says so on the
 * issue, once. The board leaves it out unless its PR is still open. Reopening the issue brings it back, paused for the
 * owner to Run.
 */
export async function issueClosed(c: Card, open: Set<number>, merged: boolean): Promise<void> {
  // A journey run again after its fix cards merged runs on the feature the factory closed itself (closeFeature).
  const rerun = c.stage === 'journey' && !!c.journey?.reranFor?.length;
  const inFlight = c.stage !== 'done' && c.stage !== 'split' && !rerun;
  if (open.has(c.number)) {
    if (c.closedAt) {
      c.closedAt = undefined;
      c.leftovers = undefined; // its worktree is made again when it runs (ensureWorktree)
      record('factory', 'Its issue was reopened. The card stays paused: press Run to carry on.', { card: c.number });
      save();
    }
    return;
  }
  if (!inFlight || merged || c.closedAt) return;
  c.closedAt = Date.now();
  c.paused = true;
  const wasWaiting = !!c.waiting;
  c.waiting = null;
  const run = live.get(c.number);
  if (run) {
    run.keep = false;
    run.input.end();
    await run.q?.interrupt().catch(() => {});
  }
  save();
  record('factory', 'Its issue was closed on GitHub, so the card is paused.', { card: c.number, kind: 'error' });
  try {
    await commentOnce(
      c.number,
      `closed:${String(c.closedAt)}`,
      `Factory · paused: the issue was closed\n\nThe card was in ${c.stage}${c.pr ? ` with PR #${String(c.pr)} open` : ''}. No agent runs for it now. Reopen the issue and press Run on the board to carry on.`,
    );
    if (wasWaiting) await label(c.number, false);
  } catch (e) {
    record('factory', `Couldn't comment on the closed issue: ${errText(e)}`, { card: c.number, kind: 'error' });
  }
}

/** A card stopped on an error: the issue gets a comment, once per error, and the needs-you label. */
export async function reportError(c: Card): Promise<void> {
  if (!c.error) return;
  c.errorAt ??= Date.now();
  save();
  try {
    await commentOnce(
      c.number,
      `error:${String(c.errorAt)}`,
      `Factory · stopped on an error\n\n${(c.error.split('\n')[0] ?? '').slice(0, 300)}\n\nThe card is paused in ${c.stage}. The board has the whole error; press Run there to try again.`,
    );
    await label(c.number, true);
  } catch {
    // GitHub unreachable: the board still shows the error.
  }
}

/** A card the owner runs again after an error: the label comes off, unless a stop still holds it. */
export function clearError(c: Card): void {
  if (!c.errorAt) return;
  c.errorAt = undefined;
  if (!c.waiting) void label(c.number, false);
}
