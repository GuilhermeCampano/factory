// The pure half of the release watcher (OPS-04, src/watcher.ts runs it): which releases are watched and when, what a
// source answers, how a number is judged against the same window before the release, and what each card is told.
// Watch only reads: it never rolls back, deploys or changes code.
import { short, type Deploy } from './deploy.js';
import { checkOptions, type Options } from './sources.js';

export interface WatchConfig {
  /** Hours after a deploy ends at which the watcher reads the sources. Default 1, 24 and 72. */
  windows?: unknown;
  /** Environments to watch, by name. Default: each target's last one (production). */
  envs?: unknown;
  /** Read-only adapters, each with its own credentials (OPS-11 adds kinds). */
  sources?: unknown;
  /** OPS-12: a finding this many times what it was before stops the line (default 10; false: never). */
  stopAt?: unknown;
}
export const DEFAULT_WINDOWS = [1, 24, 72];
/** OPS-12: a finding ten times what it was before (or ten from nothing) stops the line. */
export const DEFAULT_STOP_AT = 10;
/** The longest window: a month. Longer, and the release has long been replaced. */
const MAX_HOURS = 24 * 30;

export interface Source {
  id: string;
  name: string;
  /** command: any script; posthog, aws, anthropic: built in (src/sources.ts), with their own credentials. */
  kind: 'command' | 'posthog' | 'aws' | 'anthropic';
  /** A command source's shell command, which prints the answer as JSON (see parseSourceOut). */
  run: string;
  /** Seconds before it counts as not answering. */
  timeout: number;
  /** A built-in source's settings, checked. */
  options: Options;
}
const KINDS: Source['kind'][] = ['command', 'posthog', 'aws', 'anthropic'];
export type Verdict = 'ok' | 'problem' | 'unchecked';
/** One number a source read, for the window after the release and the same length before it. */
export interface Check {
  name: string;
  before: number | null;
  after: number | null;
  unit?: string;
  /** The source's own verdict (an alarm that fired). Without it the numbers are judged: see judge(). */
  status?: Verdict;
  /** A problem past this, whatever it was before. */
  max?: number;
  /** A problem when after > before × rise (default 1.5) and the change is over `noise` (default 0). */
  rise?: number;
  noise?: number;
  /** Which way is bad: up (default), down (pageviews, a funnel), or both. */
  way?: 'up' | 'down' | 'both';
  /** For a fall: a problem when after < before × drop (default 0.5) and the change is over `noise`. */
  drop?: number;
  link?: string;
  note?: string;
  /** The points over each window, oldest first, for the board's sparkline (at most SERIES_MAX each). */
  series?: { before: number[]; after: number[] };
}
/** A sparkline needs no more points than this per window. */
export const SERIES_MAX = 48;
export interface Link {
  title: string;
  url: string;
}
export interface SourceResult {
  id: string;
  name: string;
  status: Verdict;
  checks: (Check & { status: Verdict })[];
  links: Link[];
  note: string;
}
/** A problem the watcher tied to a card (or to none), for the comment and for OPS-12's issues. */
export interface Finding {
  source: string;
  check: string;
  card: number | null;
  why: string;
}
export interface Watch {
  id: string;
  deployId: string;
  target: string;
  targetName: string;
  env: string;
  sha: string;
  prevSha: string | null;
  hours: number;
  /** The window after the release, and the one of the same length before it: [beforeFrom, from) and [from, to). */
  beforeFrom: number;
  from: number;
  to: number;
  status: 'waiting' | 'running' | 'done' | 'skipped';
  result?: 'ok' | 'problem' | 'partial';
  reason?: string;
  sources: SourceResult[];
  /** The watcher's read, when a source found a problem. */
  summary?: string;
  cardLines?: Record<string, string>;
  findings?: Finding[];
  agentError?: string;
  /** OPS-12: whether its findings were filed, and the issue each one went to. */
  filed?: boolean;
  issues?: Record<string, number>;
  cost?: number;
  at?: number;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const safeUrl = (u: unknown) => (typeof u === 'string' && /^https?:\/\/\S+$/.test(u) ? u : undefined);

/** factory.json's `watch`, checked. `on` is false when there is none: then no release is watched. */
export function checkWatch(raw: unknown): {
  on: boolean;
  errors: Record<string, string>;
  windows: number[];
  envs: string[] | null;
  sources: Source[];
  stopAt: number | null;
} {
  const errors: Record<string, string> = {};
  const off = { on: false, windows: [], envs: null, sources: [], stopAt: null };
  if (raw === undefined || raw === null) return { ...off, errors };
  if (typeof raw !== 'object' || Array.isArray(raw))
    return { ...off, errors: { '': 'An object with windows and sources.' } };
  const w = raw as WatchConfig;
  let windows = DEFAULT_WINDOWS;
  if (w.windows !== undefined) {
    windows = Array.isArray(w.windows) ? (w.windows as unknown[]).map((x) => Number(x)) : [];
    if (!windows.length) errors.windows = 'List the hours after a deploy to watch at, like [1, 24, 72].';
    windows.forEach((h, i) => {
      if (!Number.isFinite(h) || h <= 0 || h > MAX_HOURS) errors[`windows.${i}`] = 'Hours after the deploy, up to 720.';
    });
    windows = [...new Set(windows.filter((h) => Number.isFinite(h) && h > 0 && h <= MAX_HOURS))].sort((a, b) => a - b);
  }
  const envs = w.envs === undefined ? null : (Array.isArray(w.envs) ? (w.envs as unknown[]) : []).map(str);
  if (envs && (!envs.length || envs.some((e) => !e)))
    errors.envs = 'Name the environments to watch, or leave this out to watch each target’s last one.';
  const sources: Source[] = [];
  const list = Array.isArray(w.sources) ? (w.sources as unknown[]) : [];
  if (!list.length) errors.sources = 'Add at least one source to read, or leave `watch` out.';
  const ids = new Set<string>();
  list.forEach((r, i) => {
    const s = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const name = str(s.name);
    if (!name) errors[`sources.${i}.name`] = 'Give the source a name, like Errors.';
    let id = slug(str(s.id) || name) || `source-${i + 1}`;
    while (ids.has(id)) id += '-2';
    ids.add(id);
    const kind = s.kind === undefined ? 'command' : s.kind;
    if (!KINDS.includes(kind as Source['kind']))
      errors[`sources.${i}.kind`] = 'A source is a command, posthog, aws or anthropic.';
    const run = str(s.run);
    if (kind === 'command' && !run)
      errors[`sources.${i}.run`] = 'The command that prints this source’s answer as JSON.';
    const options = checkOptions(typeof kind === 'string' ? kind : '', s, (f, m) => (errors[`sources.${i}.${f}`] = m));
    const timeout = s.timeout === undefined ? 60 : Number(s.timeout);
    if (!Number.isInteger(timeout) || timeout < 5 || timeout > 600)
      errors[`sources.${i}.timeout`] = 'From 5 to 600 seconds.';
    sources.push({
      id,
      name,
      kind: KINDS.includes(kind as Source['kind']) ? (kind as Source['kind']) : 'command',
      run,
      timeout: Math.min(600, Math.max(5, timeout || 60)),
      options,
    });
  });
  let stopAt: number | null = DEFAULT_STOP_AT;
  if (w.stopAt === false) stopAt = null;
  else if (w.stopAt !== undefined) {
    stopAt = Number(w.stopAt);
    if (!(stopAt >= 1.5)) {
      errors.stopAt =
        'How many times its number before a finding must be to stop the line, 1.5 or more (false: never).';
      stopAt = DEFAULT_STOP_AT;
    }
  }
  return { on: true, errors, windows, envs: envs?.filter(Boolean) ?? null, sources, stopAt };
}

/** Whether a deploy to this environment is watched: a good deploy, not a rollback, to a watched environment. */
export function watched(
  d: { status: string; rollbackOf?: string; env: string },
  targetEnvs: string[],
  envs: string[] | null,
) {
  if (d.status !== 'ok' || d.rollbackOf) return false;
  return envs ? envs.includes(d.env) : targetEnvs.at(-1) === d.env;
}

/** The watches a good deploy gets, one per window, each due when its window closes. */
export function plan(
  d: { id: string; target: string; env: string; sha: string; prevSha: string | null; end: number | null },
  targetName: string,
  windows: number[],
): Watch[] {
  const from = d.end ?? Date.now();
  return windows.map((hours) => {
    const ms = Math.round(hours * 3_600_000);
    return {
      id: `${d.id}-w${String(hours).replace('.', '_')}`,
      deployId: d.id,
      target: d.target,
      targetName,
      env: d.env,
      sha: d.sha,
      prevSha: d.prevSha,
      hours,
      beforeFrom: from - ms,
      from,
      to: from + ms,
      status: 'waiting',
      sources: [],
    };
  });
}

/** A number against the window before: the source's own verdict first, then the ceiling, then the rise. */
export function judge(c: Check): Verdict {
  if (c.status) return c.status;
  if (c.after === null) return 'unchecked';
  if (c.max !== undefined && c.after > c.max) return 'problem';
  if (c.before === null) return 'ok';
  const way = c.way ?? 'up',
    noise = c.noise ?? 0;
  const up = c.after > c.before * (c.rise ?? 1.5) && c.after - c.before > noise;
  const down = c.after < c.before * (c.drop ?? 0.5) && c.before - c.after > noise;
  return (way !== 'down' && up) || (way !== 'up' && down) ? 'problem' : 'ok';
}

/**
 * A source's printed answer. It is JSON:
 * `{ "checks": [{ "name", "before", "after", "unit"?, "status"?, "max"?, "rise"?, "noise"?, "link"?, "note"? }],
 *    "links"?: [{ "title", "url" }], "note"? }`, or `{ "unchecked": "why" }` when it could not read.
 * Anything else, or an answer with no checks, is unchecked: a source that can't say is never taken as healthy.
 */
/** A source's points for a sparkline: two lists of finite numbers, oldest first, cut to the newest SERIES_MAX. */
export function seriesOf(v: unknown): Check['series'] | undefined {
  const o = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const list = (x: unknown) =>
    (Array.isArray(x) ? (x as unknown[]) : [])
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      .slice(-SERIES_MAX);
  const before = list(o.before),
    after = list(o.after);
  return before.length + after.length > 1 ? { before, after } : undefined;
}
export function parseSourceOut(s: Source, out: string): SourceResult {
  const base = { id: s.id, name: s.name, checks: [], links: [], note: '' };
  let j: unknown;
  try {
    j = JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '');
  } catch {
    return { ...base, status: 'unchecked', note: 'It printed no JSON answer.' };
  }
  const o = (j && typeof j === 'object' && !Array.isArray(j) ? j : {}) as Record<string, unknown>;
  if (typeof o.unchecked === 'string') return { ...base, status: 'unchecked', note: o.unchecked.slice(0, 300) };
  const checks = (Array.isArray(o.checks) ? (o.checks as unknown[]) : []).flatMap((r) => {
    const c = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const name = str(c.name);
    if (!name) return [];
    const status = c.status === 'ok' || c.status === 'problem' || c.status === 'unchecked' ? c.status : undefined;
    const check: Check = { name: name.slice(0, 120), before: num(c.before), after: num(c.after) };
    if (typeof c.unit === 'string') check.unit = c.unit.slice(0, 20);
    if (status) check.status = status;
    if (c.way === 'up' || c.way === 'down' || c.way === 'both') check.way = c.way;
    for (const k of ['max', 'rise', 'noise', 'drop'] as const) {
      const v = num(c[k]);
      if (v !== null) check[k] = v;
    }
    const link = safeUrl(c.link);
    if (link) check.link = link;
    if (typeof c.note === 'string') check.note = c.note.slice(0, 300);
    const series = seriesOf(c.series);
    if (series) check.series = series;
    return [{ ...check, status: judge(check) }];
  });
  const links = (Array.isArray(o.links) ? (o.links as unknown[]) : []).flatMap((r) => {
    const l = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const url = safeUrl(l.url);
    return url ? [{ title: str(l.title).slice(0, 80) || url, url }] : [];
  });
  const note = typeof o.note === 'string' ? o.note.slice(0, 300) : '';
  if (!checks.length) return { ...base, links, status: 'unchecked', note: note || 'It answered no checks.' };
  const status: Verdict = checks.some((c) => c.status === 'problem')
    ? 'problem'
    : checks.every((c) => c.status === 'unchecked')
      ? 'unchecked'
      : 'ok';
  return { ...base, status, checks, links, note };
}

