// Gate A (ADR 0009): the deterministic checks, run by the factory itself between Build and Review, so the Reviewer and
// the Verifier only see code that already passes them and no agent spends tokens watching a test log. Pure: the rules
// and the text the Builder gets. src/gaterun.ts runs the checks; the pipeline's `gate` stage asks both.
//
// Why a script and not the Builder's own Bash: every line a check prints that an agent reads is input it pays for, and
// is read again on each later turn. The gate keeps the whole log in a file and sends the Builder only the lines that
// failed, at most `maxLines` of them, with the file's path for when those are not enough.
import { checksOf, scoped, type Check, type CheckEntry } from './checks.js';

export interface GateConfig {
  /** The checks, run in the card's worktree after each Builder round; an entry with paths runs only when the change touches them. */
  checks: CheckEntry[];
  /** How often a failing check runs again before it counts as failing; one that passes on a rerun is flaky (default 2). */
  retries?: number;
  /** The most failing lines the Builder is sent for one failing round, all checks together (default 150). */
  maxLines?: number;
  /** How many times the gate may send a card back to the Builder in a row before it stops for the owner (default 2). */
  maxRounds?: number;
  /** Minutes one check may run before it is stopped and counts as failing (default 20). */
  timeoutMin?: number;
  /** Fail when the Builder left files uncommitted or untracked in the worktree (default true). */
  strays?: boolean;
  /** Merge the base branch in before the checks when it moved, settling conflicts by `conflicts` rules (default true). */
  mergeBase?: boolean;
}

export const GATE_DEFAULTS = {
  retries: 2,
  maxLines: 150,
  maxRounds: 2,
  timeoutMin: 20,
  strays: true,
  mergeBase: true,
} as const;

/** The gate's settings with their defaults, or null when factory.json has no `gate`: the card goes from Build to Review as before. */
export type Gate = Required<Omit<GateConfig, 'checks'>> & { checks: Check[] };
export function gateOf(v: GateConfig | undefined | null): Gate | null {
  if (!v) return null;
  const checks = checksOf(v.checks);
  if (!checks.length) return null;
  const n = (x: number | undefined, d: number, min: number) =>
    typeof x === 'number' && Number.isFinite(x) && x >= min ? Math.floor(x) : d;
  return {
    checks,
    retries: n(v.retries, GATE_DEFAULTS.retries, 0),
    maxLines: n(v.maxLines, GATE_DEFAULTS.maxLines, 10),
    maxRounds: n(v.maxRounds, GATE_DEFAULTS.maxRounds, 1),
    timeoutMin: n(v.timeoutMin, GATE_DEFAULTS.timeoutMin, 1),
    strays: v.strays ?? GATE_DEFAULTS.strays,
    mergeBase: v.mergeBase ?? GATE_DEFAULTS.mergeBase,
  };
}

/** The checks the gate runs for the files a change touches, and the scoped ones it leaves out. */
export const gateChecks = (checks: Check[], files: string[]) => scoped(checks, files);

/**
 * After a fix, what Gate A keeps from the last head it passed: a check scoped by `paths` that passed there, when none
 * of the files changed since that head (`since`) is in its paths, so the fix could not have changed its result. A
 * check with no paths (a whole-program type check) always runs again. No passing run before, or no diff: keeps nothing.
 */
export function keptFrom(checks: Check[], prior: GateRun | undefined, since: string[] | null): GateCheck[] {
  if (!prior || prior.state !== 'pass' || since == null) return [];
  const untouched = scoped(checks, since).skipped.filter((k) => k.paths.length);
  return untouched.flatMap((k) => {
    const was = prior.checks.find((x) => x.run === k.run && x.result !== 'fail');
    return was ? [{ ...was, kept: true }] : [];
  });
}

/** One check's outcome on one head. */
export interface GateCheck {
  run: string;
  /** Its label from factory.json, for the board. */
  name?: string;
  /** pass, fail, or flaky: failed first, then passed when run again. */
  result: 'pass' | 'fail' | 'flaky';
  /** The exit code of its last run (null when it was stopped or could not start). */
  code: number | null;
  /** How long its runs took together, in milliseconds. */
  ms: number;
  /** How many times it ran: 1, or more when it failed and ran again. */
  runs: number;
  /** Passed on this head before and kept by a rerun of the failed checks, without running again. */
  kept?: boolean;
  /** For a failing check: the lines the Builder was sent. */
  excerpt?: string[];
  /** For a failing check: how many lines it printed in all. */
  lines?: number;
  /** For a failing check: what on the machine made it fail (a full disk, Docker down), when its output says so. */
  machine?: string;
}

