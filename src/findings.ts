// The pure half of watch findings (OPS-12, src/watcher.ts files them): a problem a release caused becomes one Inbox
// issue labelled `watch`, with the release, the numbers before and after, the source's links and the card it most
// likely came from. The same problem seen again comments on its open issue instead of opening another. A finding
// past `watch.stopAt` stops the line: Auto takes no new card until the owner rolls back or keeps the release.
import { short } from './deploy.js';
import { hoursLabel, type Watch } from './watch.js';

export interface Found {
  /** Same target, environment, source and check: the same problem, whichever release shows it. */
  key: string;
  source: string;
  check: string;
  before: number | null;
  after: number | null;
  unit: string;
  link: string;
  links: { title: string; url: string }[];
  card: number | null;
  why: string;
}

/** Every problem check of a run, with the card the watcher tied it to. */
export function foundIn(w: Watch, ships: number[]): Found[] {
  return w.sources.flatMap((s) =>
    s.checks
      .filter((c) => c.status === 'problem')
      .map((c) => {
        const f = w.findings?.find((x) => (x.source === s.name || x.source === s.id) && x.check === c.name);
        const card = f?.card != null && ships.includes(f.card) ? f.card : null;
        return {
          key: `${w.target}/${w.env}/${s.id}/${c.name}`,
          source: s.name,
          check: c.name,
          before: c.before,
          after: c.after,
          unit: c.unit ?? '',
          link: c.link ?? '',
          links: s.links,
          card,
          why: f?.why ?? '',
        };
      }),
  );
}

/** Whether a finding is bad enough to stop the line: `after` at stopAt times `before` or more (from nothing: stopAt). */
export function overStop(f: Pick<Found, 'before' | 'after'>, stopAt: number | null): boolean {
  if (stopAt === null || f.after === null) return false;
  if (!f.before) return f.after >= stopAt;
  return f.after / f.before >= stopAt;
}

const num = (v: number | null, unit: string) =>
  v === null ? '–' : `${Number.isInteger(v) ? String(v) : v.toFixed(v < 1 ? 3 : 1)}${unit}`;
export const marker = (key: string) => `<!-- factory:watch-finding:${key} -->`;
/** Reads the finding key back from an issue body, to match a new finding to an open issue. */
export const keyOf = (body: string) => /<!-- factory:watch-finding:(.+?) -->/.exec(body)?.[1] ?? null;

export function issueTitle(f: Found, w: Watch) {
  return `Watch: ${f.source} · ${f.check} ${num(f.before, f.unit)} → ${num(f.after, f.unit)} after ${w.targetName} ${w.env} ${short(w.sha)}`.slice(
    0,
    200,
  );
}
function numbers(f: Found, w: Watch) {
  const at = (t: number) => new Date(t).toISOString().replace(':00.000Z', ' UTC').replace('T', ' ');
  return [
    `| | ${hoursLabel(w.hours)} before the deploy | ${hoursLabel(w.hours)} after |`,
    '|---|---|---|',
    `| ${f.check} | ${num(f.before, f.unit)} | **${num(f.after, f.unit)}** |`,
    '',
    `Window: ${at(w.from)} to ${at(w.to)}, against ${at(w.beforeFrom)} to ${at(w.from)}.`,
  ].join('\n');
}
/** The issue: the release, the numbers, the links and the likely card. Triage ranks it with the rest of the Inbox. */
export function issueBody(f: Found, w: Watch, stopped: boolean): string {
  const links = [...(f.link ? [{ title: f.check, url: f.link }] : []), ...f.links];
  return [
    `**Factory · watch found a problem** in ${f.source}, ${hoursLabel(w.hours)} after ${w.targetName} ${w.env} shipped \`${short(w.sha)}\`${w.prevSha ? ` (it replaced \`${short(w.prevSha)}\`)` : ''}.`,
    numbers(f, w),
    f.card
      ? `**Likely from #${String(f.card)}.** ${f.why}`
      : f.why
        ? `Not tied to a shipped card. ${f.why}`
        : 'Not tied to a shipped card yet.',
    w.summary ? `The watcher's read: ${w.summary}` : '',
    links.length ? `Links: ${links.map((l) => `[${l.title}](${l.url})`).join(' · ')}` : '',
    stopped
      ? '**The line is stopped:** Auto takes no new card until you roll the release back or keep it, on the Deploy page.'
      : 'Watch only reads: nothing was rolled back. Roll back on the Deploy page if this needs it.',
    marker(f.key),
  ]
    .filter(Boolean)
    .join('\n\n');
}
/** A later read of the same problem, on its open issue. */
export function followUp(f: Found, w: Watch): string {
  return [
    `**Factory · watch · seen again** ${hoursLabel(w.hours)} after ${w.targetName} ${w.env} shipped \`${short(w.sha)}\`.`,
    numbers(f, w),
    f.card ? `Likely from #${String(f.card)}. ${f.why}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