/** The whole run: a problem if any source found one, ok only if every source answered ok. */
export const resultOf = (sources: SourceResult[]): NonNullable<Watch['result']> =>
  sources.some((s) => s.status === 'problem') ? 'problem' : sources.every((s) => s.status === 'ok') ? 'ok' : 'partial';

const fmt = (v: number | null, unit = '') =>
  v === null ? '–' : `${Number.isInteger(v) ? String(v) : v.toFixed(v < 1 ? 3 : 1)}${unit}`;
export const hoursLabel = (h: number) =>
  h * 60 < 1 ? `${String(Math.round(h * 3600))} s` : h < 1 ? `${String(Math.round(h * 60))} min` : `${String(h)} h`;
/** The header word: ok, problem, or ok with the sources it couldn't read counted. */
export function headline(w: Pick<Watch, 'result' | 'sources'>) {
  const un = w.sources.filter((s) => s.status === 'unchecked').length;
  if (w.result === 'problem') return 'problem';
  return un ? `ok, ${String(un)} source${un === 1 ? '' : 's'} unchecked` : 'ok';
}
/** One line per check worth naming: every problem, then a short "checked" list. */
export function sourceLines(sources: SourceResult[]): string[] {
  const out: string[] = [];
  for (const s of sources) {
    if (s.status === 'unchecked') {
      out.push(`- ${s.name}: unchecked. ${s.note || 'It did not answer.'}`);
      continue;
    }
    const bad = s.checks.filter((c) => c.status === 'problem');
    if (!bad.length) {
      out.push(
        `- ${s.name}: ok (${s.checks.map((c) => `${c.name} ${fmt(c.before, c.unit)} → ${fmt(c.after, c.unit)}`).join(', ')})`,
      );
      continue;
    }
    for (const c of bad)
      out.push(
        `- **${s.name} · ${c.name}: ${fmt(c.before, c.unit)} → ${fmt(c.after, c.unit)}**${c.link ? ` ([see](${c.link}))` : ''}${c.note ? `. ${c.note}` : ''}`,
      );
  }
  const links = sources.flatMap((s) => s.links).map((l) => `[${l.title}](${l.url})`);
  if (links.length) out.push(`- Links: ${links.join(' · ')}`);
  return out;
}
/** The comment each shipped card gets after a run. */
export function cardComment(w: Watch, card: number): string {
  const line = w.cardLines?.[String(card)];
  return [
    `**Factory · watch · ${hoursLabel(w.hours)} after deploy: ${headline(w)}**`,
    `${w.targetName} ${w.env}, \`${short(w.sha)}\`, against the ${hoursLabel(w.hours)} before the deploy.`,
    ...(w.result === 'problem' && line ? [line] : []),
    sourceLines(w.sources).join('\n'),
  ].join('\n\n');
}

