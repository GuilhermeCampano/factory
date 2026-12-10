// The pure half of a split (src/slices.ts): the codes the slices get and the issue each becomes. No config or GitHub
// here, so the tests import it directly.
import type { Slice } from './types.js';

/**
 * Codes for `n` slices of a story coded `parent` (`PAY-04`): the epic's next free numbers (`PAY-06`, `PAY-07`), so
 * they read as stories of the same epic. A story without a code gives slices without one.
 */
export function sliceCodes(parent: string, taken: string[], n: number): string[] {
  const prefix = /^([A-Z][A-Z0-9]{1,4})-\d+$/.exec(parent)?.[1];
  if (!prefix) return Array.from({ length: n }, () => '');
  const used = [parent, ...taken]
    .map((c) => new RegExp(`^${prefix}-(\\d+)$`).exec(c)?.[1])
    .filter((x): x is string => !!x)
    .map(Number);
  const width = Math.max(2, ...[parent, ...taken].map((c) => /-(\d+)$/.exec(c)?.[1]?.length ?? 0));
  const next = Math.max(0, ...used) + 1;
  return Array.from({ length: n }, (_, k) => `${prefix}-${String(next + k).padStart(width, '0')}`);
}

/** The slices each slice needs first, by place: only earlier ones, never itself or a later one. */
export const needsFirst = (s: Slice, k: number) => [...new Set(s.after ?? [])].filter((j) => j >= 0 && j < k);

/** The issue title and body for slice `k`: its value, criteria, parent and `Depends on` line. */
export function sliceIssue(s: Slice, code: string, parent: number, deps: number[]): { title: string; body: string } {
  return {
    title: code ? `${code}: ${s.title}` : s.title,
    body: [
      s.value,
      '',
      '## Acceptance criteria',
      ...s.criteria.map((x) => `- ${x}`),
      '',
      `Part of #${String(parent)} (split by the factory).`,
      ...(deps.length ? [`Depends on: ${deps.map((d) => `#${String(d)}`).join(', ')}`] : []),
    ].join('\n'),
  };
}

/** The stop's question: the slices in order, each with what it needs first. */
export function splitQuestion(summary: string, slices: Slice[], codes: string[]): string {
  const lines = slices.map((s, k) => {
    const after = needsFirst(s, k).map((j) => codes[j] || `slice ${String(j + 1)}`);
    return `${String(k + 1)}. ${codes[k] ? `${codes[k]} ` : ''}${s.title}: ${s.value}${after.length ? ` (needs ${after.join(', ')} first)` : ''}`;
  });
  return `${summary}\n\nThe Planner proposes ${String(slices.length)} stories instead of one:\n\n${lines.join('\n')}`;
}
