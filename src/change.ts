// Correct course: the owner changed the plan of an epic in flight (`factory idea <slug> --change "<what>"`). The change
// step edits the docs and the stories not built yet itself; a story whose card is in flight gets a `Spec changed:` line
// in its issue and the `factory:change` label, and its card stops here, naming the change, instead of carrying on
// against the old spec. The owner answers: plan it again against the new docs (the card goes back to Plan, then
// rebuilds its branch and PR), or carry on as it is.
import { record } from './activity.js';
import { CHANGE_LABEL, gh, repo } from './github.js';
import { stop } from './stops.js';
import { live, save } from './state.js';
import { move } from './transitions.js';
import type { Card, Item } from './types.js';

/** Stages a change can stop: the card holds work that is not merged yet. */
const IN_FLIGHT = new Set(['plan', 'build', 'gate', 'review', 'verify', 'handoff', 'merge']);

/** The change that should stop `c` now: its issue names one the card has not stopped for yet. */
export function pendingChange(c: Card, issue: Item | undefined): string | null {
  const text = issue?.specChanged;
  if (!text || !IN_FLIGHT.has(c.stage) || c.waiting?.kind === 'change') return null;
  return c.changeSeen === text ? null : text;
}

/** Stops `c` on the change: the agent at work is told to stop first, and the stop names the change. */
export async function changeStop(c: Card, text: string) {
  c.changeSeen = text;
  const run = live.get(c.number);
  if (run) {
    run.keep = false;
    run.input.end();
    await run.q?.interrupt().catch(() => {});
  }
  await stop(
    c,
    `the plan changed: ${text}`,
    [
      {
        type: 'scope',
        text: `The epic's plan changed while this card was in ${c.stage}: ${text}\n\nIts spec, branch and PR follow the old plan. If the change came with a docs PR, merge it first, then answer.`,
        options: ['plan it again against the new docs, then rebuild the branch', 'carry on as it is'],
        recommended: 0,
      },
    ],
    'change',
  );
}

/** The owner's answer to a change stop. `a` (or "replan") sends the card back to Plan; anything else carries it on. */
export async function answerChange(c: Card, text: string) {
  const change = c.changeSeen ?? '';
  await gh('issue', 'edit', String(c.number), ...repo, '--remove-label', CHANGE_LABEL).catch(() => '');
  const again = /^\s*(1?a\b|replan|plan (it )?again)/i.test(text);
  record('you', again ? 'You asked for it to be planned again.' : 'You let it carry on as it is.', {
    card: c.number,
    kind: 'decision',
  });
  if (!again) return;
  if (c.stage !== 'plan') move(c, 'plan');
  c.approved = false;
  c.rebuild = !!c.pr;
  c.answer =
    `The epic's plan changed: ${change}. Merge the base branch into your branch first, read the epic's docs again, ` +
    `and update your spec to match.${text.trim() && !/^\s*1?a\s*$/i.test(text) ? `\n\nThe owner added: ${text}` : ''}`;
  save();
}
