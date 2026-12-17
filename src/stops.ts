// Stops: a question or approval that lands on the owner's desk, and the answer that releases it.
import type { Card, Question, Waiting } from './types.js';
import { commentOnce, label } from './github.js';
import { drive } from './pipeline.js';
import { emit, save } from './state.js';
import { move } from './transitions.js';
import { reloadBudgets } from './config.js';
import { record } from './activity.js';
import { splitCard } from './slices.js';
import { answerChange } from './change.js';
import { stopPush } from './notify.js';
import { push } from './push.js';
import { answerPrClosed } from './sync.js';

/** The command that resumes an epic's planning at the step a design question belongs to. */
export const resumeCommand = (e: { slug: string; step: string }) => `/factory:idea ${e.slug} --step ${e.step}`;

// ---------- stops: what lands on the owner's desk ----------
export async function stop(
  c: Card,
  title: string,
  questions: Question[] = [],
  kind: Waiting['kind'] = 'questions',
  extra: Pick<Waiting, 'epic'> = {},
) {
  // Its issue was closed while an agent was at work: nobody is asked anything about a closed issue (src/sync.ts).
  if (c.closedAt) return;
  // Agents sometimes letter their own options ("(a) …"); the board and the comment add the letters.
  questions = questions.map((q) => ({
    ...q,
    options: (q.options ?? []).map((o: string) => o.replace(/^\s*\(?[a-z]\)\s+/i, '')),
  }));
  const lines = questions.map(
    (q, i) =>
      `${i + 1}. ${q.type ? `[${q.type}] ` : ''}${q.text}\n${(q.options || []).map((o, j) => `   ${String.fromCharCode(97 + j)}) ${o}${j === q.recommended ? ' (recommended)' : ''}`).join('\n')}`,
  );
  const w: Waiting = { title, kind, from: c.lastAgent, questions, at: new Date().toISOString(), lines, ...extra };
  c.waiting = w;
  save();
  record(
    c.lastAgent ?? 'factory',
    kind === 'approve' ? 'Asked you to approve the plan.' : `Stopped and asked you: ${title}.`,
    { card: c.number, kind: 'stop' },
  );
  await postStop(c);
  void push(stopPush(c, w)); // the owner may have answered from the board while the comment was posting
  emit(c.number, { kind: 'stop', text: title });
}

/** Puts the stop on GitHub: its comment (once, keyed by when it stopped) and the label. Safe to repeat after a restart. */
export async function postStop(c: Card) {
  const w = c.waiting;
  if (!w) return;
  await commentOnce(
    c.number,
    `stop:${w.at}`,
    `Factory · needs you · ${w.title}\n\n${(w.lines ?? []).join('\n\n')}\n\n${
      w.epic
        ? `This goes back to the epic's planning: run \`${resumeCommand(w.epic)}\` in Claude Code. When that step is done it answers here and the card is planned again. Or answer here yourself.`
        : 'Reply on the board or in a comment, e.g. `1b 2a`, `all recommended` or `approve`.'
    }`,
  );
  await label(c.number, true);
}

export async function answerStop(c: Card, text: string, { post = true } = {}) {
  if (!c.waiting) return;
  if (post) await commentOnce(c.number, `answer:${c.waiting.at}`, text);
  await label(c.number, false);
  if (c.waiting.kind === 'budget') reloadBudgets();
  const approved = c.waiting.kind === 'approve' && /^\s*(1?a\b|approve)/i.test(text);
  // A change to the epic's plan: `a` (or "replan") plans the card again; anything else carries it on as it was.
  if (c.waiting.kind === 'change') {
    c.waiting = null;
    await answerChange(c, text);
    emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
    void drive(c.number);
    return;
  }
  // A PR closed without merging: `a` carries on (the owner reopened it), `b` plans again, `c` drops the story, `d`
  // says its work landed in another PR, so the card is done.
  if (c.waiting.kind === 'pr-closed') {
    const how = await answerPrClosed(c, text);
    if (how === 'resume' || how === 'replan') void drive(c.number);
    return;
  }
  // A split: `a` (or "approve", "split") makes the issues and parks the card; `b` (or "whole") plans it as one story.
  if (c.waiting.kind === 'split') {
    const split = /^\s*(1?a\b|approve|split)/i.test(text);
    const whole = /^\s*(1?b\b|whole|one story)/i.test(text);
    record(
      'you',
      split
        ? 'You approved the split.'
        : whole
          ? 'You asked for it as one story.'
          : `You answered: ${text.split('\n')[0] ?? ''}`,
      {
        card: c.number,
        kind: 'decision',
      },
    );
    c.waiting = null;
    if (split) {
      save();
      emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
      return splitCard(c).catch((e: unknown) => {
        c.error = `split: ${e instanceof Error ? e.message : String(e)}`;
        save();
      });
    }
    c.slices = undefined;
    c.answer = whole
      ? 'The owner wants this planned as one story, not split. Plan it whole: status `ready`, with a spec.'
      : text;
    save();
    emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
    void drive(c.number);
    return;
  }
  record(
    'you',
    approved
      ? 'You approved the plan.'
      : c.waiting.kind === 'budget'
        ? `You let it carry on past the budget stop: ${text}`
        : `You answered: ${text.split('\n')[0] ?? ''}`,
    { card: c.number, kind: 'decision' },
  );
  if (c.waiting.kind === 'approve' && /^\s*(1?a\b|approve)/i.test(text)) {
    c.approved = true;
    move(c, 'build');
  } else if (c.waiting.kind !== 'budget') c.answer = text; // a budget stop resumes the agent's own session
  c.waiting = null;
  save();
  emit(c.number, { kind: 'user', text: `Owner answered: ${text}` });
  void drive(c.number);
}