/** What Gate A found on one head, kept on the card for the board (the gate chip) and the next run. */
export interface GateRun {
  /** The head the checks ran on. */
  sha: string;
  state: 'queued' | 'running' | 'pass' | 'fail';
  at: number;
  end?: number;
  /** The check running now, while `state` is running. */
  current?: string;
  /** Every check this run will run, in order: the board shows one pip each. */
  planned?: string[];
  /** Each planned check's label from factory.json ('' for none), in the same order. */
  names?: string[];
  checks: GateCheck[];
  /** Scoped checks the change touched none of the paths of. */
  skipped: string[];
  /** Files the Builder left uncommitted or untracked (with `strays` on). */
  strays?: string[];
  /** The log file, under .factory/log/, with every line every check printed. */
  log: string;
  /** How many lines the log has, all checks together. */
  logLines?: number;
  /** How many lines the Builder was sent, all failing checks together (0 on a pass: an agent sees one line). */
  sent?: number;
}

// Lines that say what went wrong, in the output of the usual tools: tsc, eslint, prettier, vitest, jest, node:test,
// pytest, ruff, mypy, playwright, go test, cargo. A path with a line number is a place the Builder can go to.
const FAIL =
  /\b(error|errors|fail(?:ed|ure|ures|ing)?|not ok|assert(?:ion)?(?:error)?|expected|received|exception|traceback|panic(?:ked)?|warning|cannot|unable|undefined|timed? ?out|exceeded|over the limit|mismatch|missing)\b|[✗✖×✘]|^\s*E\s{2,}|^\s*>\s+\d+\s*\|/i;
const WHERE = /(?:^|\s|\()(?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.[\]-]+)*\.[a-z]{1,5}[:(]\d+/i;
// Noise that matches FAIL but says nothing: summaries of zero, progress bars, the tool's own banner.
const NOISE = /\b0 (?:errors?|failed|failures?|warnings?)\b|^\s*(?:#|ℹ) (?:fail|todo|skipped|cancelled) 0\s*$/i;

// eslint-disable-next-line no-control-regex -- the escape codes are what is being removed
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
/** The text without terminal colours and with carriage-return progress lines settled to what they ended on. */
export const plain = (text: string) =>
  text
    .replace(ANSI, '')
    .split('\n')
    .map((l) => l.split('\r').filter(Boolean).at(-1) ?? '')
    .join('\n');

/**
 * The lines of a failing check's output worth sending to the Builder: each line that names a failure or a place in
 * the code, with a little context around it, in order, at most `max` lines. Gaps are marked, so the Builder knows
 * lines were left out. A log with no such line (a crash, an unknown tool) sends its last lines instead.
 */
export function failingLines(output: string, max: number): string[] {
  const lines = plain(output).split('\n');
  while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  if (!lines.length) return [];
  if (lines.length <= max) return lines;
  const hit = lines.map((l) => !NOISE.test(l) && (FAIL.test(l) || WHERE.test(l)));
  const keep = new Set<number>();
  const BEFORE = 2,
    AFTER = 4;
  for (let i = 0; i < lines.length && keep.size < max; i++)
    if (hit[i]) for (let j = Math.max(0, i - BEFORE); j <= Math.min(lines.length - 1, i + AFTER); j++) keep.add(j);
  // The tool's own summary (its last lines) says how many failed: always worth the room.
  for (let j = Math.max(0, lines.length - 5); j < lines.length; j++) keep.add(j);
  if (!hit.some(Boolean)) {
    // Nothing looked like a failure: the end of the log is where a crash says why.
    const tail = lines.slice(-max + 1);
    return [`… ${String(lines.length - tail.length)} earlier lines left out`, ...tail];
  }
  const out: string[] = [];
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i > last + 1) out.push(`… ${String(i - last - 1)} lines left out`);
    out.push(lines[i] ?? '');
    last = i;
  }
  if (out.length <= max) return out;
  // Over the cap: the first failures matter most (later ones often follow from them), and the summary closes it.
  const summary = out.slice(-5);
  return [
    ...out.slice(0, max - summary.length - 1),
    `… ${String(out.length - max + 1)} more lines left out`,
    ...summary,
  ];
}

/** Splits the line budget between failing checks: each gets an equal share, at least 20 lines. */
export const shareOf = (max: number, failing: number) => Math.max(20, Math.floor(max / Math.max(1, failing)));

/**
 * What the Builder is sent when the gate fails: one item per failing check, with only its failing lines and where the
 * whole log is. The rest of the run (what passed, what was flaky) is one line, so the Builder knows not to touch it.
 */
export function gateItems(run: GateRun, logPath: string): string[] {
  const items: string[] = [];
  for (const k of run.checks.filter((x) => x.result === 'fail')) {
    const code = k.code == null ? 'it was stopped' : `exit ${String(k.code)}`;
    const shown = k.excerpt?.length ?? 0;
    const all = k.lines ?? shown;
    items.push(
      `Gate A: \`${k.run}\` failed (${code}). ${shown < all ? `The ${String(shown)} failing lines of its ${String(all)}` : 'Its output'}:\n\n\`\`\`\n${(k.excerpt ?? []).join('\n')}\n\`\`\``,
    );
  }
  if (run.strays?.length)
    items.push(
      `Gate A: the worktree has files that are not committed: ${run.strays.map((f) => `\`${f}\``).join(', ')}. Commit the ones the change needs and delete the rest (build output, scratch files).`,
    );
  const ok = run.checks.filter((x) => x.result !== 'fail').map((x) => `\`${x.run}\``);
  if (items.length)
    items.push(
      `The whole log is \`${logPath}\`: read it only if the lines above are not enough. ${ok.length ? `Passed: ${ok.join(', ')}.` : ''} Fix the cause, run the failing command again to check it, commit and push; the gate runs every check again on the new head.`.trim(),
    );
  return items;
}

