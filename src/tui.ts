// The board in a terminal (docs/terminal.md): `factory board` prints it once, `factory board --watch` keeps it live
// with keys to open a card and answer a stop, and `factory statusline` is the one line for Claude Code's status line.
// It reads the running board's /api/board; with the board off it reads .factory/state.json and says so.
// Nothing here loads config.ts, which sets the repo up as it loads: the port is read from the files themselves.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import type { Question } from './types.js';

export interface BoardCard {
  number: number;
  title: string;
  code: string;
  url: string;
  column: string;
  agent: string | null;
  working: boolean;
  queued: boolean;
  last?: string;
  line?: { agent: string; text: string } | null;
  waiting: { title: string; kind: string; questions?: Question[]; lines?: string[] } | null;
  paused: boolean;
  error: string | null;
  pr: number | null;
  ci: string | null;
  ready: boolean;
  conflicting?: boolean;
  progress?: { done: number; total: number } | null;
  doneAt: number;
  waitsFor?: number[];
  /** The titles of the issues it waits for, by number. */
  waitsForTitles?: Record<number, string>;
  /** Gate A's run on the card's head (ADR 0009), when the gates are on. */
  gate?: {
    state: string;
    sha?: string;
    planned?: string[];
    names?: string[];
    checks?: { run: string; name?: string; result: string; kept?: boolean; excerpt?: string[] }[];
    strays?: string[];
  } | null;
  /** The last review's findings per lens, when more than one lens ran. */
  lenses?: { name: string; findings: number; blockers: number }[];
  /** The head's CI checks, for Gate B. */
  checks?: { name: string; status: string }[];
  /** Cards it waits for before Build: they change the same files. */
  heldBy?: number[];
}
export interface Board {
  repo: string;
  auto: boolean;
  spentToday: number;
  budget: number | null;
  inFlight?: number;
  maxInFlight?: number | null;
  loadError?: string | null;
  /** A deploy that failed, or (`watch`) a release the watcher flagged, which stopped the line: yours to roll back or keep. */
  deployStops?: { targetName: string; env: string; status?: string; watch?: boolean }[];
  crew?: { name: string; cards: number[] }[];
  /** The stations, Inbox to Done: with the gates on, Gate A and Gate B are among them. */
  columns?: string[];
  cards: BoardCard[];
  /** The epics and their stories (src/views.ts): the Inbox groups its cards by epic, each with its progress. */
  epics?: BoardEpic[];
  /** OPS-04: the releases the watcher reads now or read in the past day (src/watch.ts releaseRows). */
  releases?: BoardRelease[];
}
export interface BoardRelease {
  deployId: string;
  targetName: string;
  env: string;
  sha: string;
  release: number | null;
  rollback: boolean;
  at: number;
  ships: { code: string; title: string }[];
  windows: { hours: number; status: string; result?: string; to: number }[];
  state: 'problem' | 'reading' | 'watching' | 'calm' | 'replaced';
  partial: boolean;
  reason: string;
  summary: string;
  checks: {
    source: string;
    name: string;
    before: number | null;
    after: number | null;
    unit?: string;
    series?: { before: number[]; after: number[] };
    status: string;
  }[];
  next: { hours: number; to: number } | null;
}
export interface BoardEpic {
  number: number;
  code: string;
  title: string;
  stories: { number: number; column: string; closed: boolean; split?: boolean }[];
}
/** Where the board came from: the running board, or the state file it last saved (and when). */
export interface Source {
  live: boolean;
  at: number;
}

/** The stations, as the board's `columns` names them (src/views.ts): with the gates on, Gate A and Gate B too. */
export const COLUMNS = ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];
export const GATE_COLUMNS = ['Inbox', 'Plan', 'Build', 'Gate A', 'Review', 'Verify', 'Gate B', 'Merge', 'Done'];
const stageColumn = (stage: string, gated: boolean): string =>
  ({
    plan: 'Plan',
    build: 'Build',
    gate: gated ? 'Gate A' : 'Review',
    review: 'Review',
    verify: 'Verify',
    journey: 'Verify',
    handoff: gated ? 'Gate B' : 'Merge',
    merge: 'Merge',
    done: 'Done',
    split: 'Done',
  })[stage] ?? 'Plan';
/** The newest Done titles on Done's one line. */
const DONE_SHOWN = 3;
const INBOX_SHOWN = 5;
/** An epic with more Inbox cards than this shows its next FOLD_TO and "+ N more": a 20-story epic stays 4 lines. */
const FOLD_OVER = 4;
const FOLD_TO = 3;

// ---------- text ----------
const ESC = '\x1b[';
const STYLE = {
  bold: '1',
  dim: '2',
  inverse: '7',
  red: '31',
  green: '32',
  yellow: '33',
  cyan: '36',
  flash: '48;5;237', // a faint lift behind a row whose step just changed
} as const;
type Style = keyof typeof STYLE;
const paint = (on: boolean, s: string, ...styles: Style[]) =>
  on && styles.length && s ? `${ESC}${styles.map((x) => STYLE[x]).join(';')}m${s}${ESC}0m` : s;

// ponytail: one column per code point, so an emoji or a CJK title is off by one; a wcwidth table if that shows.
const chars = (s: string) => Array.from(s.replace(/[\r\n\t]+/g, ' '));
/** Cut to w columns, with an ellipsis when cut, then pad to w. */
export function fit(s: string, w: number): string {
  const c = chars(s);
  if (w <= 0) return '';
  return c.length > w ? `${c.slice(0, w - 1).join('')}…` : c.join('') + ' '.repeat(w - c.length);
}
/** Word-wrap into at most `max` lines of w columns; the last line ends in an ellipsis when text is left over. */
export function wrap(s: string, w: number, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of s.trim().split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (chars(next).length <= w) line = next;
    else {
      if (line) out.push(line);
      // A word longer than the line is cut into pieces of the line's width.
      let rest = chars(word);
      while (rest.length > w) {
        out.push(rest.slice(0, w).join(''));
        rest = rest.slice(w);
      }
      line = rest.join('');
    }
  }
  if (line) out.push(line);
  if (out.length > max) {
    const kept = out.slice(0, max);
    kept[max - 1] = `${chars(kept[max - 1] ?? '')
      .slice(0, w - 1)
      .join('')}…`;
    return kept;
  }
  return out;
}
const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5);
const label = (c: BoardCard) => c.code || `#${String(c.number)}`;

// ---------- what needs the owner (the same rules as /factory:status) ----------
export interface Need {
  card: BoardCard | null;
  text: string;
}
export function needs(b: Board): Need[] {
  const out: Need[] = [];
  for (const c of b.cards) {
    if (c.column === 'Inbox' || c.column === 'Done') continue;
    if (c.waiting) out.push({ card: c, text: c.waiting.title });
    else if (c.error && !c.working) out.push({ card: c, text: `stopped: ${c.error}` });
    else if (c.paused) out.push({ card: c, text: 'paused' });
    else if (c.column === 'Merge' && c.ready) out.push({ card: c, text: `merge PR #${String(c.pr)}` });
  }
  for (const d of b.deployStops ?? []) out.push({ card: null, text: stopSays(b, d) });
  return out;
}

// ---------- the rows: one per card, grouped by what it needs, each with its pipeline ----------
/** The steps a card goes through: the stations between the Inbox and Done. */
export const stepsOf = (b: Board) => (b.columns ?? COLUMNS).filter((n) => n !== 'Inbox' && n !== 'Done');
const GATES = new Set(['Gate A', 'Gate B']);
const ciBad = (c: BoardCard) => (c.checks ?? []).some((k) => /fail|error|cancel|timed_out/i.test(k.status));
const onDesk = (c: BoardCard) => !!c.waiting || c.ready;
/** One step's state on a card: done, now, failed, yours, held, waiting its turn, or still to come (''), as the page. */
export function stepState(b: Board, c: BoardCard, name: string): string {
  const steps = stepsOf(b);
  if (c.column === 'Done') return 'd';
  const at = steps.indexOf(c.column);
  const i = steps.indexOf(name);
  if (at < 0 || i > at) return '';
  if (i < at) return 'd';
  if (c.error) return 'f';
  if (name === 'Gate A' && c.gate?.state === 'fail') return 'f';
  if (name === 'Gate B' && (c.conflicting || ciBad(c))) return 'f';
  if (onDesk(c)) return 'y';
  if (c.heldBy?.length) return 'h';
  if (c.working || c.gate?.state === 'running') return 'n';
  return 'w';
}
/**
 * The card's pipeline as one mark per step, joined by a line. The shape says who does a step still to come (○ an
 * agent, □ a script's gate, ◇ you); a step's mark says where it stands: ✓ done, ✕ failed, ! yours, ● now, ‖ held.
 */
export function chain(b: Board, c: BoardCard, frame?: number): { marks: string[]; states: string[] } {
  const steps = stepsOf(b);
  const states = steps.map((n) => stepState(b, c, n));
  const todo = (n: string) => (GATES.has(n) ? '□' : n === 'Merge' ? '◇' : '○');
  const marks = steps.map((n, i) => {
    const st = states[i] ?? '';
    const now = frame == null ? '●' : (SPIN[frame % SPIN.length] ?? '●');
    return { d: '✓', f: '✕', y: '!', n: now, h: '‖', w: todo(n) }[st] ?? todo(n);
  });
  return { marks, states };
}
/** The running step turns, a braille spinner, while `factory board --watch` redraws; printed once it is a still ●. */
const SPIN = ['●', '⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'].slice(1);
/** A step's letter, after its mark only where the card is now or stuck (✓─✓─✕GA─○─○): Plan, Build, Gate A, Review,
 * Verify, Gate B, Merge. The other steps stand alone, so a row reads at a glance. */