/** The watcher's message when a source found a problem: the release, its cards, and every source's numbers. */
export function watchPrompt(
  repo: string,
  w: Watch,
  cards: { number: number; code: string; title: string; pr: number | null; files: string[] }[],
): string {
  const at = (t: number) => new Date(t).toISOString();
  return [
    `Repo ${repo}. Job: read a release's health ${hoursLabel(w.hours)} after it shipped.`,
    `Target ${w.targetName}, environment ${w.env}, commit ${w.sha}${w.prevSha ? ` (${w.prevSha} ran before)` : ''}. Window ${at(w.from)} to ${at(w.to)}, compared with ${at(w.beforeFrom)} to ${at(w.from)}.`,
    `What it shipped:\n${cards.map((c) => `- #${String(c.number)} ${c.code ? `${c.code} ` : ''}${c.title}${c.pr ? ` (PR ${String(c.pr)})` : ''}: ${c.files.slice(0, 30).join(', ') || 'no files listed'}`).join('\n') || '- no cards'}`,
    `What the sources read:\n\n\`\`\`json\n${JSON.stringify(
      w.sources.map((s) => ({ source: s.name, status: s.status, note: s.note, checks: s.checks })),
      null,
      1,
    )}\n\`\`\``,
  ].join('\n\n');
}

