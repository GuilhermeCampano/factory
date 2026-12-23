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
}
export interface Board {
  repo: string;
  auto: boolean;
  spentToday: number;
  budget: number | null;
  inFlight?: number;
  maxInFlight?: number | null;
  loadError?: string | null;
  deployStops?: { targetName: string; env: string; status?: string }[];
  crew?: { name: string; cards: number[] }[];
  cards: BoardCard[];
}
/** Where the board came from: the running board, or the state file it last saved (and when). */
export interface Source {
  live: boolean;
  at: number;
}

export const GRID = ['Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];
const STAGE_COLUMN: Record<string, string> = {
  plan: 'Plan',
  build: 'Build',
  gate: 'Review',
  review: 'Review',
  verify: 'Verify',
  journey: 'Verify',
  handoff: 'Merge',
  merge: 'Merge',
  done: 'Done',
  split: 'Done',
};
const DONE_SHOWN = 3;
const INBOX_SHOWN = 3;

// ---------- text ----------
const ESC = '\x1b[';
const STYLE = { bold: '1', dim: '2', inverse: '7', red: '31', green: '32', yellow: '33', cyan: '36' } as const;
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
const AGENT = (a: string | null) => (a ? a[0]?.toUpperCase() : '') ?? '';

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
  for (const d of b.deployStops ?? [])
    out.push({ card: null, text: `${d.targetName} ${d.env}: deploy ${d.status ?? 'stopped'}, roll back or keep it` });
  return out;
}
const needsCard = (b: Board) => new Set(needs(b).flatMap((n) => (n.card ? [n.card.number] : [])));

/** The cards in the order the keys move through them: the grid's columns left to right, then the Inbox. */
export function order(b: Board): BoardCard[] {
  return [...GRID.flatMap((col) => column(b, col)), ...b.cards.filter((c) => c.column === 'Inbox')];
}
function column(b: Board, col: string): BoardCard[] {
  const cs = b.cards.filter((c) => c.column === col);
  return col === 'Done' ? cs.sort((x, y) => y.doneAt - x.doneAt).slice(0, DONE_SHOWN) : cs;
}

// ---------- the board ----------
/** Each station's width out of `room`: an empty one fits its name, the others share the rest evenly. */
export function columnWidths(b: Board, room: number): number[] {
  const busy = GRID.map((col) => b.cards.some((c) => c.column === col));
  const slim = GRID.map((col) => chars(col).length + 2);
  if (!busy.some(Boolean)) return GRID.map(() => Math.floor(room / GRID.length));
  const left = room - slim.reduce((t, w, i) => t + (busy[i] ? 0 : w), 0);
  const n = busy.filter(Boolean).length;
  let extra = left - Math.floor(left / n) * n; // the columns that don't divide evenly go to the first busy stations
  return GRID.map((_, i) => (busy[i] ? Math.floor(left / n) + (extra-- > 0 ? 1 : 0) : (slim[i] ?? 8)));
}
export interface RenderOpts {
  width: number;
  color?: boolean;
  selected?: number | null;
  source: Source;
  now?: number;
}