export const LETTER: Record<string, string> = {
  Plan: 'P',
  Build: 'B',
  'Gate A': 'GA',
  Review: 'R',
  Verify: 'V',
  'Gate B': 'GB',
  Merge: 'M',
};
/** The states that carry their step's letter: the step a card is at (now, waiting its turn, held) or stuck on. */
const LETTERED = new Set(['n', 'f', 'y', 'h', 'w']);
const MARK_STYLE: Record<string, Style[]> = {
  d: ['green'],
  f: ['red', 'bold'],
  y: ['yellow', 'bold'],
  n: ['cyan', 'bold'],
  h: ['yellow'],
  w: [],
  '': ['dim'],
};
export type Group = 'you' | 'work' | 'wait' | 'inbox' | 'done';
export const GROUPS: [Group, string][] = [
  ['you', 'Your turn'],
  ['work', 'Working'],
  ['wait', 'Waiting'],
  ['inbox', 'Inbox'],
  ['done', 'Done'],
];
export function groupOf(c: BoardCard): Group {
  if (c.column === 'Done') return 'done';
  if (c.column === 'Inbox') return 'inbox';
  if (onDesk(c) || c.error || c.paused) return 'you';
  if (c.heldBy?.length || c.queued || (c.column === 'Gate A' && c.gate?.state === 'queued')) return 'wait';
  return 'work';
}
const HINT: Record<string, string> = {
  Plan: 'Writing the spec',
  Build: 'Tasks, tests, draft PR',
  'Gate A': 'Fast checks, $0',
  Review: 'The diff against the spec',
  Verify: 'Every case proved',
  'Gate B': 'Full CI, $0',
  Merge: 'Yours to merge',
};
/** What the row says on its right: what you do, or what is happening now, in a few words. */
/** The ticket a card waits for, by its code and title when it is on the board, else its issue's number and title. */
export function ticketOf(b: Board | null, c: BoardCard, n: number): string {
  const k = b?.cards.find((x) => x.number === n);
  if (k) return `${label(k)} ${k.title}`;
  const t = c.waitsForTitles?.[n];
  return `#${String(n)}${t ? ` ${t}` : ''}`;
}
export function saysOf(c: BoardCard, b: Board | null = null): string {
  const t = c.waiting
    ? c.waiting.title
    : c.error
      ? `stopped: ${c.error}`
      : c.paused
        ? 'paused'
        : c.ready
          ? `merge PR #${String(c.pr)}`
          : c.heldBy?.length
            ? `waits for ${c.heldBy.map((n) => ticketOf(b, c, n)).join(', ')} (same files)`
            : c.column === 'Gate A' && c.gate?.state === 'fail'
              ? 'Gate A failed: back to the Builder'
              : c.column === 'Gate B' && c.conflicting
                ? 'conflicts with the base'
                : c.column === 'Gate B' && ciBad(c)
                  ? 'CI red'
                  : c.column === 'Merge' && c.pr && c.ci === 'failing'
                    ? `PR #${String(c.pr)} · CI red, the crew is on it`
                    : c.column === 'Merge' && c.pr
                      ? `PR #${String(c.pr)} · CI running`
                      : c.column === 'Build' && c.progress?.total
                        ? `Tasks ${String(c.progress.done)} of ${String(c.progress.total)}`
                        : c.queued && c.agent
                          ? `in line for the ${c.agent}`
                          : c.column === 'Inbox' && c.waitsFor?.length
                            ? `waits for ${c.waitsFor.map((n) => ticketOf(b, c, n)).join(', ')}`
                            : c.column === 'Inbox' && b && nextUp(b) === c.number
                              ? 'next up'
                              : (HINT[c.column] ?? '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** A story counts as merged once its card is Done or its issue closed; a story split into slices leaves the count. */
export function epicProgress(d: BoardEpic): { merged: number; flight: number; total: number } {
  const real = d.stories.filter((x) => !x.split);
  const merged = real.filter((x) => x.column === 'Done' || x.closed).length;
  const flight = real.filter((x) => !x.closed && !['Inbox', 'Done', 'Closed'].includes(x.column)).length;
  return { merged, flight, total: real.length };
}
export interface InboxGroup {
  epic: BoardEpic | null;
  cards: BoardCard[];
  shown: BoardCard[];
}
/**
 * The Inbox by epic, in run order: an epic's group stands where its first card would run, its cards in board order.
 * A big epic shows its next three and "+ N more". With no epic among them, the Inbox is one plain list, its next five.
 */
export function inboxGroups(b: Board, inbox: BoardCard[]): InboxGroup[] {
  const epicOf = (c: BoardCard) => b.epics?.find((d) => d.stories.some((x) => x.number === c.number)) ?? null;
  const groups: InboxGroup[] = [];
  for (const c of inbox) {
    const d = epicOf(c);
    const g = groups.find((x) => x.epic?.number === d?.number && !!x.epic === !!d);
    if (g) g.cards.push(c);
    else groups.push({ epic: d, cards: [c], shown: [] });
  }
  if (groups.every((x) => !x.epic)) return groups.map((x) => ({ ...x, shown: x.cards.slice(0, INBOX_SHOWN) }));
  return groups.map((x) => ({ ...x, shown: x.cards.length > FOLD_OVER ? x.cards.slice(0, FOLD_TO) : x.cards }));
}
/** The Inbox card that runs next: the first one in board order that waits for nothing. */
export const nextUp = (b: Board) => b.cards.find((c) => c.column === 'Inbox' && !c.waitsFor?.length)?.number ?? null;

/** The rows of each group as the board shows them: none for Done (one line), the Inbox by epic in board order. */
function grouped(b: Board): { g: Group; name: string; all: BoardCard[]; shown: BoardCard[] }[] {
  return GROUPS.map(([g, name]) => {
    const all = b.cards.filter((c) => groupOf(c) === g);
    if (g === 'done') all.sort((x, y) => y.doneAt - x.doneAt);
    // Done is one line (its newest titles), so the keys skip it.
    const shown = g === 'done' ? [] : g === 'inbox' ? inboxGroups(b, all).flatMap((x) => x.shown) : all;
    return { g, name, all, shown };
  }).filter((x) => x.all.length || x.g === 'you');
}
/** The cards in the order the keys move through them: the rows top to bottom. */
export function order(b: Board): BoardCard[] {
  return grouped(b).flatMap((x) => x.shown);
}

// ---------- the board ----------
export interface RenderOpts {
  width: number;
  color?: boolean;
  selected?: number | null;
  /** The row opened in place (Enter): its steps, a gate's checks and the lines a failed one sent the Builder. */
  expanded?: number | null;
  /** The spinner's frame for a running step; without it a running step is a still ●. */
  frame?: number;
  /** Rows whose step just changed: drawn with a faint lift for a moment. */
  flash?: ReadonlySet<number>;
  source: Source;
  now?: number;
  /** The release watch opened (w): a row per release under its line. */
  watchOpen?: boolean;
  /** The marks' legend under the board (default on). The live view moves it into its ? help. */
  legend?: boolean;
}

/** A gate failed and stopped for you: "rerun" runs only its failed checks again, on the same head, with no Builder. */
export const canRerun = (c: BoardCard) => c.column === 'Gate A' && c.gate?.state === 'fail' && !!c.waiting;
const CHECK_MARK: Record<string, [string, Style[]]> = {
  pass: ['✓', ['green']],
  flaky: ['✓', ['yellow']],
  fail: ['✕', ['red', 'bold']],
};
const STEP_WORD: Record<string, string> = {
  d: 'done',
  n: 'now',
  f: 'failed',
  y: 'yours',
  h: 'held',
  w: 'waiting its turn',
  '': '',
};
/** A row opened in place: one line per step, a gate's checks (and the lines a failed one sent), Review's lenses. */
export function expand(b: Board, c: BoardCard, W: number, on: boolean): string[] {
  const out: string[] = [];
  const add = (s: string, ...st: Style[]) => out.push(paint(on, fit(s, W).trimEnd(), ...st));
  const { marks, states } = chain(b, c);
  for (const [i, name] of stepsOf(b).entries()) {
    const st = states[i] ?? '';
    out.push(
      `   ${paint(on, marks[i] ?? '', ...(MARK_STYLE[st] ?? []))} ${paint(on, fit(name, 8), ...(st ? [] : (['dim'] as Style[])))}${paint(on, STEP_WORD[st] ?? '', 'dim')}`.trimEnd(),
    );
    if (name === 'Gate A' && c.gate && st) {
      const g = c.gate;
      const planned = g.planned ?? (g.checks ?? []).map((k) => k.run);
      for (const [j, run] of planned.entries()) {
        const k = (g.checks ?? []).find((x) => x.run === run);
        const nm = g.names?.[j] || k?.name || run;
        const [m, sty] = k ? (CHECK_MARK[k.result] ?? ['·', []]) : ['○', ['dim'] as Style[]];
        add(`       ${m} ${nm}${k?.kept ? ' (passed before, kept)' : k?.result === 'flaky' ? ' (flaky)' : ''}`, ...sty);
        if (k?.result === 'fail') for (const l of (k.excerpt ?? []).slice(-8)) add(`           ${l}`, 'dim');
      }
      for (const f of g.strays ?? []) add(`       ✕ not committed: ${f}`, 'red');
    }
    if (name === 'Gate B' && st && c.checks?.length)
      for (const k of c.checks) {
        const bad = /fail|error|cancel|timed_out/i.test(k.status);
        const ok = /success|pass|neutral|skip/i.test(k.status);
        add(
          `       ${bad ? '✕' : ok ? '✓' : '●'} ${k.name}`,
          ...(bad ? (['red'] as Style[]) : ok ? (['green'] as Style[]) : []),
        );
      }
    if (name === 'Review' && st && (c.lenses?.length ?? 0) > 1)
      for (const l of c.lenses ?? [])
        add(
          `       ${l.findings ? '•' : '✓'} ${l.name}${l.findings ? ` · ${String(l.findings)} found` : ''}`,
          ...(l.findings ? (['yellow'] as Style[]) : (['green'] as Style[])),
        );
  }
  return out;
}

/**
 * The board as lines of at most `width` columns: a header, then one row per card grouped by what it needs (Your turn,
 * Working, Waiting, Inbox, Done), each with its code, title, pipeline and what it says, and the crew.
 */
// ---------- OPS-04: the release watch, one line under the header; w opens a row per release ----------
const relName = (r: BoardRelease) =>
  `${r.targetName}${r.env === 'production' ? '' : ` ${r.env}`}${r.release ? ` r${String(r.release)}` : ''}`;
const wHrs = (x: number) => (x < 1 ? `${String(Math.round(x * 60))} min` : `${String(x)} h`);
const wNum = (v: number | null, unit?: string) => (v == null ? '–' : `${String(v)}${unit ?? ''}`);
/** What a release reads as in a few words: the number that went wrong, or when it reads next. */
export function relSays(r: BoardRelease, short = false): string {
  if (r.state === 'problem') {
    const k = r.checks.find((x) => x.status === 'problem');
    return k ? `${k.name} ${wNum(k.before, k.unit)} → ${wNum(k.after, k.unit)}` : 'a problem';
  }
  if (r.state === 'reading') return 'reading now';
  if (r.state === 'watching' && r.next)
    return `${short ? '' : r.partial ? 'partly read so far · ' : 'calm so far · '}${wHrs(r.next.hours)} at ${hhmm(r.next.to)}`;
  if (r.state === 'calm') return r.partial ? 'partly read' : 'calm';
  return r.reason || 'replaced';
}
/**
 * A stop in Needs you. A release the watcher flagged stopped the line: it names the release and what rose, from the
 * watch line (`API r9: Lambda errors 3 → 41`). Keeping or rolling it back clears the stop, and so the row.
 */
export function stopSays(b: Board, d: NonNullable<Board['deployStops']>[number]): string {
  if (!d.watch) return `${d.targetName} ${d.env}: deploy ${d.status ?? 'stopped'}, roll back or keep it`;
  const r = (b.releases ?? []).find((x) => x.state === 'problem' && x.targetName === d.targetName && x.env === d.env);
  return r
    ? `${relName(r)}: ${relSays(r)}, roll back or keep it`
    : `${d.targetName} ${d.env}: the watcher stopped the line, roll back or keep it`;
}
/** What the watcher does now, for the header: reading a release (turning), or when it reads next; null with nothing to watch. */
export function watcherSays(rs: BoardRelease[], frame?: number): string | null {
  const reading = rs.find((r) => r.state === 'reading');
  if (reading) return `watcher ${frame == null ? '●' : (SPIN[frame % SPIN.length] ?? '●')} reading ${relName(reading)}`;
  const next = rs
    .filter((r) => r.state !== 'replaced' && r.next)
    .sort((a, b) => (a.next?.to ?? 0) - (b.next?.to ?? 0))[0];
  return next?.next ? `watcher · next ${relName(next)} ${wHrs(next.next.hours)} at ${hhmm(next.next.to)}` : null;
}
const WIN_MARK = (w: BoardRelease['windows'][number]): [string, Style[]] =>
  w.status === 'done'
    ? w.result === 'problem'
      ? ['!', ['red', 'bold']]
      : w.result === 'partial'
        ? ['◐', ['yellow']]
        : ['✓', ['green']]
    : w.status === 'running'
      ? ['●', ['cyan']]
      : w.status === 'skipped'
        ? ['·', ['dim']]
        : ['○', []];

/** The watch line, and with `open` a row per release: its windows, what it reads as, and a problem's numbers. */
export function watchLines(rs: BoardRelease[], W: number, on: boolean, open: boolean): string[] {
  if (!rs.length) return [];
  const live = rs.filter((r) => r.state !== 'replaced');
  const watching = live.filter((r) => r.windows.some((w) => w.status === 'waiting' || w.status === 'running')).length;
  const n = watching || live.length || rs.length;
  const lead = `${watching ? 'Watching' : 'Watched today:'} ${String(n)} ${n === 1 ? 'release' : 'releases'}`;
  const pills = live.map((r) => `${relName(r)} · ${relSays(r, true)}`).join('   ');
  // A problem is in Needs you at the top, so this line does not count it again.
  const head =
    paint(on, `W ${lead}`, 'bold') +
    paint(on, fit(`   ${open ? '' : pills}`, Math.max(0, W - chars(`W ${lead}`).length - 6)), 'dim') +
    paint(on, open ? ' w ▴' : ' w ▾', 'dim');
  const out = [head];
  if (!open) return out;
  const nameW = Math.min(24, Math.max(...rs.map((r) => chars(relName(r)).length)) + 1);
  for (const r of rs) {
    const gone = r.state === 'replaced';
    const dim: Style[] = gone ? ['dim'] : [];
    const marks = r.windows
      .map((w, i) => {
        const [m, st] = WIN_MARK(w);
        return (
          (i ? paint(on, '─', 'dim') : '') +
          paint(on, `${m}${wHrs(w.hours).replace(' ', '')}`, ...(gone ? [] : st), ...dim)
        );
      })
      .join('');
    const markW = r.windows.reduce((t, w, i) => t + (i ? 1 : 0) + 1 + wHrs(w.hours).replace(' ', '').length, 0);
    const says = relSays(r);
    const left = `  ${fit(relName(r), nameW)}${short7(r.sha)}  `;
    const sayW = Math.max(10, W - chars(left).length - markW - 2);
    out.push(
      paint(on, left, ...dim, ...(r.state === 'problem' ? (['bold'] as Style[]) : [])) +
        marks +
        '  ' +
        paint(on, fit(says, sayW), ...(r.state === 'problem' ? (['red'] as Style[]) : dim)),
    );
    const ships = r.ships.map((x) => `${x.code ? `${x.code} ` : ''}${x.title}`).join(', ');
    const sub = `${ships || (r.rollback ? 'a rollback' : '')}${ships || r.rollback ? ' · ' : ''}out ${dayTime(r.at)}`;
    out.push(paint(on, fit(`    ${sub}`, W), 'dim'));
    if (r.state !== 'problem') continue;
    if (r.summary) out.push(paint(on, fit(`    Watcher: ${r.summary}`, W), 'yellow'));
    const kW = Math.min(34, Math.max(...r.checks.map((k) => chars(`${k.source} · ${k.name}`).length)) + 2);
    const nW = Math.min(
      24,
      Math.max(...r.checks.map((k) => chars(`${wNum(k.before, k.unit)} → ${wNum(k.after, k.unit)}`).length)) + 2,
    );
    for (const k of r.checks) {
      const bad = k.status === 'problem';
      const sp = sparkLine(k.series);
      const head = `    ${fit(`${k.source} · ${k.name}`, kW)}${fit(`${wNum(k.before, k.unit)} → ${wNum(k.after, k.unit)}`, nW)}`;
      out.push(
        paint(on, head, ...(bad ? (['red'] as Style[]) : [])) +
          (sp ? paint(on, sp[0], 'dim') + paint(on, '│', 'dim') + paint(on, sp[1], bad ? 'red' : 'green') : ''),
      );
    }
    out.push(paint(on, fit('    Roll back or keep it on the Deploy page.', W), 'dim'));
  }
  return out;
}
const short7 = (sha: string) => sha.slice(0, 7);
const BLOCKS = '▁▂▃▄▅▆▇█';
/** A check's points as block characters, before and after the release, on one scale. */
export function sparkLine(s: { before: number[]; after: number[] } | undefined): [string, string] | null {
  if (!s || s.before.length + s.after.length < 2) return null;
  const all = [...s.before, ...s.after];
  // From zero for counts and times, so a small wobble stays small.
  const lo = Math.min(0, ...all),
    hi = Math.max(...all);
  const b = (v: number) => BLOCKS[hi === lo ? 3 : Math.round(((v - lo) / (hi - lo)) * 7)] ?? '▁';
  return [s.before.map(b).join(''), s.after.map(b).join('')];
}
/** A time today as 14:05, an earlier one as its day too (21 Dec 14:05). */
const dayTime = (t: number) =>
  new Date(t).toDateString() === new Date().toDateString()
    ? hhmm(t)
    : `${new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${hhmm(t)}`;

export function renderBoard(b: Board, o: RenderOpts): string[] {
  const W = Math.max(60, o.width);
  const on = !!o.color;
  const out: string[] = [];
  const rule = paint(on, '─'.repeat(W), 'dim');

  // Header: the repo and the day on the left, whether this is live on the right.
  const flight =
    b.inFlight != null ? ` · ${String(b.inFlight)}${b.maxInFlight ? `/${String(b.maxInFlight)}` : ''} in flight` : '';
  const spend = `$${b.spentToday.toFixed(2)}${b.budget ? ` of $${String(b.budget)}` : ''} today`;
  // The counts are on the groups below (Working, Needs you), so the header does not repeat them.
  const watcher = watcherSays(b.releases ?? [], o.frame);
  const base = `${b.repo} · Auto ${b.auto ? 'on' : 'off'} · ${spend}${flight}`;
  const tail = watcher ? ` · ${watcher}` : '';
  const right = o.source.live ? `live ${hhmm(o.now ?? Date.now())}` : `board off · saved ${hhmm(o.source.at)}`;
  const gap = W - chars(right).length - 1;
  // The watcher in cyan when it fits, so a release being read stands out from the day's numbers.
  const left =
    tail && chars(base + tail).length <= gap
      ? paint(on, base, 'bold') + paint(on, tail, 'cyan', 'bold') + ' '.repeat(gap - chars(base + tail).length)
      : paint(on, fit(base + tail, gap), 'bold');
  out.push(left + ' ' + paint(on, right, o.source.live ? 'green' : 'yellow'));
  if (!o.source.live) out.push(paint(on, fit('Not live: the board is off.', W), 'yellow'));
  if (b.loadError) out.push(paint(on, fit(`GitHub could not be read: ${b.loadError}`, W), 'red'));
  out.push(rule);
  const watch = watchLines(b.releases ?? [], W, on, !!o.watchOpen);

  // Each row: code, title (cut with …), the pipeline, what it says. The pipeline lines up in one column.
  const steps = stepsOf(b);
  // Room for one letter of two characters (GA), so the pipelines line up whichever step is lettered.
  const chainW = steps.length * 2 - 1 + 2;
  const codeW = Math.min(10, Math.max(4, ...b.cards.map((c) => chars(label(c)).length))) + 1;
  const saysW = Math.max(14, Math.min(36, Math.floor(W * 0.3)));
  const titleW = Math.max(8, W - 1 - codeW - 1 - chainW - 2 - saysW);
  const row = (c: BoardCard, g: Group) => {
    const sel = c.number === o.selected;
    const inv: Style[] = sel ? ['inverse'] : [];
    const dim: Style[] = g === 'done' ? ['dim'] : [];
    const lift: Style[] = o.flash?.has(c.number) && !sel ? ['flash', 'bold'] : [];
    const head = paint(on, ' ' + fit(label(c), codeW) + fit(c.title, titleW) + ' ', ...dim, ...inv, ...lift);
    const { marks, states } = chain(b, c, o.frame);
    let plainW = 0;
    const line = marks
      .map((m, i) => {
        const st = states[i] ?? '';
        const joint = i
          ? paint(on, '─', ...(states[i - 1] === 'd' && st ? (['green'] as Style[]) : (['dim'] as Style[])))
          : '';
        const letter = LETTERED.has(st) && g !== 'done' ? (LETTER[steps[i] ?? ''] ?? '') : '';
        plainW += (i ? 1 : 0) + chars(m + letter).length;
        return joint + paint(on, m + letter, ...(MARK_STYLE[st] ?? []));
      })
      .join('');
    const pipe = g === 'inbox' ? ' '.repeat(chainW) : line + ' '.repeat(Math.max(0, chainW - plainW));
    const says = paint(
      on,
      '  ' + fit(saysOf(c, b), saysW).trimEnd(),
      ...(g === 'you' ? (['yellow', 'bold'] as Style[]) : dim),
    );
    return head + pipe + says;
  };

  // An epic's line in the Inbox: its code and title, a bar in the pipeline's column (merged, in flight, to come), the count.
  const epicHead = (d: BoardEpic | null) => {
    if (!d) return paint(on, ` ${fit('', codeW)}No epic`, 'dim');
    const p = epicProgress(d);
    const w = Math.max(6, Math.min(16, chainW));
    const m = p.total ? Math.round((p.merged / p.total) * w) : 0;
    const f = p.flight ? Math.max(1, Math.round((p.flight / p.total) * w)) : 0;
    const bar =
      paint(on, '█'.repeat(m), 'green') +
      paint(on, '█'.repeat(Math.min(f, w - m)), 'cyan') +
      paint(on, '░'.repeat(Math.max(0, w - m - f)), 'dim');
    const count = `${String(p.merged)} of ${String(p.total)} merged${p.flight ? ` · ${String(p.flight)} in flight` : ''}`;
    return (
      paint(on, ' ' + fit(d.code || `#${String(d.number)}`, codeW) + fit(d.title, titleW) + ' ', 'bold') +
      bar +
      ' '.repeat(chainW - w) +
      paint(on, '  ' + fit(count, saysW).trimEnd())
    );
  };
  const groups = grouped(b);
  const rows = (list: BoardCard[], g: Group) => {
    for (const c of list) {
      out.push(row(c, g));
      if (c.number === o.expanded) out.push(...expand(b, c, W, on));
    }
  };
  // Working: one list. What needs you is a band of its own at the top, then what the crew is on.
  const mine = groups.find((x) => x.g === 'you')?.all ?? [];
  const busy = groups.find((x) => x.g === 'work')?.all ?? [];
  const stops = b.deployStops ?? [];
  const needN2 = mine.length + stops.length;
  out.push(paint(on, `Working · ${String(needN2 + busy.length)}`, 'bold'));
  if (!needN2) out.push(paint(on, ' Nothing needs you.', 'green'));
  else {
    out.push(paint(on, ` Needs you · ${String(needN2)}`, 'yellow', 'bold'));
    rows(mine, 'you');
    for (const d of stops) out.push(paint(on, fit(` ! ${stopSays(b, d)}`, W), 'yellow'));
    if (busy.length) out.push(paint(on, ` In progress · ${String(busy.length)}`, 'dim', 'bold'));
  }
  rows(busy, 'work');
  // The release watch under the work: it is watching, not a to-do.
  if (watch.length) out.push('', ...watch);

  for (const x of groups) {
    if (x.g === 'you' || x.g === 'work') continue;
    out.push('');
    out.push(paint(on, `${x.name} · ${String(x.all.length)}`, 'bold'));
    if (x.g === 'done') {
      const names = x.all.slice(0, DONE_SHOWN).map((c) => `${label(c)} ${c.title}`);
      const more = x.all.length - names.length;
      out.push(
        paint(on, ' ✓ ', 'green') +
          paint(on, fit(`${names.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`, W - 3).trimEnd(), 'dim'),
      );
      continue;
    }
    if (x.g === 'inbox') {
      const parts = inboxGroups(b, x.all);
      const byEpic = parts.some((p) => p.epic);
      for (const p of parts) {
        if (byEpic) out.push(epicHead(p.epic));
        rows(p.shown, x.g);
        if (byEpic && p.cards.length > p.shown.length)
          out.push(
            paint(
              on,
              ` ${' '.repeat(codeW)}+ ${String(p.cards.length - p.shown.length)} more in ${p.epic ? p.epic.code || p.epic.title : 'no epic'}`,
              'dim',
            ),
          );
      }
      if (!byEpic && x.all.length > x.shown.length)
        out.push(paint(on, `  and ${String(x.all.length - x.shown.length)} more`, 'dim'));
      continue;
    }
    rows(x.shown, x.g);
    if (x.all.length > x.shown.length)
      out.push(paint(on, `  and ${String(x.all.length - x.shown.length)} more`, 'dim'));
  }
  if (o.legend === false) return out.map((l) => l.trimEnd());
  out.push(rule);

  const gated = steps.some((n) => GATES.has(n));
  out.push(
    paint(
      on,
      fit(
        `✓ done  ● now  ✕ failed  ! yours  ‖ held · ○ an agent  □ a gate ($0)  ◇ you${gated ? ' · GA, GB: the gates' : ''}`,
        W,
      ),
      'dim',
    ),
  );
  return out.map((l) => l.trimEnd());
}

/** The one line for Claude Code's status line. */
export function statusLine(b: Board | null, color = true): string {
  if (!b) return paint(color, 'factory: board off', 'dim');
  const running = b.cards.filter((c) => c.working).length;
  const need = needs(b).length;
  const inbox = b.cards.filter((c) => c.column === 'Inbox').length;
  const parts = [
    paint(color, `${String(running)} running`, running ? 'cyan' : 'dim'),
    paint(
      color,
      `${String(need)} ${need === 1 ? 'needs' : 'need'} you`,
      need ? 'yellow' : 'dim',
      ...(need ? (['bold'] as Style[]) : []),
    ),
    paint(color, `${String(inbox)} in inbox`, 'dim'),
  ];
  return `factory: ${parts.join(' · ')}${b.auto ? '' : paint(color, ' · Auto off', 'dim')}`;
}

/** A stop's questions with their options, lettered as an answer names them ("1a 2b"). */
function stopLines(w: NonNullable<BoardCard['waiting']>): string[] {
  if (w.lines?.length) return w.lines;
  return (w.questions ?? []).flatMap((q, i) => [
    `${String(i + 1)}. ${q.text}`,
    ...(q.options ?? []).map(
      (opt, j) => `   ${String.fromCharCode(97 + j)}) ${opt}${q.recommended === j ? ' (recommended)' : ''}`,
    ),
  ]);
}

/** What /api/card adds to the board's card. */
export interface CardDetail extends BoardCard {
  spec?: string;
  branch?: string;
  proposal?: string;
  epic?: { code: string; title: string } | null;
  priority?: string;
  checks?: { name: string; status: string }[];
  diff?: { added: number; removed: number; files: number } | null;
  tasks?: { done: boolean; text: string }[];
  qa?: { id: string; text: string; check?: string; done: boolean }[];
  cost?: number;
  /** Each agent's session on the card, to take over in Claude Code (src/takeover.ts). */
  takeOver?: { agent: string; command: string; blocked: 'running' | 'gone' | null }[];
}
export interface LogLine {
  at?: number;
  kind: string;
  agent?: string;
  text: string;
  about?: string;
}

/** One card, opened: what the board's side panel shows, as lines of at most `width` columns. */
export function renderCard(c: CardDetail, log: LogLine[], o: { width: number; color?: boolean }): string[] {
  const W = Math.max(60, o.width);
  const on = !!o.color;
  const out: string[] = [];
  const add = (s: string, ...st: Style[]) => out.push(paint(on, fit(s, W).trimEnd(), ...st));
  const right = `#${String(c.number)} · ${c.column}`;
  out.push(
    paint(on, fit(`${label(c)} ${c.title}`, W - chars(right).length - 1), 'bold') + ' ' + paint(on, right, 'dim'),
  );
  const about = [
    c.epic ? `Epic ${c.epic.code} ${c.epic.title}` : '',
    c.priority ?? '',
    c.branch ? `branch ${c.branch}` : '',
    c.spec ? `spec ${c.spec}` : '',
    c.cost ? `$${c.cost.toFixed(2)}` : '',
  ].filter(Boolean);
  for (const l of wrap(about.join(' · '), W, 3)) add(l, 'dim');
  out.push(paint(on, '─'.repeat(W), 'dim'));

  if (c.working) add(`● ${c.agent ?? 'An agent'} is working on it`, 'cyan');
  else if (c.queued) add(`○ Queued for the ${c.agent ?? 'next agent'}`, 'cyan');
  else add('No agent on it', 'dim');
  if (c.waiting) {
    add(`! Waiting on you: ${c.waiting.title}`, 'yellow', 'bold');
    for (const l of stopLines(c.waiting)) {
      const pad = `  ${/^ */.exec(l)?.[0] ?? ''}`;
      for (const w of wrap(l, W - pad.length, 6)) out.push(pad + w);
    }
  }
  if (c.error) add(`✗ Stopped: ${c.error}`, 'red');
  if (c.paused) add('‖ Paused', 'yellow');
  if (c.proposal) {
    out.push('');
    out.push(...wrap(c.proposal, W, 4));
  }

  const pr = [
    c.pr ? `PR #${String(c.pr)}` : 'No PR yet',
    c.ci ? `CI ${c.ci === 'failing' ? 'red' : c.ci}` : '',
    c.conflicting ? 'conflicts with the base' : '',
    c.diff ? `${String(c.diff.files)} files +${String(c.diff.added)} −${String(c.diff.removed)}` : '',
    c.ready ? 'ready to merge' : '',
  ].filter(Boolean);
  out.push('');
  add(pr.join(' · '), c.ci === 'failing' || c.conflicting ? 'red' : 'bold');
  for (const x of (c.checks ?? []).filter((k) => /fail|error|cancel/i.test(k.status))) add(`  ✗ ${x.name}`, 'red');

  const list = (title: string, items: { done: boolean; text: string }[]) => {
    if (!items.length) return;
    out.push('');
    add(`${title} ${String(items.filter((x) => x.done).length)}/${String(items.length)}`, 'bold');
    for (const x of items) add(`  ${x.done ? '✓' : '○'} ${x.text}`, ...(x.done ? (['dim'] as Style[]) : []));
  };
  list('Tasks', c.tasks ?? []);
  list(
    'QA',
    (c.qa ?? []).map((q) => ({ done: q.done, text: `${q.id} ${q.text}${q.check ? ` (${q.check})` : ''}` })),
  );

  const recent = log.filter((e) => e.kind !== 'progress').slice(-8);
  if (recent.length) {
    out.push('');
    add('Log', 'bold');
    for (const e of recent) {
      const t = (e.about || e.text).split('\n')[0] ?? '';
      add(
        `  ${e.at ? hhmm(e.at) : '     '} ${fit(e.agent ?? '', 8)} ${t}`,
        ...(e.kind === 'error' ? (['red'] as Style[]) : []),
      );
    }
  }
  return out;
}

// ---------- reading it ----------
const readJson = (f: string): Record<string, unknown> => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};
const str = (x: unknown) => (typeof x === 'string' ? x : '');
/** The board's port, as the server picks it: FACTORY_PORT, else factory.json's `port`, else 4400. */
export function portOf(dir: string): number {
  return Number(process.env.FACTORY_PORT) || Number(readJson(path.join(dir, 'factory.json')).port) || 4400;
}

/** The board from the state file the server keeps, for when it is off: the cards it took, no Inbox (that is GitHub's). */
export function boardFromState(dir: string): { board: Board; at: number } | null {
  const f = path.join(dir, '.factory', 'state.json');
  if (!fs.existsSync(f)) return null;
  const s = readJson(f) as {
    cards?: Record<string, Record<string, unknown>>;
    auto?: boolean;
    spend?: Record<string, number>;
  };
  const day = new Date().toISOString().slice(0, 10);
  const config = readJson(path.join(dir, 'factory.json'));
  const gated = !!config.gate;
  const cards = Object.values(s.cards ?? {}).map((c): BoardCard => {
    const stage = String(c.stage);
    return {
      number: Number(c.number),
      title: str(c.title),
      code: str(c.code),
      url: str(c.url),
      column: stageColumn(stage, gated),
      agent: null,
      working: false, // nothing runs while the board is off
      queued: false,
      waiting: (c.waiting as BoardCard['waiting']) ?? null,
      paused: !!c.paused,
      error: (c.error as string | null) ?? null,
      pr: (c.pr as number | undefined) ?? null,
      ci: (c.ci as string | undefined) ?? null,
      ready: stage === 'merge' && c.ci === 'passing' && !c.conflicting,
      conflicting: !!c.conflicting,
      doneAt: Number(c.doneAt ?? 0),
      gate: (c.gate as BoardCard['gate']) ?? null,
      heldBy: (c.heldBy as number[] | undefined) ?? [],
    };
  });
  const repo = str(config.repo) || path.basename(dir);
  return {
    board: {
      repo,
      auto: !!s.auto,
      spentToday: s.spend?.[day] ?? 0,
      budget: null,
      columns: gated ? GATE_COLUMNS : COLUMNS,
      cards,
    },
    at: fs.statSync(f).mtimeMs,
  };
}

export async function fetchBoard(port: number, ms = 1500): Promise<Board | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${String(port)}/api/board`, { signal: AbortSignal.timeout(ms) });
    return r.ok ? ((await r.json()) as Board) : null;
  } catch {
    return null;
  }
}

export async function readBoard(dir: string, port: number): Promise<{ board: Board; source: Source } | null> {
  const live = await fetchBoard(port);
  if (live) return { board: live, source: { live: true, at: Date.now() } };
  const saved = boardFromState(dir);
  return saved && { board: saved.board, source: { live: false, at: saved.at } };
}

// ---------- the commands ----------
interface Cli {
  out: string[];
  err: string[];
  code: number;
}
function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
const useColor = (args: string[]) => !args.includes('--no-color') && !process.env.NO_COLOR && process.stdout.isTTY;

/** `factory board [--watch] [--port <n>] [--width <n>] [--no-color]` */
export async function boardCli(args: string[], dir: string): Promise<Cli> {
  const port = Number(flag(args, '--port')) || portOf(dir);
  if (args.includes('--watch')) {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      return {
        out: [],
        err: ['factory board --watch needs a terminal. Without --watch it prints the board once.'],
        code: 2,
      };
    await watch(dir, port, useColor(args));
    return { out: [], err: [], code: 0 };
  }
  const r = await readBoard(dir, port);
  if (!r)
    return {
      out: [],
      err: [
        `No board on port ${String(port)} and no .factory/state.json here. Start it with \`factory\`, or run this in its repo.`,
      ],
      code: 1,
    };
  const width = Number(flag(args, '--width')) || process.stdout.columns || 100;
  return { out: renderBoard(r.board, { width, color: useColor(args), source: r.source }), err: [], code: 0 };
}

