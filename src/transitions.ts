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
  // Gate A (src/gate.ts, ADR 0009), when factory.json has `gate`: the factory runs the checks itself before Review.
  { from: 'build', to: 'gate', when: 'built, PR open: Gate A runs the checks' },
  { from: 'gate', to: 'review', when: 'Gate A passed' },
  { from: 'gate', to: 'gate', when: 'Gate A failed: the failing lines went to the Builder, fix pushed' },
  { from: 'review', to: 'gate', when: 'blockers fixed: Gate A again' },
  { from: 'verify', to: 'gate', when: 'verify failed, fix pushed: Gate A again' },
  { from: 'handoff', to: 'gate', when: 'a fix the owner asked for, pushed: Gate A again' },
  { from: 'review', to: 'verify', when: 'review clean' },
  { from: 'review', to: 'review', when: 'blockers fixed' },
  { from: 'verify', to: 'review', when: 'verify failed, fix pushed' },
  { from: 'verify', to: 'handoff', when: 'every case passed' },
  // A change only to `lanes` paths (src/lanes.ts): docs skip Review and Verify, tests and CI skip Verify.
  { from: 'review', to: 'handoff', when: 'a lane skips Verify: docs only, or reviewed tests and CI only' },
  { from: 'handoff', to: 'merge', when: 'PR marked ready for the owner' },
  { from: 'handoff', to: 'review', when: '`factory validate` failed on the branch: fix pushed' },
  { from: 'merge', to: 'done', when: 'the owner merged the PR' },
  { from: 'plan', to: 'split', when: 'the owner approved a split: one issue per slice' },
  // The owner can merge the PR at any time; the card follows.
  { from: 'build', to: 'done', when: 'the owner merged the PR early' },
  { from: 'gate', to: 'done', when: 'the owner merged the PR early' },
  { from: 'review', to: 'done', when: 'the owner merged the PR early' },
  { from: 'verify', to: 'done', when: 'the owner merged the PR early' },
  { from: 'handoff', to: 'done', when: 'the owner merged the PR early' },
  // A handed-over PR fails a required check or conflicts with the base (src/cifix.ts): a fix round, then review again.
  { from: 'merge', to: 'review', when: 'CI failed or the base conflicts: fix pushed' },
  // The owner asked for the proof again (a new provider, a changed evidence rule): the Verifier runs on the same PR.
  { from: 'merge', to: 'verify', when: 'the owner asked to verify again' },
  // The epic's plan changed mid-flight (src/change.ts): the owner asked for the card to be planned again.
  { from: 'build', to: 'plan', when: 'the plan changed, or the Builder sent the spec back' },
  { from: 'gate', to: 'plan', when: 'the plan changed: plan it again' },
  { from: 'review', to: 'plan', when: 'the plan changed: plan it again' },
  { from: 'verify', to: 'plan', when: 'the plan changed: plan it again' },
  { from: 'handoff', to: 'plan', when: 'the plan changed: plan it again' },
  { from: 'merge', to: 'plan', when: 'the plan changed: plan it again' },
  // A feature's journey card (src/journey.ts) starts in `journey` once every story is merged, and never builds.
  { from: 'journey', to: 'done', when: 'the journey passed, or you settled each failing case' },
  { from: 'done', to: 'journey', when: 'every fix card from the journey merged: run it again' },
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
  // Moves that share a target and a reason from several stages are drawn once, from a box around those stages. Two
  // such groups over the same stages share a box; a group that overlaps a box only in part is drawn arrow by arrow.
  const boxes: Stage[][] = [];
  const boxOf = new Map<string, number>();
  for (const [key, g] of groups) {
    if (g.length < 2) continue;
    const froms = g.map((t) => t.from);
    const same = boxes.findIndex((b) => b.length === froms.length && b.every((x) => froms.includes(x)));
    if (same >= 0) boxOf.set(key, same);
    else if (!froms.some((x) => boxes.some((b) => b.includes(x)))) boxOf.set(key, boxes.push(froms) - 1);
  }
  const boxed = new Map<Stage, number>();
  boxes.forEach((b, i) => b.forEach((x) => boxed.set(x, i)));
  const lines = ['stateDiagram-v2', '  [*] --> plan: issue taken', "  [*] --> journey: a feature's last story merged"];
  boxes.forEach((b, i) => {
    lines.push(`  state "${b.join(', ')}" as box${String(i)} {`);
    for (const t of TRANSITIONS)
      if (boxed.get(t.from) === i && boxed.get(t.to) === i) lines.push(`    ${t.from} --> ${t.to}: ${t.when}`);
    lines.push('  }');
  });
  for (const t of TRANSITIONS) {
    const inBox = boxed.get(t.from);
    if (inBox !== undefined && boxed.get(t.to) === inBox) continue;
    if (boxOf.has(`${t.to}|${t.when}`)) continue;
    lines.push(`  ${t.from} --> ${t.to}: ${t.when}`);
  }
  for (const [key, i] of boxOf) {
    const [to, when] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
    lines.push(`  box${String(i)} --> ${to}: ${when}`);
  }
  lines.push('  done --> [*]', '  split --> [*]');
  return lines.join('\n');
}
