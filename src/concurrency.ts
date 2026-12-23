// How much runs at once: how many cards may be in flight, and how many cards each agent works on together.
// Pure: the loop and the crew ask it, and the tests import it without a repo.
import type { AgentName, Stage } from './types.js';

/**
 * The stages a card is in flight in: taken from the Inbox and not yet merged or split. A card waiting for you counts; a
 * card whose issue was closed outside it (`closedAt`, src/sync.ts) does not: no agent will work on it again.
 */
export const IN_FLIGHT: readonly Stage[] = ['plan', 'build', 'gate', 'review', 'verify', 'handoff', 'merge'];
/** How many cards an agent works on at once when factory.json's `crew` doesn't say. */
export const DEFAULT_LIMIT = 1;
/** The most cards one agent may work on together: each runs in its own worktree, but they share the machine and the budget. */
export const MAX_LIMIT = 4;

type Slotted = { stage: Stage; closedAt?: number | null };
export const inFlight = (cards: Slotted[]) => cards.filter((c) => IN_FLIGHT.includes(c.stage) && !c.closedAt).length;
/** Whether Auto may take one more card from the Inbox. `max` null: no cap. */
export const roomForCard = (cards: Slotted[], max: number | null) => max == null || inFlight(cards) < max;
export const limitOf = (name: AgentName, crew?: Partial<Record<AgentName, { limit?: number }>>) =>
  crew?.[name]?.limit ?? DEFAULT_LIMIT;
/** Whether an agent working on `working` cards can take one more. */
export const agentFree = (working: number, limit: number) => working < limit;
/** The line the board shows while Auto waits for a slot, or null while it can take a card. */
export function waitLine(cards: Slotted[], max: number | null): string | null {
  if (roomForCard(cards, max)) return null;
  const n = inFlight(cards);
  return `Auto is paused: ${String(n)} ${n === 1 ? 'card' : 'cards'} in flight, limit ${String(max)}.`;
}
