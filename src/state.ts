// What the factory remembers (.factory/state.json), the cards' logs and the live updates sent to the page.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { Card, Item, LogEvent, Run, State } from './types.js';
import { DATA, cfg, readJson } from './config.js';
import { issues } from './github.js';

// ---------- state: one record per card the factory took, the Inbox order, spend per day ----------
export const STATE = path.join(DATA, 'state.json');
export const state: State = { cards: {}, order: [], spend: {}, ...readJson<Partial<State>>(STATE, {}) };
export const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
export const today = () => new Date().toISOString().slice(0, 10);
export const overBudget = () => cfg.dailyBudgetUsd != null && (state.spend[today()] || 0) >= cfg.dailyBudgetUsd;
export let auto = !!state.auto; // survives a restart of the board
export function setAuto(on: boolean) {
  state.auto = auto = on;
  save();
}

export function card(n: number): Card {
  if (!state.cards[n]) {
    const it: Partial<Item> = issues.find((i) => i.number === n) || {};
    const slug = (it.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '');
    const change = `issue-${n}${slug ? '-' + slug : ''}`;
    state.cards[n] = {
      number: n,
      title: it.title ?? '',
      code: it.code || '',
      url: it.url ?? '',
      change,
      spec: `docs/specs/${change}.md`,
      branch: `feature/${change}`,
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
export function emit(n: number, ev: LogEvent) {
  const e = { at: Date.now(), ...ev };
  fs.appendFileSync(path.join(DATA, 'log', `${n}.jsonl`), JSON.stringify(e) + '\n');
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
