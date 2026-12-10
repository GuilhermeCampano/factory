// The pure half of triage (src/triage.ts): what an issue's labels already say, the labels a Planner row adds, and
// the table the factory logs. No config or GitHub here, so the tests import it directly.

import type { Item } from './types.js';

/** A priority label: `P0`..`P3`, or `priority: p1` and the like. */
export const PRIORITY = /^(?:priority[\s:/-]*)?p([0-3])$/i;
export const SIZE = /^size[\s:/-]*(xs|s|m|l|xl)$/i;
export const TYPE = /^type[\s:/-]*(feature|bug|chore|docs)$/i;
export const SIZES = ['XS', 'S', 'M', 'L', 'XL'] as const;
export const TYPES = ['feature', 'bug', 'chore', 'docs'] as const;

export interface Row {
  number: number;
  priority: string;
  size: string;
  type: string;
  why: string;
}

/** What an issue's labels already say: its priority (P0..P3), size and type, each '' when unset. */
export function triageOf(labels: string[]) {
  const p = labels.map((l) => PRIORITY.exec(l)).find(Boolean);
  const s = labels.map((l) => SIZE.exec(l)).find(Boolean);
  const t = labels.map((l) => TYPE.exec(l)).find(Boolean);
  return {
    priority: p ? `P${p[1] ?? ''}` : '',
    size: s ? (s[1] ?? '').toUpperCase() : '',
    type: t ? (t[1] ?? '').toLowerCase() : '',
  };
}
export const untriaged = (i: Item) => Object.values(triageOf(i.labels)).some((v) => !v);

/** The labels a row adds: only what the issue does not have yet, and only valid values. */
export function labelsFor(row: Row, labels: string[]): string[] {
  const has = triageOf(labels);
  const out: string[] = [];
  if (!has.priority && /^P[0-3]$/.test(row.priority)) out.push(row.priority);
  const size = row.size.toUpperCase();
  if (!has.size && (SIZES as readonly string[]).includes(size)) out.push(`size:${size}`);
  const type = row.type.toLowerCase();
  if (!has.type && (TYPES as readonly string[]).includes(type)) out.push(`type:${type}`);
  return out;
}

/** The table the factory logs and the board shows: one line per issue. */
export function table(rows: Row[], titles: Map<number, string>): string {
  return [
    '| Issue | Priority | Size | Type | Why |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| #${r.number} ${titles.get(r.number) ?? ''} | ${r.priority} | ${r.size.toUpperCase()} | ${r.type.toLowerCase()} | ${r.why.replace(/\|/g, '/')} |`,
    ),
  ].join('\n');
}
