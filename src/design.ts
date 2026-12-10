// Back to planning: a Planner question that the epic's UX or architecture should have settled (`type: design`) is
// not the card's to answer. The card stops off the line (a `design` stop), the question goes to the epic, on its
// page and as a comment on the epic issue, with the `/factory:idea <slug> --step <step>` command that settles it.
// That step answers the card's issue when it is done, and the card is planned again.
import { commentOnce, epics } from './github.js';
import { resumeCommand, stop } from './stops.js';
import type { Card, Question } from './types.js';

/** The epic a story belongs to, and its slug (from the `docs/epics/<slug>.md` path in its body). */
export function epicOf(n: number) {
  const e = epics.find((d) => d.stories.some((x) => x.number === n));
  const slug = e?.body.match(/docs\/(?:epics|ideas)\/([\w.-]+)\.md/)?.[1] ?? '';
  return e && slug ? { number: e.number, title: e.title, slug } : null;
}

/** Stops `c` on its design questions, sent back to its epic's planning. False when the card has no epic to go to. */
export async function backToPlanning(c: Card, questions: Question[]): Promise<boolean> {
  const design = questions.filter((q) => q.type === 'design');
  const epic = epicOf(c.number);
  if (!design.length || !epic) return false;
  const step =
    design.find((q) => q.step === 'architecture') && !design.some((q) => q.step === 'ux') ? 'architecture' : 'ux';
  const ref = { number: epic.number, slug: epic.slug, step };
  await stop(c, `back to planning: ${step === 'ux' ? 'UX' : 'architecture'}`, questions, 'design', { epic: ref });
  await commentOnce(
    epic.number,
    `design:${String(c.number)}:${c.waiting?.at ?? ''}`,
    `Factory · design question from #${String(c.number)} ${c.title}\n\n${(c.waiting?.lines ?? []).join('\n\n')}\n\n` +
      `The Planner stopped: the epic's ${step === 'ux' ? 'UX' : 'architecture'} does not settle this. Run \`${resumeCommand(ref)}\`; when the step is done it answers #${String(c.number)} and the card is planned again.`,
  );
  return true;
}
