// The evidence record (factory/evidence@1, docs/format/evidence.md) the factory writes from the Verifier's answer.
import { diagramProblems } from './answer.js';
import { isBaselineShot } from './baselines.js';
import type { Answer, Card } from './types.js';

/**
 * A case's result as the report reads it: `manual` is the older word for `for-you`. `ci` is a case only the project's
 * CI can prove (a scan, a baseline, a render only its image makes the same way): the PR's checks prove it, not the
 * Verifier, and like `for-you` it sits outside the score (#237).
 */
export type Result = 'pass' | 'partial' | 'for-you' | 'ci' | 'fail';
export const resultOf = (r: unknown): Result =>
  r === 'pass' || r === 'partial' || r === 'fail' || r === 'ci'
    ? r
    : r === 'for-you' || r === 'manual'
      ? 'for-you'
      : 'fail';

/** The score, counted from the cases every time it is shown: never typed by hand, so it cannot drift from the list. */
export interface Score {
  pass: number;
  partial: number;
  forYou: number;
  /** Only when a case rests on CI, so older records keep their shape. */
  ci?: number;
  fail: number;
  total: number;
}
export function scoreOf(cases: { result?: unknown }[]): Score {
  const n = (r: Result) => cases.filter((x) => resultOf(x.result) === r).length;
  const ci = n('ci');
  return {
    pass: n('pass'),
    partial: n('partial'),
    forYou: n('for-you'),
    ...(ci ? { ci } : {}),
    fail: n('fail'),
    total: cases.length,
  };
}
/** The score in words, as the spec's Run result and the PR say it: `21 pass · 2 partial · 4 for you · 0 fail of 27`. */
export function scoreLine(s: Score | string | undefined): string {
  if (typeof s === 'string') return s;
  if (!s) return 'No score';
  const ci = s.ci ? ` · ${String(s.ci)} by CI` : '';
  return `${String(s.pass)} pass · ${String(s.partial)} partial · ${String(s.forYou)} for you${ci} · ${String(s.fail)} fail of ${String(s.total)}`;
}
/**
 * The spec's Run result line, `<passed> / <counted> passed`: partial and failing cases count against it, the owner's
 * cases sit outside it. An older record's string score is kept as it was.
 */
export function passedLine(s: Score | string | undefined): string {
  if (typeof s === 'string') return s;
  if (!s) return '0 / 0 passed';
  return `${String(s.pass)} / ${String(s.pass + s.partial + s.fail)} passed`;
}

export interface CaseIn {
  id?: unknown;
  result?: unknown;
  gap?: unknown;
  [k: string]: unknown;
}
interface Finding {
  text?: unknown;
  where?: unknown;
  cases?: unknown;
}
/**
 * The cases as the record keeps them: `manual` read as `for-you`, a `pass` that an open review finding names turned
 * `partial` with the finding as its gap, and a `partial` with no gap given one that says so.
 */
export function settledCases(cases: CaseIn[], open: Finding[] = []): CaseIn[] {
  return cases.map((c) => {
    let result = resultOf(c.result);
    let gap = typeof c.gap === 'string' ? c.gap.trim() : '';
    const blocking = open.filter((f) => Array.isArray(f.cases) && (f.cases as unknown[]).includes(c.id));
    if (result === 'pass' && blocking.length) {
      result = 'partial';
      gap = [
        gap,
        ...blocking.map(
          (f) => `open review finding${typeof f.where === 'string' ? ` (${f.where})` : ''}: ${String(f.text)}`,
        ),
      ]
        .filter(Boolean)
        .join(' ');
    }
    if (result === 'partial' && !gap) gap = 'the Verifier named no gap';
    return { ...c, result, ...(gap ? { gap } : {}) };
  });
}

const AREA_ROOTS = new Set(['apps', 'packages', 'services', 'libs']);

/**
 * The top-level areas a change touches: `apps/web` and `apps/api` are two, `infra` one. Markdown and files at the
 * repo root (docs, config) are not an area, so a docs-only or copy-only change has one at most.
 */
export function areasOf(files: string[]): string[] {
  const areas = new Set<string>();
  for (const f of files) {
    const [top = '', next = ''] = f.split('/');
    if (!next || /\.md$/i.test(f)) continue;
    areas.add(AREA_ROOTS.has(top) && f.split('/').length > 2 ? `${top}/${next}` : top);
  }
  return [...areas].sort();
}

/** The warning for a change across several areas with neither a diagram nor a reason for none; never a failure. */
export const NO_DIAGRAM_WARNING = 'No diagram for a change across several areas';