/** One release on the board's watch strip: a good deploy and its windows, with what they read so far. */
export interface ReleaseRow {
  deployId: string;
  target: string;
  targetName: string;
  env: string;
  sha: string;
  release: number | null;
  rollback: boolean;
  at: number;
  ships: { code: string; title: string; n: number | null }[];
  windows: { hours: number; status: Watch['status']; result?: Watch['result']; to: number }[];
  /** problem: a window found one; reading: a window is being read; watching: a window is still to come; calm: every
   * window read clean; replaced: a newer release or a rollback skipped its windows. */
  state: 'problem' | 'reading' | 'watching' | 'calm' | 'replaced';
  partial: boolean;
  reason: string;
  summary: string;
  /** The newest window read: each source's numbers, for the row opened. */
  checks: {
    source: string;
    name: string;
    before: number | null;
    after: number | null;
    unit?: string;
    series?: Check['series'];
    status: Verdict;
  }[];
  links: Link[];
  /** The next window: when it reads. */
  next: { hours: number; to: number } | null;
}

/** A release leaves the strip a day after its last window was read or skipped; a release still watched stays. */
const STRIP_KEEP = 24 * 3600e3;

/**
 * The releases the board's watch strip shows: every release still watched, and those whose last window ended in the
 * past day. A problem first, then newest first; six at most.
 */