/** `factory statusline`: Claude Code passes the session as JSON on stdin; its folder says which repo's board to read. */
export async function statusLineCli(stdin: string): Promise<string> {
  let dir = process.cwd();
  try {
    const s = JSON.parse(stdin) as { workspace?: { current_dir?: string }; cwd?: string };
    dir = s.workspace?.current_dir || s.cwd || dir;
  } catch {
    // run by hand: the current folder
  }
  // A repo without the factory gets no line at all, so the status line stays quiet there.
  if (!fs.existsSync(path.join(dir, 'factory.json'))) return '';
  return statusLine(await fetchBoard(portOf(dir), 800), !process.env.NO_COLOR);
}

// ---------- keys, help and commands (the live view's footer, ? and :) ----------
export interface Key {
  key: string;
  word: string;
}
export interface KeyCtx {
  /** The board answers, so a stop can be answered and checks rerun. */
  live: boolean;
  /** A card is open in full. */
  opened: boolean;
  /** The release watch has releases, so w does something. */
  releases?: boolean;
  /** factory.json `commands`: each is a command in the : list. */
  commands?: OwnerCmd[];
}
// eslint-disable-next-line no-control-regex -- the colour codes paint() writes
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const vis = (s: string) => chars(strip(s)).length;

const inFlight = (c: BoardCard) => c.column !== 'Inbox' && c.column !== 'Done';
/** s: start a card from the Inbox, or carry on one that is paused or stopped on an error. */
export const canStart = (c: BoardCard) => c.column === 'Inbox' || c.paused || !!c.error;
/** p: pause a card the crew has, keeping its work. */
export const canPause = (c: BoardCard) => inFlight(c) && !c.paused;
/** m and t: talk to the card's agent, or take its session over in Claude Code. */
export const hasAgent = (c: BoardCard) => inFlight(c);

