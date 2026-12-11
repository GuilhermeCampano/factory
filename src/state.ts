// What the factory remembers (.factory/state.json), the cards' logs and the live updates sent to the page.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { errText, type Card, type Item, type LogEvent, type Run, type State } from './types.js';
import { DATA, ROOT, cfg } from './config.js';
import { lock, readVersioned, writeAtomic, type Migration } from './durable.js';
import { issues } from './github.js';
import { DEFAULT_BRANCH, branchName, changeName } from './naming.js';

// ---------- state: one record per card the factory took, the Inbox order, spend per day ----------
export const STATE = path.join(DATA, 'state.json');
// One factory per repo: a second one would overwrite the first one's state and race it for the same cards.
// A state file it cannot read stops it too, rather than starting empty and overwriting it.
const orExit = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    console.error(errText(e));
    process.exit(1);
  }
};
orExit(() => {
  lock(path.join(DATA, 'lock'), `A factory for ${ROOT}`);
});
/** Version n of state.json needs MIGRATIONS[n] to become n + 1. Add one here whenever State changes shape. */
const MIGRATIONS: Migration[] = [
  (v0) => v0, // 0 → 1: the first versioned file; the fields are unchanged
];
export const state: State = orExit(() => readVersioned<State>(STATE, MIGRATIONS, { cards: {}, order: [], spend: {} }));
export const save = () => writeAtomic(STATE, JSON.stringify(state, null, 2));
export const today = () => new Date().toISOString().slice(0, 10);
/**
 * The least a session needs to be worth starting under a cap: a tenth of the cap, at most $0.50. One model call can
 * cost more than a few cents, so a session started with $0.01 left is cut off at once and ends its card on an error.
 */
export const sessionFloor = (cap: number) => Math.min(0.5, cap * 0.1);
/** Today's cap is spent, or too little is left to start a session: Auto takes nothing more today. */
export const overBudget = () =>
  cfg.dailyBudgetUsd != null &&
  (state.spend[today()] || 0) > cfg.dailyBudgetUsd - sessionFloor(cfg.dailyBudgetUsd) - 1e-9;
/**
 * What a new session on `c` may still spend: the smaller of the card's and the day's room, and the least worth starting
 * a session with under that cap (`floor`). Undefined: no cap.
 */
export function room(c: { cost: number }): { usd: number; cap: 'card' | 'day'; floor: number } | undefined {
  const card = cfg.cardBudgetUsd == null ? undefined : cfg.cardBudgetUsd - c.cost;
  const day = cfg.dailyBudgetUsd == null ? undefined : cfg.dailyBudgetUsd - (state.spend[today()] || 0);
  if (card === undefined && day === undefined) return undefined;
  if (day === undefined || (card !== undefined && card <= day))
    return { usd: card ?? 0, cap: 'card', floor: sessionFloor(cfg.cardBudgetUsd ?? 0) };
  return { usd: day, cap: 'day', floor: sessionFloor(cfg.dailyBudgetUsd ?? 0) };
}
export let auto = !!state.auto; // survives a restart of the board
export function setAuto(on: boolean) {
  state.auto = auto = on;
  save();
}

export function card(n: number): Card {
  if (!state.cards[n]) {
    const it: Partial<Item> = issues.find((i) => i.number === n) || {};
    // A card keeps the name it was given: one started before story codes led keeps `issue-<n>-<slug>`.
    const change = changeName(n, it.title || '', it.code || '');
    state.cards[n] = {
      number: n,
      title: it.title ?? '',
      code: it.code || '',
      url: it.url ?? '',
      change,
      spec: `docs/specs/${change}.md`,
      branch: branchName(cfg.branch || DEFAULT_BRANCH, {
        n,
        title: it.title ?? '',
        code: it.code || '',
        labels: it.labels ?? [],
      }),
      worktree: path.join(DATA, 'worktrees', change),
      stage: 'plan',
      sessions: {},
      timeline: [],
      fixRounds: 0,
      cost: 0,
    };
  }
  return state.cards[n];
}

// ---------- live events ----------
export const clients = new Set<http.ServerResponse>();
export function broadcast(msg: object) {
  const line = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(line);
}
// What a card on the board shows of its log: the last thing an agent said or did, not your messages.
const SHOWN = new Set<LogEvent['kind']>(['start', 'text', 'tool', 'progress', 'result', 'stop', 'error']);
const lastLines = new Map<number, LogEvent | null>();
/** The card's latest log line worth showing on the board, read from the log once, then kept as events arrive. */
export function lastLine(n: number): LogEvent | null {
  if (!lastLines.has(n)) lastLines.set(n, readLog(n).findLast((e) => SHOWN.has(e.kind) && !!e.agent) ?? null);
  return lastLines.get(n) ?? null;
}
export function emit(n: number, ev: LogEvent) {
  const e = { at: Date.now(), ...ev };
  fs.appendFileSync(path.join(DATA, 'log', `${n}.jsonl`), JSON.stringify(e) + '\n');
  if (SHOWN.has(e.kind) && e.agent) lastLines.set(n, e);
  const run = live.get(n);
  if (run && ['text', 'tool', 'progress'].includes(e.kind)) run.last = (e.about || e.text).split('\n')[0] ?? ''; // a command's own description reads better than the command
  broadcast({ type: 'event', n, e });
}
export function readLog(n: number): LogEvent[] {
  const f = path.join(DATA, 'log', `${n}.jsonl`);
  return fs.existsSync(f)
    ? fs
        .readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .slice(-800)
        .map((l) => JSON.parse(l) as LogEvent)
    : [];
}

export const live = new Map<number, Run>(); // card number -> its running session
