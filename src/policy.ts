// The stop policy: which Planner questions stop a card for the owner. On a low-impact card, questions that are all
// ambiguities, each with a recommended option, are decided by that option; a contradiction, risk, scope or design
// question (or any question without a recommendation) stops the card whatever its impact. Pure.
import type { Question } from './types.js';

/** The decisions taken, one line each, or null when the questions must stop the card. */
export function decidable(impact: string | undefined, questions: Question[]): string[] | null {
  if (impact !== 'low' || !questions.length) return null;
  const ok = questions.every(
    (q) =>
      q.type === 'ambiguity' &&
      (q.options?.length ?? 0) > 0 &&
      q.recommended !== undefined &&
      q.recommended >= 0 &&
      q.recommended < (q.options?.length ?? 0),
  );
  if (!ok) return null;
  return questions.map(
    (q, i) =>
      `${String(i + 1)}. ${q.text}\n   → ${String.fromCharCode(97 + (q.recommended ?? 0))}) ${q.options?.[q.recommended ?? 0] ?? ''}`,
  );
}
