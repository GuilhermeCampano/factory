// The one place that says how a card may move between stages. Every stage change goes through move(),
// so a move that is not in TRANSITIONS throws instead of leaving a card somewhere the pipeline never planned.
// docs/pipeline.md holds the diagram generated from this table (npm run docs:pipeline; a test keeps it in step).
import type { Card, Stage } from './types.js';

export interface Transition {
  from: Stage;
  to: Stage;
  /** Why the card moves, shown on the diagram. */
  when: string;
}

export const TRANSITIONS: readonly Transition[] = [
  { from: 'plan', to: 'build', when: 'plan ready, or the owner approved it' },
  { from: 'build', to: 'review', when: 'built, PR open' },
  { from: 'review', to: 'verify', when: 'review clean' },
  { from: 'review', to: 'review', when: 'blockers fixed' },
  { from: 'verify', to: 'review', when: 'verify failed, fix pushed' },
  { from: 'verify', to: 'handoff', when: 'every case passed' },
  { from: 'handoff', to: 'merge', when: 'PR marked ready for the owner' },
  { from: 'merge', to: 'done', when: 'the owner merged the PR' },
  { from: 'plan', to: 'split', when: 'the owner approved a split: one issue per slice' },
  // The owner can merge the PR at any time; the card follows.
  { from: 'build', to: 'done', when: 'the owner merged the PR early' },
  { from: 'review', to: 'done', when: 'the owner merged the PR early' },
  { from: 'verify', to: 'done', when: 'the owner merged the PR early' },
  { from: 'handoff', to: 'done', when: 'the owner merged the PR early' },
];

export class IllegalTransition extends Error {
  constructor(n: number, from: Stage, to: Stage) {
    super(`card #${n} cannot move from ${from} to ${to}: not in the transition table (src/transitions.ts)`);
    this.name = 'IllegalTransition';
  }
}

export const allowed = (from: Stage, to: Stage) => TRANSITIONS.some((t) => t.from === from && t.to === to);

/** Move a card to another stage, or throw if the table has no such move. */
export function move(c: Card, to: Stage): void {
  if (!allowed(c.stage, to)) throw new IllegalTransition(c.number, c.stage, to);
  c.stage = to;
}

/** The table as a Mermaid state diagram, for docs/pipeline.md. Moves that share a target and a reason from several
 * stages (the owner merging early) are drawn once, from a box around those stages. */
export function mermaid(): string {
  const groups = new Map<string, Transition[]>();
  for (const t of TRANSITIONS) {
    const key = `${t.to}|${t.when}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const boxes = [...groups.values()].filter((g) => g.length > 1);
  const boxed = new Map<Stage, number>();
  boxes.forEach((g, i) =>
    g.forEach((t) => {
      if (boxed.has(t.from)) throw new Error(`${t.from} would be drawn in two boxes`);
      boxed.set(t.from, i);
    }),
  );
  const lines = ['stateDiagram-v2', '  [*] --> plan: issue taken'];
  boxes.forEach((g, i) => {
    lines.push(`  state "${g.map((t) => t.from).join(', ')}" as box${String(i)} {`);
    for (const t of TRANSITIONS)
      if (boxed.get(t.from) === i && boxed.get(t.to) === i) lines.push(`    ${t.from} --> ${t.to}: ${t.when}`);
    lines.push('  }');
  });
  for (const t of TRANSITIONS) {
    const inBox = boxed.get(t.from);
    if (inBox !== undefined && boxed.get(t.to) === inBox) continue;
    if ((groups.get(`${t.to}|${t.when}`)?.length ?? 0) > 1) continue;
    lines.push(`  ${t.from} --> ${t.to}: ${t.when}`);
  }
  boxes.forEach((g, i) => {
    const [t] = g;
    if (t) lines.push(`  box${String(i)} --> ${t.to}: ${t.when}`);
  });
  lines.push('  done --> [*]', '  split --> [*]');
  return lines.join('\n');
}
