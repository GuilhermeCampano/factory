// The evidence record (factory/evidence@1, docs/format/evidence.md) the factory writes from the Verifier's answer.
import type { Answer, Card } from './types.js';

export function score(cases: { result?: unknown }[]): string {
  const scored = cases.filter((x) => x.result !== 'manual');
  return `${scored.filter((x) => x.result === 'pass').length} / ${scored.length} passed`;
}

export function evidenceRecord(c: Card, r: Answer, spec: string, at = new Date()): Record<string, unknown> {
  const cases = (r.cases || []) as { result?: unknown }[];
  return {
    format: 'factory/evidence@1',
    number: c.number,
    title: c.title,
    ...(c.code ? { code: c.code } : {}),
    pr: c.pr ?? null,
    spec,
    at: at.toISOString(),
    round: c.fixRounds,
    status: r.status,
    summary: r.summary,
    score: score(cases),
    cases,
    ran: r.ran || [],
    found: r.found || [],
    excerpts: r.excerpts || [],
  };
}

const IMAGE = /\.(png|jpe?g|webp)$/i;

/**
 * The screenshots in an evidence folder that no case names: a round that proved its cases another way (e2e) leaves
 * the earlier round's pictures unnamed, and the page shows them apart instead of hiding them. Sorted by name.
 */
export function otherShots(files: string[], cases: { shots?: unknown }[]): string[] {
  const named = new Set(cases.flatMap((k) => (Array.isArray(k.shots) ? (k.shots as unknown[]) : [])));
  return files.filter((f) => IMAGE.test(f) && !named.has(f)).sort();
}

/** Cases checked by screenshot that pass without naming one: weak proof the Verifier is asked to fix once. */
export function shotless(cases: { id?: unknown; check?: unknown; result?: unknown; shots?: unknown }[]): string[] {
  return cases
    .filter((k) => k.check === 'screenshot' && k.result === 'pass' && !(Array.isArray(k.shots) && k.shots.length))
    .map((k) => String(k.id));
}