/** The footer's keys: only what the selected row can use, then : and ?. Everything else is in the help. */
export function rowKeys(c: BoardCard | null | undefined, x: KeyCtx): Key[] {
  const k: Key[] = [];
  if (x.opened) k.push({ key: 'esc', word: 'back' }, { key: '↑↓', word: 'next card' });
  if (c?.waiting && x.live) k.push({ key: 'a', word: 'answer' });
  if (c && canRerun(c) && x.live) k.push({ key: 'r', word: 'rerun failed' });
  if (c && x.live && canStart(c)) k.push({ key: 's', word: c.column === 'Inbox' ? 'start' : 'continue' });
  // A card that waits for you shows its answer only; m, p and t are still in : and ?.
  const crew = !!c && x.live && !c.waiting;
  if (crew && hasAgent(c)) k.push({ key: 'm', word: 'message' });
  if (crew && canPause(c)) k.push({ key: 'p', word: 'pause' });
  if (crew && hasAgent(c)) k.push({ key: 't', word: 'take over' });
  if (c && !x.opened) k.push({ key: '⏎', word: 'open' });
  if (c) k.push({ key: 'o', word: c.pr ? 'PR' : 'issue' });
  k.push({ key: ':', word: 'commands' }, { key: '?', word: 'help' });
  return k;
}
/** Keys on one line: the key bold in cyan, its word dim. Too wide, it drops from the middle and keeps : and ?. */
export function keyLine(keys: Key[], W: number, on: boolean): string {
  const ks = [...keys];
  const w = () => ks.reduce((n, k, i) => n + (i ? 2 : 0) + chars(`${k.key} ${k.word}`).length, 0);
  while (ks.length > 2 && w() > W) ks.splice(ks.length - 3, 1);
  return ks.map((k) => `${paint(on, k.key, 'bold', 'cyan')} ${paint(on, k.word, 'dim')}`).join('  ');
}

/** Lines in a frame with rounded corners, `w` wide; the title sits in the top edge. */
export function boxed(title: string, body: string[], w: number, on: boolean): string[] {
  const inner = w - 4;
  const edge = (s: string) => paint(on, s, 'cyan');
  const top = edge('╭─ ') + paint(on, title, 'bold') + edge(` ${'─'.repeat(Math.max(0, w - vis(title) - 5))}╮`);
  const mid = body.map((l) => {
    const t = vis(l) > inner ? fit(strip(l), inner) : l + ' '.repeat(inner - vis(l));
    return `${edge('│')} ${t} ${edge('│')}`;
  });
  return [top, ...mid, edge(`╰${'─'.repeat(Math.max(0, w - 2))}╯`)];
}
/** A box over the screen, centred, from line `top`: the board behind it dims, so the box is what you read. */
export function overlay(bg: string[], box: string[], W: number, top: number, on: boolean): string[] {
  const out = bg.map((l) => (on ? paint(on, strip(l), 'dim') : l));
  const bw = Math.max(0, ...box.map(vis));
  const left = Math.max(0, Math.floor((W - bw) / 2));
  box.forEach((l, i) => {
    const r = top + i;
    const plain = chars(strip(bg[r] ?? ''));
    const before = fit(plain.slice(0, left).join(''), left);
    const after = plain.slice(left + bw).join('');
    out[r] = (paint(on, before, 'dim') + l + paint(on, after, 'dim')).trimEnd();
  });
  return out;
}

const HELP: { title: string; keys: [string, string][] }[] = [
  {
    title: 'Move',
    keys: [
      ['↑ ↓', 'select a row'],
      ['⏎', 'open the card'],
      ['space', 'peek in place'],
      ['esc', 'back, close'],
      ['q', 'quit'],
    ],
  },
  {
    title: 'This row',
    keys: [
      ['a', 'answer its stop'],
      ['s', 'start or continue'],
      ['p', 'pause, work kept'],
      ['m', 'message the agent'],
      ['t', 'take over in Claude'],
      ['o', 'its PR, else its issue'],
      ['r', 'rerun failed checks'],
    ],
  },
  {
    title: 'Board',
    keys: [
      [':', 'commands'],
      ['A', 'Auto on or off'],
      [',', 'settings'],
      ['d', 'deploy, CI on main'],
      ['w', 'release watch'],
      ['b', 'web board'],
      ['?', 'this help'],
    ],
  },
];
/** The ? help, `W` the box's width: every key by what it acts on, then what the marks mean. Three columns from 78. */
export function helpLines(W: number, on: boolean, gated = false): string[] {
  const wide = W >= 78; // the box on an 80-column terminal
  const head = (t: string) => paint(on, t, 'bold', 'yellow');
  const key = (k: string, word: string, kw: number) => paint(on, k.padEnd(kw), 'bold', 'cyan') + word;
  const out: string[] = [''];
  if (wide) {
    const cols = HELP.map((g) => [head(g.title), ...g.keys.map(([k, wd]) => key(k, wd, 7))]);
    const widths = [22, 32];
    const n = Math.max(...cols.map((c) => c.length));
    for (let i = 0; i < n; i++)
      out.push(
        cols
          .map((c, j) => {
            const cell = c[i] ?? '';
            const cw = widths[j];
            return cw ? cell + ' '.repeat(Math.max(0, cw - vis(cell))) : cell;
          })
          .join('')
          .trimEnd(),
      );
  } else
    for (const g of HELP) {
      out.push(head(g.title), ...g.keys.map(([k, wd]) => key(k, wd, 7)), '');
    }
  if (wide) out.push('');
  out.push(
    head('Marks'),
    `${paint(on, '✓', 'green')} done  ${paint(on, '●', 'cyan')} now  ${paint(on, '✕', 'red')} failed  ${paint(on, '!', 'red')} yours  ‖ held`,
    "○ an agent's step  □ a gate ($0)  ◇ yours",
    paint(on, `The letter after a mark names the step: P B ${gated ? 'GA ' : ''}R V ${gated ? 'GB ' : ''}M`, 'dim'),
    '',
  );
  return out;
}