/** The board as lines of at most `width` columns: a header, what needs you, the six stations, the Inbox, the crew. */
export function renderBoard(b: Board, o: RenderOpts): string[] {
  const W = Math.max(60, o.width);
  const on = !!o.color;
  const mine = needsCard(b);
  const out: string[] = [];
  const rule = paint(on, '─'.repeat(W), 'dim');

  // Header: the repo and the day on the left, whether this is live on the right.
  const flight =
    b.inFlight != null ? ` · ${String(b.inFlight)}${b.maxInFlight ? `/${String(b.maxInFlight)}` : ''} in flight` : '';
  const spend = `$${b.spentToday.toFixed(2)}${b.budget ? ` of $${String(b.budget)}` : ''} today`;
  const left = `${b.repo} · Auto ${b.auto ? 'on' : 'off'} · ${spend}${flight}`;
  const right = o.source.live ? `live ${hhmm(o.now ?? Date.now())}` : `board off · saved ${hhmm(o.source.at)}`;
  const gap = W - chars(right).length - 1;
  out.push(paint(on, fit(left, gap), 'bold') + ' ' + paint(on, right, o.source.live ? 'green' : 'yellow'));
  if (!o.source.live)
    out.push(
      paint(on, fit('The board is not running: this is the last state it saved, not a live read.', W), 'yellow'),
    );
  if (b.loadError) out.push(paint(on, fit(`GitHub could not be read: ${b.loadError}`, W), 'red'));
  out.push(rule);

  // Needs you: full lines, so the ask is readable whatever the width.
  const ns = needs(b);
  if (!ns.length) out.push(paint(on, 'Nothing needs you.', 'green'));
  else {
    out.push(
      paint(on, `${String(ns.length)} ${ns.length === 1 ? 'thing needs' : 'things need'} you`, 'bold', 'yellow'),
    );
    for (const n of ns) {
      const who = n.card ? `${label(n.card)} ${n.card.title}` : '';
      const ask = ` → ${n.text}`;
      const room = W - 3 - chars(ask).length;
      const text = n.card
        ? room >= 12
          ? fit(who, room).trimEnd() + ask
          : fit(`${label(n.card)}${ask}`, W - 3)
        : n.text;
      const sel = n.card && n.card.number === o.selected;
      out.push(paint(on, fit(` ! ${text}`, W), 'yellow', ...(sel ? (['inverse'] as Style[]) : [])));
    }
  }
  out.push(rule);

  // The six stations side by side. Each cell: its marks and code, the title on one line (cut with …), then PR, CI, tasks.
  // What an agent is doing stays off the cell: open the card (Enter) for it.
  // An empty station is only as wide as its name, so the busy ones get the room.
  const widths = columnWidths(b, W - (GRID.length - 1));
  const cols = GRID.map((col, i) => {
    const cw = widths[i] ?? 8;
    const tw = cw - 1;
    const all = b.cards.filter((c) => c.column === col);
    const shown = column(b, col);
    const lines: { text: string; styles: Style[] }[] = [];
    for (const c of shown) {
      const need = mine.has(c.number);
      const mark = need ? '!' : c.error ? '✗' : c.paused ? '‖' : ' ';
      const who = c.working ? `●${AGENT(c.agent)}` : c.queued ? `○${AGENT(c.agent)}` : '';
      const head = `${mark}${label(c)}`;
      const top = who ? `${fit(head, tw - chars(who).length - 1)} ${who}` : head;
      const sel: Style[] = c.number === o.selected ? ['inverse'] : [];
      const base: Style[] = col === 'Done' ? ['dim'] : [];
      lines.push({
        text: top,
        styles: [
          ...base,
          ...sel,
          ...(need
            ? (['yellow', 'bold'] as Style[])
            : c.error
              ? (['red'] as Style[])
              : c.working
                ? (['cyan'] as Style[])
                : []),
        ],
      });
      lines.push({ text: ` ${fit(c.title, tw - 1)}`, styles: [...base, ...sel] });
      const meta = [
        c.pr ? `PR#${String(c.pr)}` : '',
        c.ci === 'failing' ? 'CI red' : c.ci === 'pending' && col === 'Merge' ? 'CI…' : '',
        c.conflicting ? 'conflict' : '',
        c.progress ? `${String(c.progress.done)}/${String(c.progress.total)}` : '',
      ]
        .filter(Boolean)
        .join(' ');
      if (meta && col !== 'Done')
        lines.push({ text: ` ${meta}`, styles: [...sel, c.ci === 'failing' ? 'red' : 'dim'] });
      lines.push({ text: '', styles: [] });
    }
    if (all.length > shown.length) lines.push({ text: ` +${String(all.length - shown.length)} more`, styles: ['dim'] });
    while (lines.at(-1)?.text === '') lines.pop();
    return { head: `${col} ${all.length ? String(all.length) : ''}`.trim(), lines, cw };
  });
  const sep = paint(on, '│', 'dim');
  out.push(cols.map((c) => paint(on, fit(` ${c.head}`, c.cw), 'bold')).join(sep));
  out.push(cols.map((c) => paint(on, '─'.repeat(c.cw), 'dim')).join(paint(on, '┼', 'dim')));
  const rows = Math.max(1, ...cols.map((c) => c.lines.length));
  for (let r = 0; r < rows; r++)
    out.push(
      cols
        .map((c) => {
          const l = c.lines[r];
          return l ? paint(on, fit(l.text, c.cw - 1), ...l.styles) + ' ' : ' '.repeat(c.cw);
        })
        .join(sep)
        .trimEnd(),
    );
  out.push(rule);

  // The Inbox: what Auto takes next.
  const inbox = b.cards.filter((c) => c.column === 'Inbox');
  out.push(paint(on, `Inbox ${String(inbox.length)}${inbox.length ? ', next up' : ''}`, 'bold'));
  for (const c of inbox.slice(0, INBOX_SHOWN)) {
    const waits = c.waitsFor?.length ? ` (waits for ${c.waitsFor.map((n) => `#${String(n)}`).join(', ')})` : '';
    const sel: Style[] = c.number === o.selected ? ['inverse'] : [];
    out.push(paint(on, fit(`  ${label(c)} ${c.title}${waits}`, W), ...sel));
  }
  if (inbox.length > INBOX_SHOWN) out.push(paint(on, `  and ${String(inbox.length - INBOX_SHOWN)} more`, 'dim'));

  // The crew: who works on what.
  if (b.crew?.length) {
    const byNumber = new Map(b.cards.map((c) => [c.number, c]));
    const crew = b.crew
      .map((a) => {
        const on1 = a.cards.map((n) => (byNumber.get(n) ? label(byNumber.get(n) as BoardCard) : `#${String(n)}`));
        return on1.length ? `${a.name} ● ${on1.join(', ')}` : `${a.name} idle`;
      })
      .join(' · ');
    out.push(paint(on, fit(`Crew: ${crew}`, W), 'dim'));
  }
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
  else add('No agent on it now', 'dim');
  if (c.waiting) {
    add(`! Waiting on you: ${c.waiting.title}`, 'yellow', 'bold');
    for (const l of stopLines(c.waiting)) {
      const pad = `  ${/^ */.exec(l)?.[0] ?? ''}`;
      for (const w of wrap(l, W - pad.length, 6)) out.push(pad + w);
    }
    add('  Press a to answer.', 'dim');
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
  const cards = Object.values(s.cards ?? {}).map((c): BoardCard => {
    const stage = String(c.stage);
    return {
      number: Number(c.number),
      title: str(c.title),
      code: str(c.code),
      url: str(c.url),
      column: STAGE_COLUMN[stage] ?? 'Plan',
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
    };
  });
  const repo = str(readJson(path.join(dir, 'factory.json')).repo) || path.basename(dir);
  return {
    board: { repo, auto: !!s.auto, spentToday: s.spend?.[day] ?? 0, budget: null, cards },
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

// ---------- the live view ----------
const KEYS = '↑↓ select · Enter open · a answer · o issue · p PR · w web board · r refresh · q quit';
const CARD_KEYS = 'Esc back · ↑↓ next card · a answer · o issue · p PR · r refresh · q quit';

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
  let note = '';
  let opened: { card: CardDetail; log: LogLine[] } | null = null; // the card open in full, Enter to Esc
  let busy = false; // answering: the screen belongs to the prompt
  let quit: () => void = () => {};

  const draw = () => {
    if (busy) return;
    const W = out.columns || 100;
    const H = out.rows || 40;
    const cards = cur ? order(cur.board) : [];
    if (selected == null || !cards.some((c) => c.number === selected)) selected = cards[0]?.number ?? null;
    const body = opened
      ? renderCard(opened.card, opened.log, { width: W, color })
      : cur
        ? renderBoard(cur.board, { width: W, color, selected, source: cur.source })
        : [
            `Waiting for the board on port ${String(port)}…`,
            'Start it with `factory` in the repo; this view picks it up.',
          ];
    const sel = cards.find((c) => c.number === selected);
    const detail = sel
      ? `${label(sel)} ${sel.title}${sel.line ? ` · ${sel.line.agent}: ${sel.line.text}` : sel.last ? ` · ${sel.last}` : ''}`
      : '';
    const keys = paint(color, fit(note || (opened ? CARD_KEYS : KEYS), W), note ? 'yellow' : 'dim');
    const foot = opened ? [keys] : [paint(color, fit(detail, W), 'bold'), keys];
    const room = H - foot.length;
    const shown =
      body.length > room
        ? [...body.slice(0, room - 1), paint(color, '… more below: make the window taller', 'dim')]
        : body;
    out.write(`${ESC}H${ESC}2J${[...shown, ...foot].join('\n')}`);
  };

  const get = async <T>(what: string, n: number): Promise<T | null> => {
    try {
      const r = await fetch(`http://127.0.0.1:${String(port)}/api/${what}?n=${String(n)}`, {
        signal: AbortSignal.timeout(3000),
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
    cur = r;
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

  const answer = async () => {
    const c = cur && order(cur.board).find((x) => x.number === selected);
    if (!c?.waiting || !cur?.source.live) {
      note = c?.waiting
        ? 'The board is off: start it to answer.'
        : 'This card is not waiting on you: nothing to answer.';
      draw();
      return;
    }
    busy = true;
    stdin.setRawMode(false);
    stdin.off('data', onKey);
    out.write(`${ESC}H${ESC}2J${ESC}?25h`);
    const w = c.waiting;
    const lines = [
      paint(color, `${label(c)} ${c.title}`, 'bold'),
      paint(color, w.title, 'yellow'),
      '',
      ...stopLines(w),
    ];
    lines.push(
      '',
      paint(color, 'Answer as on GitHub: "approve", "1a 2b", "retry" or your own words. Empty cancels.', 'dim'),
    );
    out.write(lines.join('\n') + '\n\n');
    const rl = readline.createInterface({ input: stdin, output: out });
    const text = await new Promise<string>((ok) => rl.question('> ', ok));
    rl.close();
    if (text.trim()) {
      try {
        const r = await fetch(`http://127.0.0.1:${String(port)}/api/answer?n=${String(c.number)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        const body = (await r.json().catch(() => ({}))) as { error?: string };
        note = r.ok ? `Answered ${label(c)}.` : `Not answered: ${body.error ?? r.statusText}`;
      } catch (e) {
        note = `Not answered: ${e instanceof Error ? e.message : String(e)}`;
      }
    } else note = 'Cancelled.';
    out.write(`${ESC}?25l`);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onKey);
    busy = false;
    await refresh();
  };

  const move = (d: number) => {
    const cards = cur ? order(cur.board) : [];
    const i = cards.findIndex((c) => c.number === selected);
    selected = cards[Math.min(cards.length - 1, Math.max(0, i + d))]?.number ?? null;
  };
  const onKey = (buf: Buffer) => {
    const k = buf.toString();
    const c = cur && order(cur.board).find((x) => x.number === selected);
    note = '';
    if (k === 'q' || k === '\x03' || (k === '\x1b' && !opened)) return quit();
    const up = k === '\x1b[A' || k === 'k';
    if (opened && (k === '\x1b' || k === '\x7f' || k === '\x1b[D')) opened = null;
    else if (up || k === '\x1b[B' || k === 'j') {
      move(up ? -1 : 1);
      if (opened) return void open();
    } else if (k === '\r' && !opened) return void open();
    else if (k === 'o' && c?.url) openUrl(c.url);
    else if (k === 'p') {
      if (c?.pr && cur) openUrl(`https://github.com/${cur.board.repo}/pull/${String(c.pr)}`);
      else note = 'This card has no PR yet.';
    } else if (k === 'w') openUrl(`http://localhost:${String(port)}`);
    else if (k === 'a') return void answer();
    else if (k === 'r') return void refresh();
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