/** The one line an agent (and the activity) sees about a gate run that passed. */
export function passLine(run: GateRun): string {
  const flaky = run.checks.filter((x) => x.result === 'flaky').map((x) => `\`${x.run}\``);
  const secs = Math.round(run.checks.reduce((s, x) => s + x.ms, 0) / 1000);
  return `Gate A passed on ${run.sha.slice(0, 7)}: ${String(run.checks.length)} check${run.checks.length === 1 ? '' : 's'} in ${String(secs)} s, no tokens spent${flaky.length ? `; flaky (failed, then passed when run again): ${flaky.join(', ')}` : ''}.`;
}

/** Whether the gate already passed on this head: the same commit never runs twice (a review blocker fixed by the owner, a restart). */
export const passedOn = (run: GateRun | undefined, head: string) => !!head && run?.sha === head && run.state === 'pass';

/** The files `git status --porcelain` lists, minus what the factory itself writes into a worktree. */
export function straysOf(porcelain: string, ignore: string[] = []): string[] {
  return porcelain
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').at(-1) ?? '')
    .filter((f) => f && !ignore.some((p) => f === p || f.startsWith(p.endsWith('/') ? p : `${p}/`)));
}

/**
 * What the Builder is told when Gate A owns the checks (ADR 0009): which checks the gate runs after it answers, and to
 * run only the tests for the files it changes while it works, quietly. Every line a command prints is read again on
 * each later turn, so a full suite run by the Builder costs tokens a script spends for free.
 */
export function builderNote(gate: Gate | null): string {
  if (!gate) return '';
  const list = gate.checks
    .map((k) => `- ${k.run}${k.paths.length ? ` (when the change touches ${k.paths.join(', ')})` : ''}`)
    .join('\n');
  return `\n\nGate A runs these checks itself on your pushed head after you answer, and sends you only the lines that fail:\n${list}\nSo don't run them in full while you work. Run only the tests for the files you change (one test file, \`vitest related <files>\`, \`pytest <file>::<test>\`, one e2e spec), with quiet output (a dot or summary reporter, or \`2>&1 | tail -n 40\`): every line a command prints is read again on each of your later turns. Commit and push before you answer.`;
}

/** The verify commands the Verifier still runs: those Gate A did not already pass on this head. */
export const notInGate = <T extends { run: string }>(
  checks: T[],
  gate: Gate | null,
  run: GateRun | undefined,
  head: string,
) => (gate && passedOn(run, head) ? checks.filter((k) => !gate.checks.some((g) => g.run === k.run)) : checks);

/** What the Verifier is told about the gate that passed on the head it checks: not to run those suites again. */
export function verifierNote(gate: Gate | null, run: GateRun | undefined, head: string): string {
  if (!gate || !run || !passedOn(run, head)) return '';
  const ran = run.checks.map((k) => `\`${k.run}\`${k.result === 'flaky' ? ' (flaky: passed when run again)' : ''}`);
  return `\n\nGate A already passed on ${head.slice(0, 7)}, run by the factory: ${ran.join(', ')}. Don't run those again. Record them as one \`ci\` line in \`ran\` and spend your turns on the proof only you can give: each case in the browser and on the wire.`;
}

// A check that failed because of the machine, not the code: the Builder can't fix a full disk or a stopped Docker, so
// these stop for the owner instead of costing a fix round. Only read on a failed run, and only these exact phrases.
const MACHINE: [RegExp, string][] = [
  [/\bENOSPC\b|no space left on device|disk quota exceeded/i, 'the disk is full'],
  [
    /Cannot connect to the Docker daemon|Is the docker daemon running|Docker is not running|docker: command not found/i,
    'Docker is not running',
  ],
  [/\bENOMEM\b|Cannot allocate memory/i, 'the machine ran out of memory'],
  [/\bEMFILE\b|too many open files/i, 'the machine ran out of file handles'],
  [/Could not resolve host|getaddrinfo EAI_AGAIN|Temporary failure in name resolution/i, 'the network is down'],
  [/^local CI could not start:/m, 'local CI could not start'],
];

/** What on the machine made a failed check fail (a full disk, Docker down), or null when it reads like the code. */
export function machineTrouble(output: string): string | null {
  const text = plain(output);
  for (const [re, why] of MACHINE) if (re.test(text)) return why;
  return null;
}