export interface Command {
  id: string;
  name: string;
  key?: string;
}
/** What : offers, by name, so nothing needs remembering; the key is shown for next time. */
export const COMMANDS: Command[] = [
  { id: 'answer', name: 'Answer the stop', key: 'a' },
  { id: 'open', name: 'Open the card', key: '⏎' },
  { id: 'peek', name: 'Peek at the row', key: 'space' },
  { id: 'pr', name: 'Open the PR on GitHub', key: 'o' },
  { id: 'issue', name: 'Open the issue on GitHub' },
  { id: 'rerun', name: 'Rerun the failed checks', key: 'r' },
  { id: 'start', name: 'Start or continue the card', key: 's' },
  { id: 'pause', name: 'Pause the card', key: 'p' },
  { id: 'message', name: 'Message the agent', key: 'm' },
  { id: 'interrupt', name: 'Interrupt and tell the agent' },
  { id: 'takeover', name: 'Take over in Claude Code', key: 't' },
  { id: 'auto', name: 'Auto on or off', key: 'A' },
  { id: 'settings', name: 'Settings: models, effort, budgets', key: ',' },
  { id: 'deploy', name: 'Deploy: what ships where', key: 'd' },
  { id: 'ci', name: 'Run CI on main' },
  { id: 'watch', name: 'Release watch', key: 'w' },
  { id: 'web', name: 'Open the web board', key: 'b' },
  { id: 'refresh', name: 'Read the board again' },
  { id: 'help', name: 'Keys and marks', key: '?' },
  { id: 'quit', name: 'Quit', key: 'q' },
];
/** The commands the selected row and the board allow now. */
export function commandsFor(c: BoardCard | null | undefined, x: KeyCtx): Command[] {
  const ok: Record<string, boolean> = {
    answer: !!c?.waiting && x.live,
    open: !!c && !x.opened,
    peek: !!c && !x.opened,
    pr: !!c?.pr,
    issue: !!c?.url,
    rerun: !!c && canRerun(c) && x.live,
    start: !!c && canStart(c) && x.live,
    pause: !!c && canPause(c) && x.live,
    message: !!c && hasAgent(c) && x.live,
    interrupt: !!c && hasAgent(c) && x.live,
    takeover: !!c && hasAgent(c) && x.live,
    auto: x.live,
    settings: x.live,
    deploy: x.live,
    ci: x.live,
    watch: !!x.releases && !x.opened,
  };
  // The owner's own commands by name, so `:plan` finds a Terraform plan.
  const own = (x.commands ?? []).map((m) => ({ id: `cmd:${m.name}`, name: `${m.name} · ${m.about ?? m.run}` }));
  return [...COMMANDS.filter((m) => ok[m.id] ?? true), ...own];
}
/** Filter by what was typed: the name starts with it, then a word does, then it is inside, then its letters in order. */
export function matchCommands(list: Command[], q: string): Command[] {
  const t = q.trim().toLowerCase();
  if (!t) return list;
  const score = (name: string) => {
    const n = name.toLowerCase();
    if (n.startsWith(t)) return 0;
    if (n.split(/\s+/).some((w) => w.startsWith(t))) return 1;
    if (n.includes(t)) return 2;
    let i = 0;
    for (const ch of n) if (ch === t[i]) i++;
    return i === t.length ? 3 : -1;
  };
  return list
    .map((m, i) => ({ m, s: score(m.name), i }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.m);
}
/** The : box's body: what was typed, then the matches, the chosen one lit. */
export function paletteLines(q: string, matches: Command[], at: number, w: number, on: boolean): string[] {
  const inner = w - 4;
  const out = [paint(on, `: ${q}`, 'bold') + paint(on, ' ', 'inverse'), ''];
  if (!matches.length) out.push(paint(on, 'Nothing matches.', 'dim'));
  matches.forEach((m, i) => {
    const k = m.key ?? '';
    const name = fit(`${i === at ? '▸' : ' '} ${m.name}`, inner - k.length - 1);
    out.push(i === at ? paint(on, `${name} ${k}`, 'inverse', 'cyan') : `${name} ${paint(on, k, 'dim')}`);
  });
  return out;
}

// ---------- settings (, or :settings): this machine's crew and limits, saved to factory.local.json ----------
/** What GET /api/settings gives the terminal: each agent's model, effort and cards at once, and the three limits. */
export interface SettingsView {
  crew: { name: string; model: string; effort: string; limit: number }[];
  maxInFlight: number | null;
  dailyBudgetUsd: number | null;
  cardBudgetUsd: number | null;
}
/** The models to pick from: a pinned version, or the newest one Claude Code knows. */
export const MODELS: [string, string][] = [
  ['claude-opus-5-6', 'Opus 5.6'],
  ['claude-opus-5-5', 'Opus 5.5'],
  ['opus', 'Opus, newest'],
  ['claude-sonnet-5-6', 'Sonnet 5.6'],
  ['sonnet', 'Sonnet, newest'],
  ['haiku', 'Haiku, newest'],
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const LIMIT_CHOICES: Record<string, (number | null)[]> = {
  maxInFlight: [null, 1, 2, 3, 4, 5, 6, 8, 10],
  dailyBudgetUsd: [null, 5, 10, 20, 30, 50, 100],
  cardBudgetUsd: [null, 1, 2, 5, 10, 20],
};
const LIMIT_NAME: Record<string, string> = {
  maxInFlight: 'Cards in flight',
  dailyBudgetUsd: 'Daily budget',
  cardBudgetUsd: 'Card budget',
};
export interface SettingsState {
  view: SettingsView;
  /** Changes not saved yet: `crew.builder.model`, `maxInFlight`, … */
  draft: Record<string, unknown>;
  /** The row (each agent, then each limit) and, on an agent, the column: 0 model, 1 effort, 2 cards at once. */
  row: number;
  col: number;
  /** What the draft does to a story's cost (POST /api/estimate), when the crew changed. */
  estimate?: string;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const modelName = (m: string) => MODELS.find(([id]) => id === m)?.[1] ?? m;
const shown = (v: unknown) => (typeof v === 'number' || typeof v === 'string' ? String(v) : '');
const money = (v: unknown) => (v == null ? 'none' : `$${shown(v)}`);
/** The value a setting has with the draft on top. */
export function settingValue(st: SettingsState, key: string): unknown {
  if (key in st.draft) return st.draft[key];
  const [head, agent, field] = key.split('.');
  if (head === 'crew') return st.view.crew.find((a) => a.name === agent)?.[field as 'model' | 'effort' | 'limit'];
  return st.view[key as keyof Omit<SettingsView, 'crew'>];
}
/** The key the cursor is on. */
export function settingKey(st: SettingsState): string {
  const a = st.view.crew[st.row];
  if (a) return `crew.${a.name}.${['model', 'effort', 'limit'][st.col] ?? 'model'}`;
  return Object.keys(LIMIT_CHOICES)[st.row - st.view.crew.length] ?? 'maxInFlight';
}
/** ← or →: the next choice for the setting under the cursor, kept in the draft (back to the saved one, it leaves it). */
export function stepSetting(st: SettingsState, d: 1 | -1): SettingsState {
  const key = settingKey(st);
  const field = key.split('.')[2];
  const list: unknown[] =
    field === 'model'
      ? MODELS.map(([id]) => id)
      : field === 'effort'
        ? EFFORTS
        : field === 'limit'
          ? [1, 2, 3, 4]
          : (LIMIT_CHOICES[key] ?? []);
  const now = settingValue(st, key);
  // A saved value the choices lack ($25, a pinned Sonnet 5.5) joins them where it belongs, so a step moves from it.
  if (!list.includes(now)) {
    const at = typeof now === 'number' ? list.findIndex((x) => typeof x === 'number' && x > now) : 0;
    list.splice(at < 0 ? list.length : at, 0, now);
  }
  const i = list.indexOf(now);
  const next = list[(i + d + list.length) % list.length];
  const same = settingValue({ ...st, draft: {} }, key) === next;
  const draft = Object.fromEntries(Object.entries({ ...st.draft, [key]: next }).filter(([k]) => !(same && k === key)));
  return { ...st, draft, estimate: undefined };
}
/** The change POST /api/settings takes: `crew` by agent, the limits as they are. */
export function settingsChange(draft: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const crew: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(draft)) {
    const [head, agent = '', field = ''] = k.split('.');
    if (head === 'crew') (crew[agent] ??= {})[field] = v;
    else out[k] = v;
  }
  if (Object.keys(crew).length) out.crew = crew;
  return out;
}
/** The Settings box's body: the crew as a grid, then the limits; the cursor's value between ‹ ›, a changed one in yellow. */
export function settingsLines(st: SettingsState, w: number, on: boolean): string[] {
  const inner = w - 4;
  const cell = (key: string, text: string, width: number, here: boolean) => {
    const styles: Style[] = here ? ['inverse', 'cyan'] : key in st.draft ? ['yellow', 'bold'] : [];
    return paint(on, fit(here ? `‹ ${text} ›` : `  ${text}`, width), ...styles);
  };
  const out = [
    '',
    paint(on, `${fit('Crew', 16)}${fit('  Model', 18)}${fit('  Effort', 12)}  Cards at once`, 'bold', 'yellow'),
  ];
  st.view.crew.forEach((a, r) => {
    const v = (f: string) => shown(settingValue(st, `crew.${a.name}.${f}`));
    const here = (c: number) => st.row === r && st.col === c;
    out.push(
      fit(cap(a.name), 16) +
        cell(`crew.${a.name}.model`, modelName(v('model')), 18, here(0)) +
        cell(`crew.${a.name}.effort`, v('effort'), 12, here(1)) +
        cell(`crew.${a.name}.limit`, v('limit'), 10, here(2)),
    );
  });
  out.push('', paint(on, 'Limits', 'bold', 'yellow'));
  Object.keys(LIMIT_CHOICES).forEach((k, i) => {
    const v = settingValue(st, k);
    const text = k === 'maxInFlight' ? (v == null ? 'no cap' : shown(v)) : money(v);
    out.push(fit(LIMIT_NAME[k] ?? k, 16) + cell(k, text, 18, st.row === st.view.crew.length + i));
  });
  out.push('');
  if (st.estimate) out.push(paint(on, fit(st.estimate, inner), 'yellow'));
  const n = Object.keys(st.draft).length;
  out.push(
    paint(
      on,
      n
        ? `${n === 1 ? '1 change' : `${String(n)} changes`} not saved: s saves ${n === 1 ? 'it' : 'them'} to factory.local.json.`
        : 'Saved in factory.local.json, for this machine only.',
      'dim',
    ),
    paint(on, 'Commands, branch and high impact are in factory.json: e opens it.', 'dim'),
  );
  return out;
}

// ---------- deploy (d or :deploy): CI on main, what ships where, and the owner's own commands ----------
/** One environment as GET /api/deploy gives it: the parts the terminal shows. */
export interface DeployEnv {
  name: string;
  sha: string | null;
  at: number | null;
  next: string;
  source: string;
  pending: { sha: string; pr: number | null; code: string; title: string; subject: string }[] | null;
  migrations: string[];
  running: { id: string } | null;
  failed: { id: string; reason?: string } | null;
  kept: string;
  rollback: { live: string; from: string; to: string } | null;
  lineStop: unknown;
}
export interface DeployTarget {
  id: string;
  name: string;
  envs: DeployEnv[];
  busy: boolean;
  afterNote: string;
}
export interface DeployView {
  base: string;
  targets: DeployTarget[];
}
/** GET /api/ci-main: CI on the base branch's head (src/mainci.ts). */
export interface MainCiView {
  base: string;
  sha: string;
  state: 'passing' | 'failing' | 'pending' | 'none' | 'incomplete';
  checks: { name: string; status: string }[];
  missing?: string[];
  running: boolean;
  via: 'local' | 'workflow' | null;
  error?: string;
}
/** factory.json `commands`: the owner's own, such as a Terraform plan, run in this terminal. */
export interface OwnerCmd {
  name: string;
  run: string;
  about?: string;
  confirm?: string;
}
export type DeployRow = { kind: 'env'; t: number; e: number } | { kind: 'cmd'; i: number };
export type DeployAct =
  | { kind: 'deploy'; target: string; env: string; sha: string }
  | { kind: 'rollback'; target: string; env: string; live: string }
  | { kind: 'cmd'; i: number };
export interface DeployState {
  view: DeployView | null;
  ci: MainCiView | null;
  commands: OwnerCmd[];
  row: number;
  /** Why the screen has nothing to show: the board is off, or its reads did not answer. */
  unread?: string;
  /** The y/N box over the screen; y does `act`. */
  confirm?: { title: string; lines: string[]; act: DeployAct } | null;
}

/** The rows ↑↓ moves through: each environment, then each command. */
export function deployRows(st: DeployState): DeployRow[] {
  const envs = (st.view?.targets ?? []).flatMap((t, ti) => t.envs.map((_, e) => ({ kind: 'env' as const, t: ti, e })));
  return [...envs, ...st.commands.map((_, i) => ({ kind: 'cmd' as const, i }))];
}
const at7 = (sha: string | null | undefined) => (sha ?? '').slice(0, 7);

/** CI on main in one line: whether the commit a deploy ships passed, and what c does about it. */
export function ciSays(ci: MainCiView | null, frame = 0): { text: string; style: Style } {
  if (!ci) return { text: 'CI on main: reading…', style: 'dim' };
  if (ci.error) return { text: `CI on ${ci.base}: ${ci.error}`, style: 'yellow' };
  const at = at7(ci.sha);
  if (ci.running || ci.state === 'pending')
    return { text: `${SPIN[frame % SPIN.length] ?? '●'} CI running on ${ci.base} ${at}`, style: 'cyan' };
  if (ci.state === 'passing') return { text: `✓ CI passed on ${ci.base} ${at}`, style: 'green' };
  const run = ci.via ? ' · c runs it' : ' · nothing runs CI here: set localCi or handoff.ci';
  if (ci.state === 'incomplete')
    return { text: `◐ CI on ${ci.base} ${at}: ${(ci.missing ?? []).join(', ')} never reported${run}`, style: 'yellow' };
  if (ci.state === 'failing') {
    const bad = ci.checks.filter((k) => !['SUCCESS', 'NEUTRAL', 'SKIPPED', 'PENDING'].includes(k.status));
    return { text: `✗ CI failed on ${ci.base} ${at}: ${bad.map((k) => k.name).join(', ')}${run}`, style: 'red' };
  }
  return { text: `○ No CI on ${ci.base} ${at} yet${run}`, style: 'yellow' };
}

/** Whether c can run CI on main now: something runs it, and it is not running or passed already. */
export const canRunCi = (ci: MainCiView | null) =>
  !!ci?.via && !ci.running && ci.state !== 'passing' && ci.state !== 'pending';

/** What one environment says: live version, what waits, a running or failed deploy. */
function envSays(e: DeployEnv): string {
  if (e.running) return `deploying ${e.next}…`;
  if (e.failed) return `last deploy failed${e.failed.reason ? `: ${e.failed.reason}` : ''}`;
  const waits = e.pending?.length ?? 0;
  const live = e.sha ? `${at7(e.sha)} since ${e.at ? dayTime(e.at) : '?'}` : 'not deployed by Factory yet';
  return `${live} · ${waits ? `${String(waits)} to ship` : e.sha ? 'up to date' : `${e.next} to ship`}`;
}

/** The Deploy screen: CI on main first, each target's environments (the chosen one opened), then the commands. */
export function deployLines(st: DeployState, W: number, on: boolean, frame = 0): string[] {
  const rows = deployRows(st);
  const here = rows[st.row];
  const ci = !st.ci && st.unread ? { text: 'CI on main: not read', style: 'dim' as Style } : ciSays(st.ci, frame);
  const out = [
    paint(on, fit(`Deploy · ${st.view?.base ?? st.ci?.base ?? ''}`, W), 'bold'),
    paint(on, fit(ci.text, W), ci.style),
    '',
  ];
  if (!st.view) out.push(paint(on, st.unread ?? 'Reading the deploy targets…', st.unread ? 'yellow' : 'dim'));
  else if (!st.view.targets.length)
    out.push(paint(on, 'No deploy targets: add one on the web board’s Deploy page.', 'dim'));
  st.view?.targets.forEach((t, ti) => {
    out.push(paint(on, fit(t.name, W), 'bold', 'yellow'));
    t.envs.forEach((e, ei) => {
      const lit = here?.kind === 'env' && here.t === ti && here.e === ei;
      const mark = e.failed || e.lineStop ? '!' : e.running ? (SPIN[frame % SPIN.length] ?? '●') : ' ';
      const line = `${lit ? '▸' : ' '}${mark} ${fit(e.name, 12)} ${envSays(e)}`;
      out.push(
        lit
          ? paint(on, fit(line, W), 'inverse', 'cyan')
          : e.failed || e.lineStop
            ? paint(on, fit(line, W), 'red')
            : fit(line, W),
      );
      if (!lit) return;
      for (const s of (e.pending ?? []).slice(0, 6))
        out.push(fit(`     ${s.code || (s.pr ? `PR ${String(s.pr)}` : at7(s.sha))}  ${s.title || s.subject}`, W));
      if ((e.pending?.length ?? 0) > 6)
        out.push(paint(on, fit(`     and ${String((e.pending?.length ?? 0) - 6)} more`, W), 'dim'));
      if (e.migrations.length)
        out.push(paint(on, fit(`     Changes the database: ${e.migrations.join(', ')}`, W), 'red'));
      if (e.kept) out.push(paint(on, fit(`     ${e.kept}`, W), 'dim'));
      if (t.afterNote) out.push(paint(on, fit(`     ${t.afterNote}`, W), 'yellow'));
    });
    out.push('');
  });
  if (st.commands.length) {
    out.push(paint(on, 'Commands', 'bold', 'yellow'));
    st.commands.forEach((c, i) => {
      const lit = here?.kind === 'cmd' && here.i === i;
      const line = `${lit ? '▸' : ' '}  ${fit(c.name, 12)} ${c.about ?? c.run}`;
      out.push(lit ? paint(on, fit(line, W), 'inverse', 'cyan') : fit(line, W));
    });
  }
  return out;
}

/** The keys the Deploy screen's chosen row allows. */
export function deployKeys(st: DeployState): Key[] {
  const here = deployRows(st)[st.row];
  const e = here?.kind === 'env' ? st.view?.targets[here.t]?.envs[here.e] : undefined;
  const keys: Key[] = [{ key: '↑↓', word: 'row' }];
  if (here?.kind === 'cmd') keys.push({ key: '⏎', word: 'run' });
  if (e && !e.running && e.source && e.source !== e.sha) keys.push({ key: '⏎', word: `deploy ${e.next}` });
  if (e?.rollback && !e.running) keys.push({ key: 'r', word: `roll back to ${at7(e.rollback.to)}` });
  if (e?.lineStop) keys.push({ key: 'K', word: 'keep it' });
  if (canRunCi(st.ci)) keys.push({ key: 'c', word: 'run CI' });
  keys.push({ key: 'esc', word: 'back' });
  return keys;
}

/**
 * Enter (or r) on the chosen row: the y/N box to show, or why there is nothing to do. A deploy box says what ships,
 * a database change, and CI that has not passed on the commit, before the y.
 */
export function deployConfirm(st: DeployState, back = false): DeployState['confirm'] | string {
  const here = deployRows(st)[st.row];
  if (!here) return 'Nothing here to deploy.';
  if (here.kind === 'cmd') {
    const c = st.commands[here.i];
    if (!c) return 'No such command.';
    return { title: c.name, lines: [c.run, '', c.confirm ?? `Run ${c.name}?`], act: { kind: 'cmd', i: here.i } };
  }
  const t = st.view?.targets[here.t];
  const e = t?.envs[here.e];
  if (!t || !e) return 'Nothing here to deploy.';
  if (e.running || t.busy) return `${t.name} is deploying now.`;
  if (back) {
    if (!e.rollback) return `${t.name} ${e.name} has nothing Factory can roll back to.`;
    return {
      title: `Roll back ${t.name} ${e.name}?`,
      lines: [`From ${at7(e.rollback.from)} to ${at7(e.rollback.to)}, the release before.`],
      act: { kind: 'rollback', target: t.id, env: e.name, live: e.rollback.live },
    };
  }
  if (!e.source || e.source === e.sha) return `${t.name} ${e.name} is up to date.`;
  const ships = e.pending ?? [];
  const lines = [
    `${t.name}, ${e.sha ? `from ${at7(e.sha)}` : 'its first deploy'}.`,
    ...(ships.length ? ['', `What ships (${String(ships.length)})`] : []),
    ...ships
      .slice(0, 8)
      .map((s) => `  ${s.code || (s.pr ? `PR ${String(s.pr)}` : at7(s.sha))}  ${s.title || s.subject}`),
    ...(e.migrations.length
      ? ['', `Changes the database: ${e.migrations.join(', ')}. A rollback leaves it as it is.`]
      : []),
    ...(t.afterNote ? ['', t.afterNote] : []),
  ];
  // The first environment ships the base branch's head, which is what CI on main read.
  // Read for another commit, or not read at all, it is unknown, which is said too: never silence.
  if (here.e === 0 && st.ci?.sha !== e.source) lines.push('', `CI on ${e.next} is unknown.`);
  else if (here.e === 0 && st.ci && st.ci.state !== 'passing')
    lines.push('', st.ci.state === 'failing' ? `CI failed on ${e.next}.` : `CI has not passed on ${e.next}.`);
  return {
    title: `Deploy ${e.next} to ${e.name}?`,
    lines,
    act: { kind: 'deploy', target: t.id, env: e.name, sha: e.source },
  };
}

/** The y/N box's body; its keys are in the footer, said once. */
export function confirmLines(c: NonNullable<DeployState['confirm']>, w: number): string[] {
  return ['', ...c.lines.flatMap((l) => (l ? wrap(l, w - 4, 4) : [''])), ''];
}

/** factory.json `commands`, as far as they can be read: a broken entry is left out. */
export function ownerCommands(json: unknown): OwnerCmd[] {
  const list = (json as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (c): c is OwnerCmd =>
      !!c &&
      typeof c === 'object' &&
      typeof (c as OwnerCmd).name === 'string' &&
      typeof (c as OwnerCmd).run === 'string',
  );
}

export interface ScreenState {
  board: Board | null;
  source: Source | null;
  width: number;
  height: number;
  color: boolean;
  port: number;
  selected: number | null;
  expanded?: number | null;
  frame?: number;
  flash?: ReadonlySet<number>;
  watchOpen?: boolean;
  opened?: { card: CardDetail; log: LogLine[] } | null;
  help?: boolean;
  palette?: { q: string; at: number } | null;
  settings?: SettingsState | null;
  deploy?: DeployState | null;
  /** factory.json `commands`, offered in the : list. */
  commands?: OwnerCmd[];
  note?: string;
  /** The header's clock; the real time without it. */
  now?: number;
}
/** One frame of the live view: the board (or an opened card), the selected row's line and its keys, and ? or : over it. */
export function screen(s: ScreenState): string[] {
  const { board, color, width: W, height: H } = s;
  const cards = board ? order(board) : [];
  const sel = cards.find((c) => c.number === s.selected);
  const ctx: KeyCtx = {
    live: !!s.source?.live,
    opened: !!s.opened,
    releases: !!board?.releases?.length,
    commands: s.commands,
  };
  const body = s.deploy
    ? deployLines(s.deploy, W, color, s.frame)
    : s.opened
      ? renderCard(s.opened.card, s.opened.log, { width: W, color })
      : board && s.source
        ? renderBoard(board, {
            width: W,
            color,
            selected: s.selected,
            expanded: s.expanded,
            frame: s.frame,
            flash: s.flash,
            source: s.source,
            watchOpen: s.watchOpen,
            now: s.now,
            legend: false,
          })
        : [
            `Waiting for the board on port ${String(s.port)}…`,
            'Start it with `factory` in the repo; this view picks it up.',
          ];
  const detail = sel
    ? `${label(sel)} ${sel.title}${sel.line ? ` · ${sel.line.agent}: ${sel.line.text}` : sel.last ? ` · ${sel.last}` : ''}`
    : '';
  const keys = s.note
    ? paint(color, fit(s.note, W), 'yellow')
    : s.deploy?.confirm
      ? keyLine(
          [
            { key: 'y', word: 'yes' },
            { key: 'any key', word: 'no' },
          ],
          W,
          color,
        )
      : s.deploy
        ? keyLine(deployKeys(s.deploy), W, color)
        : s.settings
          ? keyLine(
              [
                { key: '↑↓', word: 'row' },
                { key: 'tab', word: 'column' },
                { key: '←→', word: 'change' },
                { key: 's', word: 'save' },
                { key: 'e', word: 'factory.json' },
                { key: 'esc', word: 'close' },
              ],
              W,
              color,
            )
          : s.help
            ? keyLine([{ key: 'esc', word: 'close' }], W, color)
            : s.palette
              ? keyLine(
                  [
                    { key: '↑↓', word: 'choose' },
                    { key: '⏎', word: 'run' },
                    { key: 'esc', word: 'close' },
                  ],
                  W,
                  color,
                )
              : keyLine(rowKeys(sel, ctx), W, color);
  const foot = s.opened || s.deploy ? [keys] : [paint(color, fit(detail, W), 'bold'), keys];
  const room = H - foot.length;
  let shown = body.length > room ? [...body.slice(0, room - 1), paint(color, '… more below', 'dim')] : body;
  const bw = Math.min(W - 2, 80);
  const pw = Math.min(bw, 66);
  const box = s.deploy?.confirm
    ? boxed(s.deploy.confirm.title, confirmLines(s.deploy.confirm, pw), pw, color)
    : s.settings
      ? boxed('Settings', settingsLines(s.settings, bw, color), bw, color)
      : s.help
        ? boxed('Keys', helpLines(bw, color, !!board && stepsOf(board).some((n) => GATES.has(n))), bw, color)
        : s.palette
          ? boxed(
              'Commands',
              paletteLines(s.palette.q, matchCommands(commandsFor(sel, ctx), s.palette.q), s.palette.at, pw, color),
              pw,
              color,
            )
          : null;
  if (box) {
    while (shown.length < Math.min(room, box.length + 2)) shown = [...shown, ''];
    shown = overlay(shown, box.slice(0, Math.max(0, room - 2)), W, 2, color);
  }
  return [...shown, ...foot];
}

/** t: the latest agent's session, but none while any agent works in the worktree: never a second writer. */
export const pickTakeOver = <T extends { blocked: string | null }>(all: T[]): T | undefined =>
  all.some((x) => x.blocked === 'running') ? undefined : [...all].reverse().find((x) => !x.blocked);

// eslint-disable-next-line no-control-regex -- an escape sequence (an arrow) is one key
const KEY_RE = /\x1b\[[0-9;]*[A-Za-z~]|\x1b|[^]/g;
/** A chunk of input as keys: an arrow's escape sequence stays whole, so its last letter is not read as a key. */
export const splitKeys = (k: string): string[] => k.match(KEY_RE) ?? [];

// ---------- the live view ----------
function openUrl(url: string) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(cmd, [url], { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

async function watch(dir: string, port: number, color: boolean) {
  const out = process.stdout;
  const stdin = process.stdin;
  let cur: { board: Board; source: Source } | null = null;
  let selected: number | null = null;
  let expanded: number | null = null; // the row opened in place
  let watchOpen = false; // the release watch opened (w)
  let help = false; // the ? help over the board
  let palette: { q: string; at: number } | null = null; // the : commands over the board
  let settings: SettingsState | null = null; // , : this machine's crew and limits
  let deploy: DeployState | null = null; // d : CI on main, what ships where, the owner's commands
  let deployRead = 0; // when the Deploy screen last read the board's deploy view
  let frame = 0; // the spinner on a running step
  const seenAt = new Map<number, string>(); // each card's station at the last read
  const flashUntil = new Map<number, number>(); // rows whose station just changed, lit until then
  let note = '';
  let opened: { card: CardDetail; log: LogLine[] } | null = null; // the card open in full, Enter to Esc
  let busy = false; // answering: the screen belongs to the prompt
  let quit: () => void = () => {};

  const selCard = () => (cur ? order(cur.board).find((x) => x.number === selected) : undefined);
  /** factory.json `commands`, read again each time: the owner may have just added one. */
  const ownCmds = (): OwnerCmd[] => {
    try {
      return ownerCommands(JSON.parse(fs.readFileSync(path.join(dir, 'factory.json'), 'utf8')) as unknown);
    } catch {
      return [];
    }
  };
  let commands = ownCmds();
  const keyCtx = (): KeyCtx => ({
    live: !!cur?.source.live,
    opened: !!opened,
    releases: !!cur?.board.releases?.length,
    commands,
  });
  const paletteList = () => matchCommands(commandsFor(selCard(), keyCtx()), palette?.q ?? '');

  const draw = () => {
    if (busy) return;
    const cards = cur ? order(cur.board) : [];
    if (selected == null || !cards.some((c) => c.number === selected)) selected = cards[0]?.number ?? null;
    const lines = screen({
      board: cur?.board ?? null,
      source: cur?.source ?? null,
      width: out.columns || 100,
      height: out.rows || 40,
      color,
      port,
      selected,
      expanded,
      frame,
      flash: new Set([...flashUntil].filter(([, t]) => t > Date.now()).map(([n]) => n)),
      watchOpen,
      opened,
      help,
      palette,
      settings,
      deploy,
      commands,
      note,
    });
    // Home, then each line over the last frame's, clearing its rest, then below: no blank flash between frames.
    out.write(`${ESC}H${lines.map((l) => `${l}${ESC}K`).join('\n')}${ESC}J`);
  };

  const get = async <T>(what: string, n: number, ms = 3000): Promise<T | null> => {
    try {
      const r = await fetch(`http://127.0.0.1:${String(port)}/api/${what}?n=${String(n)}`, {
        signal: AbortSignal.timeout(ms),
      });
      return r.ok ? ((await r.json()) as T) : null;
    } catch {
      return null;
    }
  };
  /** Open the selected card: the board's own card read, or with the board off what the board list has of it. */
  const open = async () => {
    const c = cur && order(cur.board).find((x) => x.number === selected);
    if (!c || !cur) return;
    const [card, log] = cur.source.live
      ? await Promise.all([get<CardDetail>('card', c.number), get<LogLine[]>('log', c.number)])
      : [null, null];
    opened = { card: card ?? c, log: log ?? [] };
    draw();
  };
  const refresh = async () => {
    const r = await readBoard(dir, port);
    // A card that moved to another station since the last read lights up for a moment (not on the first read).
    for (const c of r?.board.cards ?? []) {
      const was = seenAt.get(c.number);
      if (was && was !== c.column) flashUntil.set(c.number, Date.now() + 1500);
      seenAt.set(c.number, c.column);
    }
    cur = r;
    if (deploy && r?.source.live && Date.now() - deployRead > 5000) await readDeploy();
    if (opened) await open();
    else draw();
  };

  // Live: the board's event stream says something changed; read the board again at most once a second.
  let pending: NodeJS.Timeout | null = null;
  const soon = () => {
    pending ??= setTimeout(() => {
      pending = null;
      void refresh();
    }, 1000);
  };
  const ac = new AbortController();
  const stopped = () => ac.signal.aborted;
  void (async () => {
    while (!stopped()) {
      try {
        const r = await fetch(`http://127.0.0.1:${String(port)}/api/events`, { signal: ac.signal });
        if (!r.body) throw new Error('no stream');
        soon();
        for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) if (chunk.length > 8) soon();
      } catch {
        // the board is off or restarted: try again shortly
      }
      if (!stopped()) {
        soon();
        await new Promise((ok) => setTimeout(ok, 3000));
      }
    }
  })();
  const poll = setInterval(() => void refresh(), 15_000); // in case an event is missed
  // The spinner turns while a step runs, and a lit row fades back: redraw ~8 times a second only then.
  const tick = setInterval(() => {
    const now = Date.now();
    const lit = [...flashUntil.values()].some((t) => t > now);
    const running =
      !!cur?.board.cards.some((c) => c.working || c.gate?.state === 'running') ||
      !!cur?.board.releases?.some((r) => r.state === 'reading') ||
      !!deploy?.ci?.running ||
      deploy?.ci?.state === 'pending' ||
      !!deploy?.view?.targets.some((t) => t.busy);
    for (const [n, t] of flashUntil) if (t <= now - 2000) flashUntil.delete(n);
    if (!running && !lit && !flashUntil.size) return;
    frame++;
    if (!opened) draw();
  }, 120);

  /** POST to the board's API: null when it took it, else what went wrong. */
  const post = async (what: string, body: unknown): Promise<string | null> => {
    try {
      const r = await fetch(`http://127.0.0.1:${String(port)}/api/${what}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.ok) return null;
      const b = (await r.json().catch(() => ({}))) as { error?: string };
      return b.error ?? r.statusText;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };
  /** Give the terminal to something else (a prompt, Claude Code), then take it back and read the board. */
  const handOver = async (run: () => Promise<void>) => {
    busy = true;
    stdin.setRawMode(false);
    stdin.off('data', onKey);
    stdin.pause(); // so a child on the same terminal (Claude Code) gets every key
    out.write(`${ESC}H${ESC}2J${ESC}?25h`);
    try {
      await run();
    } finally {
      out.write(`${ESC}?1049h${ESC}?25l`);
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on('data', onKey);
      busy = false;
    }
    await refresh();
  };
  /** A line of text from the owner, under what it is for. Empty is no. */
  const ask = async (lines: string[]): Promise<string> => {
    let text = '';
    await handOver(async () => {
      out.write(lines.join('\n') + '\n\n');
      const rl = readline.createInterface({ input: stdin, output: out });
      text = await new Promise<string>((ok) => rl.question('> ', ok));
      rl.close();
    });
    return text.trim();
  };
  const head = (c: BoardCard) => paint(color, `${label(c)} ${c.title}`, 'bold');

  const answer = async () => {
    const c = selCard();
    if (!c?.waiting || !cur?.source.live) {
      note = c?.waiting ? 'Board off: start it to answer.' : 'Nothing to answer on this card.';
      return draw();
    }
    const w = c.waiting;
    const text = await ask([
      head(c),
      paint(color, w.title, 'yellow'),
      '',
      ...stopLines(w),
      '',
      paint(color, 'Answer: approve, 1a 2b, retry or your own words. Empty cancels.', 'dim'),
    ]);
    const err = text ? await post(`answer?n=${String(c.number)}`, { text }) : null;
    note = !text ? 'Cancelled.' : err ? `Not answered: ${err}` : `Answered ${label(c)}.`;
    draw();
  };
  /** m: a message for the card's agent, after its current step; "!" first stops that step and tells it now. */
  const message = async (interrupt: boolean) => {
    const c = selCard();
    if (!c || !hasAgent(c) || !cur?.source.live) {
      note = 'No agent on this card to message.';
      return draw();
    }
    const who = c.agent ?? 'agent';
    const text = await ask([
      head(c),
      paint(
        color,
        interrupt
          ? `Stops the ${who}'s current step and tells it now. Empty cancels.`
          : `For the ${who}, after its current step. Start with ! to stop the step and tell it now. Empty cancels.`,
        'dim',
      ),
    ]);
    const now = interrupt || text.startsWith('!');
    const said = text.replace(/^!\s*/, '');
    const err = said ? await post(`message?n=${String(c.number)}`, { text: said, interrupt: now }) : null;
    note = !said ? 'Cancelled.' : err ? `Not sent: ${err}` : now ? `Told the ${who} now.` : `Sent to the ${who}.`;
    draw();
  };
  /** s and p: carry a card on (or start it from the Inbox), or pause it. */
  const startOrPause = async (what: 'run' | 'stop') => {
    const c = selCard();
    if (!c || !cur?.source.live) return;
    if (what === 'run' ? !canStart(c) : !canPause(c)) {
      note = what === 'run' ? 'Nothing to start: it is already going.' : 'Nothing to pause.';
      return draw();
    }
    const err = await post(`${what}?n=${String(c.number)}`, {});
    note = err
      ? `Not done: ${err}`
      : what === 'stop'
        ? `${label(c)} paused. Its work is kept.`
        : `${label(c)} ${c.column === 'Inbox' ? 'started' : 'carries on'}.`;
    await refresh();
  };
  const toggleAuto = async () => {
    if (!cur?.source.live) return;
    const on = !cur.board.auto;
    const err = await post('auto', { on });
    note = err ? `Not done: ${err}` : `Auto ${on ? 'on' : 'off'}.`;
    await refresh();
  };
  /** t: the card's latest agent session in Claude Code, here in this terminal; quitting it comes back to the board. */
  const takeOver = async () => {
    const c = selCard();
    if (!c || !hasAgent(c) || !cur?.source.live) return;
    const d = await get<CardDetail>('card', c.number);
    const all = d?.takeOver ?? [];
    const t = pickTakeOver(all);
    if (!t) {
      note = !all.length
        ? 'No agent session on this card yet.'
        : all.some((x) => x.blocked === 'running')
          ? 'Its agent is working: pause it first (p).'
          : 'Its worktree is gone: nothing to take over.';
      return draw();
    }
    out.write(`${ESC}?1049l`); // Claude Code draws on the normal screen
    await handOver(
      () =>
        new Promise<void>((ok) => {
          out.write(
            `${paint(color, `Taking over the ${t.agent}'s session on ${label(c)}.`, 'bold')}\n${t.command}\n\n`,
          );
          spawn('sh', ['-c', t.command], { stdio: 'inherit' })
            .on('exit', () => ok())
            .on('error', (e) => {
              note = `Not taken over: ${e.message}`;
              ok();
            });
        }),
    );
  };

  /** "rerun" on a card Gate A stopped: only its failed checks run again, on the same head. */
  const rerun = async (c: BoardCard) => {
    try {
      const r = await fetch(`http://127.0.0.1:${String(port)}/api/answer?n=${String(c.number)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'rerun' }),
      });
      note = r.ok ? `Rerunning the failed checks of ${label(c)}.` : `Not rerun: ${r.statusText}`;
    } catch (e) {
      note = `Not rerun: ${e instanceof Error ? e.message : String(e)}`;
    }
    await refresh();
  };
  const move = (d: number) => {
    const cards = cur ? order(cur.board) : [];
    const i = cards.findIndex((c) => c.number === selected);
    selected = cards[Math.min(cards.length - 1, Math.max(0, i + d))]?.number ?? null;
  };
  /** , : this machine's crew and limits, from the board. */
  const openSettings = async () => {
    if (!cur?.source.live) {
      note = 'Board off: start it to change settings.';
      return draw();
    }
    const view = await get<SettingsView>('settings', 0);
    if (!view) {
      note = 'Settings could not be read.';
      return draw();
    }
    settings = { view, draft: {}, row: 0, col: 0 };
    draw();
  };
  /** What a crew change does to a story's cost, from past stories (the board's own estimate). */
  const estimateDraft = async () => {
    const st = settings;
    if (!st) return;
    const crew = settingsChange(st.draft).crew;
    if (!crew) return;
    try {
      const r = await fetch(`http://127.0.0.1:${String(port)}/api/estimate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ crew }),
      });
      const b = (await r.json()) as { text?: string };
      if (settings === st && b.text) settings = { ...st, estimate: b.text };
    } catch {
      // no estimate: the change still saves
    }
    draw();
  };
  const saveSettings = async () => {
    const st = settings;
    if (!st || !Object.keys(st.draft).length) {
      note = 'Nothing to save.';
      return draw();
    }
    try {
      const r = await fetch(`http://127.0.0.1:${String(port)}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(settingsChange(st.draft)),
      });
      const b = (await r.json().catch(() => ({}))) as SettingsView & {
        error?: string;
        errors?: Record<string, string>;
      };
      if (!r.ok) {
        note = `Not saved: ${Object.values(b.errors ?? {})[0] ?? b.error ?? r.statusText}`;
        return draw();
      }
      // A choice changed while the save was on its way stays in the draft; the saved ones leave it.
      const sent = st.draft;
      const now = settings ?? st;
      const left = Object.fromEntries(Object.entries(now.draft).filter(([k, v]) => !(k in sent && sent[k] === v)));
      settings = { ...now, view: b, draft: left, estimate: undefined };
      note = 'Saved. The next step uses it.';
    } catch (e) {
      note = `Not saved: ${e instanceof Error ? e.message : String(e)}`;
    }
    draw();
  };
  /** e: factory.json in your editor, checked when you close it. The board reads it again when it restarts. */
  const editProject = async () => {
    const file = path.join(dir, 'factory.json');
    const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
    await handOver(
      () =>
        new Promise<void>((ok) => {
          spawn('sh', ['-c', `${editor} "$0"`, file], { stdio: 'inherit' })
            .on('exit', () => ok())
            .on('error', () => ok());
        }),
    );
    try {
      const { configProblems } = await import('./settings.js');
      // Parsed here, not with readJson, so a file broken in the editor says how.
      const problems = configProblems(JSON.parse(fs.readFileSync(file, 'utf8')) as unknown);
      note = problems.length
        ? `factory.json: ${problems[0] ?? ''}`
        : 'factory.json checks out. Restart the board to use it.';
    } catch (e) {
      note = `factory.json: ${e instanceof Error ? e.message : String(e)}`;
    }
    draw();
  };
  /** Keys while Settings is open. */
  const settingsKey = (k: string) => {
    const st = settings;
    if (!st) return;
    const rows = st.view.crew.length + 3;
    if (k === '\x1b') {
      note = Object.keys(st.draft).length ? 'Not saved.' : '';
      settings = null;
    } else if (k === '\x1b[A' || k === 'k') settings = { ...st, row: Math.max(0, st.row - 1) };
    else if (k === '\x1b[B' || k === 'j') settings = { ...st, row: Math.min(rows - 1, st.row + 1) };
    else if (k === '\t') settings = { ...st, col: (st.col + 1) % 3 };
    else if (k === '\x1b[Z') settings = { ...st, col: (st.col + 2) % 3 };
    else if (k === '\x1b[C' || k === '\x1b[D') {
      settings = stepSetting(st, k === '\x1b[C' ? 1 : -1);
      void estimateDraft();
    } else if (k === 's') return void saveSettings();
    else if (k === 'e') return void editProject();
    draw();
  };
  /** The Deploy screen's two reads: what ships where, and CI on the base branch's head. */
  const readDeploy = async () => {
    deployRead = Date.now();
    // Both fetch the base branch and ask GitHub or each version URL: seconds, not the 3 a card read gets.
    const [view, ci] = await Promise.all([get<DeployView>('deploy', 0, 30_000), get<MainCiView>('ci-main', 0, 30_000)]);
    if (!deploy) return;
    deploy = {
      ...deploy,
      view: view ?? deploy.view,
      ci: ci ?? deploy.ci,
      unread: view ? undefined : 'The board did not answer with the deploy targets: d reads them again.',
    };
    const n = deployRows(deploy).length;
    if (deploy.row >= n) deploy = { ...deploy, row: Math.max(0, n - 1) };
  };
  const openDeploy = async (row = 0, confirm: DeployState['confirm'] = null) => {
    if (!cur?.source.live) {
      note = 'Board off: start it to deploy.';
      return draw();
    }
    commands = ownCmds();
    deploy = { view: null, ci: null, commands, row, confirm };
    draw();
    await readDeploy();
    draw();
  };
  /** With the board off, the owner's commands still run: Deploy shows only them. */
  const openCommands = (row: number, confirm: DeployState['confirm']) => {
    commands = ownCmds();
    deploy = { view: null, ci: null, commands, row, confirm, unread: 'Board off: deploys and CI need it.' };
    draw();
  };
  /** c, or :ci: CI on the base branch's head, with local CI or the CI workflow. */
  const runCi = async () => {
    if (!cur?.source.live) {
      note = 'Board off: start it to run CI.';
      return draw();
    }
    if (deploy?.ci && !canRunCi(deploy.ci)) {
      note = deploy.ci.state === 'passing' ? 'CI already passed on this commit.' : 'CI is already running.';
      return draw();
    }
    const err = await post('ci-main', {});
    note = err
      ? `CI not started: ${err}`
      : `CI started on ${deploy?.ci?.base ?? deploy?.view?.base ?? 'the base branch'}.`;
    if (deploy) await readDeploy();
    draw();
  };
  /** A command of the owner's, here in the terminal (it may ask for an MFA code); Enter comes back to the board. */
  const runOwn = async (c: OwnerCmd) => {
    const ran = { code: null as number | null, signal: null as string | null };
    // Ctrl-C is the command's (cancel a plan, an MFA prompt): the board stays.
    const keep = () => {};
    process.on('SIGINT', keep);
    out.write(`${ESC}?1049l`); // on the normal screen, so its output stays in the scrollback
    await handOver(
      () =>
        new Promise<void>((ok) => {
          out.write(`${paint(color, `$ ${c.run}`, 'bold')}\n`);
          const done = () => {
            const rl = readline.createInterface({ input: stdin, output: out });
            rl.question(
              paint(
                color,
                `\n${c.name} ${ran.code === 0 ? 'finished' : `ended (${ran.signal ?? `exit ${String(ran.code)}`})`}. Enter goes back to the board. `,
                'dim',
              ),
              () => {
                rl.close();
                ok();
              },
            );
          };
          spawn('sh', ['-c', c.run], { cwd: dir, stdio: 'inherit' })
            .on('exit', (n, sig) => {
              ran.code = n;
              ran.signal = sig;
              done();
            })
            .on('error', (e) => {
              out.write(`${e.message}\n`);
              done();
            });
        }),
    );
    process.off('SIGINT', keep);
    note = `${c.name} ${ran.code === 0 ? 'finished' : `ended (${ran.signal ?? `exit ${String(ran.code)}`})`}.`;
    if (deploy) await readDeploy();
    draw();
  };
  /** y in the Deploy screen's box: the deploy, rollback or command it asked about. */
  const doDeploy = async (a: DeployAct) => {
    if (a.kind === 'cmd') {
      const c = deploy?.commands[a.i];
      if (c) await runOwn(c);
      return;
    }
    const err =
      a.kind === 'deploy'
        ? await post('deploy', { target: a.target, env: a.env, sha: a.sha, confirm: true })
        : await post('deploy/rollback', { target: a.target, env: a.env, live: a.live, confirm: true });
    note = err
      ? `Not started: ${err}`
      : a.kind === 'deploy'
        ? `Deploying ${a.sha.slice(0, 7)} to ${a.env}.`
        : `Rolling ${a.env} back.`;
    await readDeploy();
    draw();
  };
  /** Keys while the Deploy screen is open. */
  const deployKey = (k: string) => {
    const st = deploy;
    if (!st) return;
    if (st.confirm) {
      const act = st.confirm.act;
      deploy = { ...st, confirm: null };
      if (k === 'y' || k === 'Y') return void doDeploy(act);
      note = 'Nothing done.';
      return draw();
    }
    const n = deployRows(st).length;
    if (k === '\x1b' || k === '\x1b[D' || k === '\x7f') deploy = null;
    else if (k === '\x1b[A' || k === 'k') deploy = { ...st, row: Math.max(0, st.row - 1) };
    else if (k === '\x1b[B' || k === 'j') deploy = { ...st, row: Math.min(Math.max(0, n - 1), st.row + 1) };
    else if (k === '\r' || k === 'r') {
      // A command with no question runs at once, as from :.
      const row = deployRows(st)[st.row];
      const own = row?.kind === 'cmd' && k === '\r' ? st.commands[row.i] : undefined;
      if (own && !own.confirm) return void runOwn(own);
      const c = deployConfirm(st, k === 'r');
      if (typeof c === 'string') note = c;
      else deploy = { ...st, confirm: c };
    } else if (k === 'c') return void runCi();
    else if (k === 'd' && cur?.source.live) return void readDeploy().then(draw);
    else if (k === 'K') {
      return void post('watch/keep', {}).then(async (err) => {
        note = err ? `Not kept: ${err}` : 'Kept. Auto takes cards again.';
        await refresh();
      });
    } else if (k === ':') palette = { q: '', at: 0 };
    else if (k === '?') help = true;
    else if (k === 'q') return quit();
    draw();
  };
  /** :<name>: one of the owner's commands; one with a question opens Deploy on it and asks first. */
  const ownCommand = (name: string) => {
    commands = ownCmds();
    const i = commands.findIndex((c) => c.name === name);
    const c = commands[i];
    if (!c) {
      note = `No command ${name} in factory.json.`;
      return draw();
    }
    if (!c.confirm) return void runOwn(c);
    const rows = deployRows({ view: deploy?.view ?? null, ci: null, commands, row: 0 });
    const row = rows.findIndex((r) => r.kind === 'cmd' && r.i === i);
    const confirm = { title: c.name, lines: [c.run, '', c.confirm], act: { kind: 'cmd' as const, i } };
    if (deploy) {
      deploy = { ...deploy, commands, row: row < 0 ? deploy.row : row, confirm };
      return draw();
    }
    if (!cur?.source.live) return openCommands(Math.max(0, row), confirm);
    return void openDeploy(Math.max(0, row), confirm);
  };
  /** Do a command: a key and the : commands both land here. */
  const act = (id: string): void => {
    const c = selCard();
    if (id.startsWith('cmd:')) return ownCommand(id.slice(4));
    switch (id) {
      case 'quit':
        return quit();
      case 'help':
        help = true;
        break;
      case 'answer':
        return void answer();
      case 'open':
        if (!opened) return void open();
        break;
      case 'peek':
        if (!opened) expanded = expanded === selected ? null : selected;
        break;
      case 'github':
        if (c?.pr) return act('pr');
        if (c?.url) openUrl(c.url);
        break;
      case 'pr':
        if (c?.pr && cur) openUrl(`https://github.com/${cur.board.repo}/pull/${String(c.pr)}`);
        else note = 'No PR yet.';
        break;
      case 'issue':
        if (c?.url) openUrl(c.url);
        break;
      case 'start':
        return void startOrPause('run');
      case 'pause':
        return void startOrPause('stop');
      case 'message':
        return void message(false);
      case 'interrupt':
        return void message(true);
      case 'takeover':
        return void takeOver();
      case 'auto':
        return void toggleAuto();
      case 'settings':
        return void openSettings();
      case 'deploy':
        return void openDeploy();
      case 'ci':
        return void runCi();
      case 'rerun':
        if (c && canRerun(c) && cur?.source.live) return void rerun(c);
        note = 'Nothing to rerun.';
        break;
      case 'watch':
        if (!opened) watchOpen = !watchOpen;
        break;
      case 'web':
        openUrl(`http://localhost:${String(port)}`);
        break;
      case 'refresh':
        return void refresh();
    }
    draw();
  };
  const KEY_ACT: Record<string, string> = {
    q: 'quit',
    '?': 'help',
    a: 'answer',
    '\r': 'open',
    ' ': 'peek',
    o: 'github',
    r: 'rerun',
    s: 'start',
    p: 'pause',
    m: 'message',
    t: 'takeover',
    A: 'auto',
    ',': 'settings',
    d: 'deploy',
    w: 'watch',
    b: 'web',
  };
  const onKey = (buf: Buffer) => {
    const k = buf.toString();
    // Keys typed faster than a read come in one chunk ("jj", "j\x1b[A"): one key at a time, an arrow kept whole.
    // Inside : they are text, which the box reads itself.
    if (!palette && !help && !settings && k.length > 1) {
      const keys = splitKeys(k);
      if (keys.length > 1) {
        for (const one of keys) onKey(Buffer.from(one));
        return;
      }
    }
    note = '';
    if (k === '\x03') return quit();
    const up = k === '\x1b[A' || k === 'k';
    const down = k === '\x1b[B' || k === 'j';
    if (settings) return settingsKey(k);
    if (help) {
      help = false; // any key closes it
      return draw();
    }
    if (palette) {
      const list = paletteList();
      if (k === '\x1b') palette = null;
      else if (k === '\r') {
        const m = list[palette.at];
        palette = null;
        if (m) return act(m.id);
      } else if (k === '\x1b[A' || k === '\x1b[B')
        palette.at = Math.max(0, Math.min(list.length - 1, palette.at + (k === '\x1b[A' ? -1 : 1)));
      else if (!k.startsWith('\x1b')) {
        // Typed or pasted: printable characters add to it, Backspace takes the last one off.
        let q = palette.q;
        for (const ch of k) q = ch === '\x7f' || ch === '\b' ? q.slice(0, -1) : ch >= ' ' ? q + ch : q;
        palette = { q, at: 0 };
      }
      return draw();
    }
    if (deploy) return deployKey(k);
    if (opened && (k === '\x1b' || k === '\x7f' || k === '\x1b[D')) opened = null;
    else if (up || down) {
      move(up ? -1 : 1);
      if (opened) return void open();
    } else if (k === ':') palette = { q: '', at: 0 };
    else {
      const id = KEY_ACT[k];
      if (id) return act(id);
    }
    draw();
  };

  out.write(`${ESC}?1049h${ESC}?25l`); // the terminal's other screen, so quitting gives the scrollback back as it was
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on('data', onKey);
  out.on('resize', draw);
  await refresh();
  await new Promise<void>((ok) => {
    quit = () => {
      ac.abort();
      clearInterval(poll);
      clearInterval(tick);
      if (pending) clearTimeout(pending);
      stdin.setRawMode(false);
      stdin.off('data', onKey);
      stdin.pause();
      out.off('resize', draw);
      out.write(`${ESC}?25h${ESC}?1049l`);
      ok();
    };
  });
}
