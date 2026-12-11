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

/** Cases checked by `api` that pass with no `wire`: a route's answer or a write needs the exchange as its proof. */
export function wireless(cases: { id?: unknown; check?: unknown; result?: unknown; wire?: unknown }[]): string[] {
  return cases
    .filter((k) => k.check === 'api' && k.result === 'pass' && !(typeof k.wire === 'string' && k.wire.trim()))
    .map((k) => String(k.id));
}

const are = (ids: string[]) => `${ids.join(', ')} ${ids.length === 1 ? 'is' : 'are'}`;
const name = (ids: string[]) => (ids.length === 1 ? 'names' : 'name');

/**
 * What the Verifier is asked, once, about passing cases whose check needs a proof they lack: a screenshot for
 * `screenshot`, the exchange for `api`. Empty when nothing is missing.
 */
export function weakProofAsk(cases: Parameters<typeof shotless>[0] & Parameters<typeof wireless>[0]): string {
  const shots = shotless(cases),
    wire = wireless(cases);
  const asks = [
    shots.length
      ? `${are(shots)} checked by \`screenshot\` and passed, but ${name(shots)} no \`shots\`. Take each screenshot now (the dev stack is still up) and add its file name to the case's \`shots\`.`
      : '',
    wire.length
      ? `${are(wire)} checked by \`api\` and passed, but ${wire.length === 1 ? 'has' : 'have'} no \`wire\`. Call each route now (the dev stack's API, or the framework's test client on the fake providers) and record the exchange in \`wire\`, with the server's log lines that prove what the answer doesn't show; for a write, the store before and after in \`data\`.`
      : '',
  ].filter(Boolean);
  return asks.length
    ? `${asks.join('\n\n')}\n\nThen send the whole answer again. A case you cannot prove that way fails, with the reason in \`proof\`.`
    : '';
}

/**
 * The project's failure switches (factory.json `evidence.faults`), for the Verifier's message: how to make a fake
 * provider fail on the dev stack, so a refusal (a 503 when the provider is down) is shown on the wire, not only in a
 * test. Empty when the project names none.
 */
export function faultsBlock(faults: string[] | undefined): string {
  const list = (faults ?? []).map((f) => f.trim()).filter(Boolean);
  return list.length
    ? `\n\nFailure switches, to show a refusal on the wire (use them on the dev stack only):\n${list.map((f) => `- ${f}`).join('\n')}`
    : '';
}