export function releaseRows(watches: Watch[], deploys: Deploy[], now: number): ReleaseRow[] {
  const by = new Map<string, Watch[]>();
  for (const w of watches) by.set(w.deployId, [...(by.get(w.deployId) ?? []), w]);
  const rows: ReleaseRow[] = [];
  for (const [deployId, list] of by) {
    const ws = [...list].sort((a, b) => a.hours - b.hours);
    const first = ws[0];
    if (!first) continue;
    const d = deploys.find((x) => x.id === deployId);
    const open = ws.some((w) => w.status === 'waiting' || w.status === 'running');
    const last = Math.max(...ws.map((w) => (w.status === 'done' ? (w.at ?? w.to) : w.to)));
    if (!open && now - Math.min(last, now) > STRIP_KEEP) continue;
    const done = ws.filter((w) => w.status === 'done');
    const newest = done.at(-1);
    const bad = done.find((w) => w.result === 'problem');
    const skipped = ws.find((w) => w.status === 'skipped');
    const state: ReleaseRow['state'] =
      skipped && !open
        ? 'replaced'
        : bad
          ? 'problem'
          : ws.some((w) => w.status === 'running')
            ? 'reading'
            : open
              ? 'watching'
              : 'calm';
    const next = ws.find((w) => w.status === 'waiting');
    rows.push({
      deployId,
      target: first.target,
      targetName: first.targetName,
      env: first.env,
      sha: first.sha,
      release: d?.release ?? null,
      rollback: !!d?.rollbackOf,
      at: first.from,
      ships: (d?.ships ?? []).map((s) => ({ code: s.code, title: s.title, n: s.n })),
      windows: ws.map((w) => ({ hours: w.hours, status: w.status, result: w.result, to: w.to })),
      state,
      partial: done.some((w) => w.result === 'partial'),
      reason: skipped?.reason ?? '',
      summary: bad?.summary ?? '',
      checks:
        (bad ?? newest)?.sources.flatMap((s) =>
          s.checks.map((c) => ({
            source: s.name,
            name: c.name,
            before: c.before,
            after: c.after,
            ...(c.unit ? { unit: c.unit } : {}),
            ...(c.series ? { series: c.series } : {}),
            status: c.status,
          })),
        ) ?? [],
      links: (bad ?? newest)?.sources.flatMap((s) => s.links) ?? [],
      next: next ? { hours: next.hours, to: next.to } : null,
    });
  }
  const rank = (r: ReleaseRow) => (r.state === 'problem' ? 0 : r.state === 'replaced' ? 2 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || b.at - a.at).slice(0, 6);
}