export function evidenceRecord(
  c: Card,
  r: Answer,
  spec: string,
  at = new Date(),
  files?: string[],
): Record<string, unknown> {
  const open = (r.openFindings ?? []) as Finding[];
  const cases = settledCases((r.cases ?? []) as CaseIn[], open);
  // A diagram that cannot be drawn is left out, and the run says why, rather than drawn wrong.
  const diagrams = (r.diagrams ?? []).filter((d) => !diagramProblems(d).length);
  const bad = (r.diagrams ?? []).flatMap((d, i) => diagramProblems(d, `diagram ${String(i + 1)}`));
  const noDiagram = typeof r.noDiagram === 'string' ? r.noDiagram.trim().slice(0, 200) : '';
  const warn = !diagrams.length && !noDiagram && areasOf(files ?? []).length > 1 ? [NO_DIAGRAM_WARNING] : [];
  return {
    format: 'factory/evidence@1',
    number: c.number,
    title: c.title,
    ...(c.code ? { code: c.code } : {}),
    pr: c.pr ?? null,
    spec,
    at: at.toISOString(),
    round: c.fixRounds,
    status: r.status === 'pass' && !cases.some((k) => k.result === 'fail') ? 'pass' : 'fail',
    summary: r.summary,
    score: scoreOf(cases),
    cases,
    ran: r.ran || [],
    found: [...(r.found || []), ...bad.map((b) => `left out ${b}`), ...warn],
    excerpts: r.excerpts || [],
    ...(diagrams.length ? { diagrams } : noDiagram ? { noDiagram } : {}),
    ...(open.length ? { openFindings: open } : {}),
  };
}

const IMAGE = /\.(png|jpe?g|webp)$/i;

/**
 * The screenshots in an evidence folder that no case names: a round that proved its cases another way (e2e) leaves
 * the earlier round's pictures unnamed, and the page shows them apart instead of hiding them. Sorted by name. The
 * before / after images (src/baselines.ts) are the factory's own, never a case's, so they are not among them.
 */
export function otherShots(files: string[], cases: { shots?: unknown }[]): string[] {
  const named = new Set(cases.flatMap((k) => (Array.isArray(k.shots) ? (k.shots as unknown[]) : [])));
  return files.filter((f) => IMAGE.test(f) && !named.has(f) && !isBaselineShot(f)).sort();
}

/**
 * Screenshots this run took that no case names (EVD-06): each picture belongs to the case it proves. Only files
 * written since the run began count, so an earlier round's pictures are not this run's fault.
 */
export function orphanShots(
  files: { name: string; mtimeMs: number }[],
  since: number,
  cases: { shots?: unknown }[],
): string[] {
  return otherShots(
    files.filter((f) => f.mtimeMs >= since).map((f) => f.name),
    cases,
  );
}

/** Partial cases with no `gap`: the reader must be told which test or proof is missing. */
export function gapless(cases: { id?: unknown; result?: unknown; gap?: unknown }[]): string[] {
  return cases
    .filter((k) => k.result === 'partial' && !(typeof k.gap === 'string' && k.gap.trim()))
    .map((k) => String(k.id));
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
export function weakProofAsk(
  cases: Parameters<typeof shotless>[0] & Parameters<typeof wireless>[0] & Parameters<typeof gapless>[0],
  orphans: string[] = [],
): string {
  const shots = shotless(cases),
    wire = wireless(cases),
    gaps = gapless(cases);
  const asks = [
    shots.length
      ? `${are(shots)} checked by \`screenshot\` and passed, but ${name(shots)} no \`shots\`. Take each screenshot now (the dev stack is still up) and add its file name to the case's \`shots\`.`
      : '',
    wire.length
      ? `${are(wire)} checked by \`api\` and passed, but ${wire.length === 1 ? 'has' : 'have'} no \`wire\`. Call each route now (the dev stack's API, or the framework's test client on the fake providers) and record the exchange in \`wire\`, with the server's log lines that prove what the answer doesn't show; for a write, the store before and after in \`data\`.`
      : '',
    gaps.length
      ? `${are(gaps)} \`partial\` with no \`gap\`. Name in \`gap\` the test or proof that is missing, so the reader knows what would make ${gaps.length === 1 ? 'it' : 'them'} pass.`
      : '',
    orphans.length
      ? `This run took ${orphans.join(', ')}, but no case names ${orphans.length === 1 ? 'it' : 'them'}. Add each to the \`shots\` of the case it proves, or delete the file if it proves nothing. A screenshot that still belongs to no case fails the run.`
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

/**
 * A re-verify after a CI-only fix (#235): the Verifier answered only the cases it ran again; every other case of the
 * last passing run carries over, marked with the commit it was proven on. A case answered again replaces the old one.
 */
export function carryOver(earlier: CaseIn[], again: CaseIn[], from: string): CaseIn[] {
  const ran = new Set(again.map((c) => c.id));
  const kept = earlier.filter((c) => !ran.has(c.id)).map((c) => ({ ...c, carriedFrom: c.carriedFrom ?? from }));
  const order = new Map(earlier.map((c, i) => [c.id, i]));
  return [...again, ...kept].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
}
