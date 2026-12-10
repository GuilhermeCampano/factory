// Activity: one line per thing the crew or the owner did, in .factory/activity.jsonl, so it survives a restart.
// The board's Activity page reads it newest first, filtered by card, by who did it, or by kind.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.js';
import { writeAtomic } from './durable.js';
import type { AgentName } from './types.js';
import { broadcast } from './state.js';

/** Who did it: an agent, the owner, or the factory itself (Auto taking a card, a hand-off). */
export type Who = AgentName | 'you' | 'factory';
/** `decision`: the owner's (an answer, a merge, a setting). `error`: a card stopped on one. `deploy`: from the OPS epic on. */
export type Kind = 'work' | 'stop' | 'decision' | 'error' | 'deploy';
export interface Entry {
  at: number;
  who: Who;
  text: string;
  card: number | null;
  kind: Kind;
}
export const WHO: readonly Who[] = ['planner', 'builder', 'reviewer', 'verifier', 'you', 'factory'];
export const KINDS: readonly Kind[] = ['work', 'stop', 'decision', 'error', 'deploy'];

export const ACTIVITY = path.join(DATA, 'activity.jsonl');
/** Past this size the file keeps its newest KEEP lines, so it never grows without end. */
const MAX_BYTES = 2 << 20;
const KEEP = 5000;

/** Adds a line. Never throws: a full disk must not stop a card. */
export function record(
  who: Who,
  text: string,
  { card = null, kind = 'work' }: { card?: number | null; kind?: Kind } = {},
) {
  const e: Entry = { at: Date.now(), who, text: text.replace(/\s+/g, ' ').trim().slice(0, 300), card, kind };
  try {
    fs.appendFileSync(ACTIVITY, JSON.stringify(e) + '\n');
    if (fs.statSync(ACTIVITY).size > MAX_BYTES) writeAtomic(ACTIVITY, lines().slice(-KEEP).join('\n') + '\n');
  } catch (err) {
    console.error('activity:', err);
  }
  broadcast({ type: 'activity' });
  return e;
}

const lines = () =>
  fs.existsSync(ACTIVITY) ? fs.readFileSync(ACTIVITY, 'utf8').split('\n').filter(Boolean) : ([] as string[]);

export interface Filter {
  card?: number;
  who?: Who;
  /** `deploy` also matches anything the Deployer did. */
  kind?: Kind;
  limit?: number;
}
/** Newest first. A line that doesn't parse (a crash mid-write) is skipped, not fatal. */
export function readActivity({ card, who, kind, limit = 500 }: Filter = {}): Entry[] {
  const out: Entry[] = [];
  const all = lines();
  for (let i = all.length - 1; i >= 0 && out.length < limit; i--) {
    let e: Entry;
    try {
      e = JSON.parse(all[i] ?? '') as Entry;
    } catch {
      continue;
    }
    if (card !== undefined && e.card !== card) continue;
    if (who && e.who !== who) continue;
    if (kind && e.kind !== kind && !(kind === 'deploy' && (e.who as string) === 'deployer')) continue;
    out.push(e);
  }
  return out;
}
