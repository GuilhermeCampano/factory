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
