// Mechanical conflicts (ADR 0009): when the base branch is merged into a card's branch, conflicts in files that have a
// rule (screenshot baselines, a size-limit file, a changelog) are settled by that rule instead of going to an LLM. A
// conflict in any other file is the Builder's: it is a real code conflict. Pure: src/mergebase.ts does the git work.
import { matches } from './checks.js';

/** How a conflicted file is settled: the base's version, the branch's, both sides' lines, or a command after the base's. */
export type Take = 'base' | 'branch' | 'both';
export interface ConflictRule {
  /** Globs of the files the rule settles. */
  paths: string[];
  take: Take;
  /** Run in the worktree after the files are settled, such as a script that regenerates them; placeholder {files}. */
  run?: string;
}

/** The rules from factory.json, keeping only well-formed ones. */
export function rulesOf(v: unknown): ConflictRule[] {
  if (!Array.isArray(v)) return [];
  return (v as unknown[]).flatMap((x): ConflictRule[] => {
    if (!x || typeof x !== 'object') return [];
    const o = x as { paths?: unknown; take?: unknown; run?: unknown };
    const paths = Array.isArray(o.paths) ? o.paths.filter((p): p is string => typeof p === 'string' && !!p) : [];
    const take = o.take === 'base' || o.take === 'branch' || o.take === 'both' ? o.take : null;
    if (!paths.length || !take) return [];
    return [{ paths, take, ...(typeof o.run === 'string' && o.run.trim() ? { run: o.run.trim() } : {}) }];
  });
}

/** The first rule whose paths match the file, or null. */
export const ruleFor = (file: string, rules: ConflictRule[]) =>
  rules.find((r) => r.paths.some((g) => matches(file, g))) ?? null;

/** Which conflicted files a rule settles, and which are left for the Builder. */
export function settle(files: string[], rules: ConflictRule[]) {
  const settled: { file: string; rule: ConflictRule }[] = [];
  const left: string[] = [];
  for (const f of files) {
    const rule = ruleFor(f, rules);
    if (rule) settled.push({ file: f, rule });
    else left.push(f);
  }
  return { settled, left };
}

/** The commands a rule runs once for all its files: each `run` once, with {files} filled in, shell-quoted. */
export function commandsFor(settled: { file: string; rule: ConflictRule }[]): string[] {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const byRun = new Map<string, string[]>();
  for (const { file, rule } of settled) if (rule.run) byRun.set(rule.run, [...(byRun.get(rule.run) ?? []), file]);
  return [...byRun].map(([run, files]) => run.replaceAll('{files}', files.map(q).join(' ')));
}

/** One line for the activity: which files were settled by which rule. */
export function settledLine(base: string, settled: { file: string; rule: ConflictRule }[]): string {
  const by = new Map<Take, string[]>();
  for (const s of settled) by.set(s.rule.take, [...(by.get(s.rule.take) ?? []), s.file]);
  const words: Record<Take, string> = {
    base: `took ${base}'s`,
    branch: "kept the branch's",
    both: 'kept both sides in',
  };
  const parts = [...by].map(([take, files]) => `${words[take]} ${files.map((f) => `\`${f}\``).join(', ')}`);
  return `Merged ${base} and settled its conflicts by rule: ${parts.join('; ')}.`;
}

/** What the Builder is told about a conflict no rule settles. */
export const conflictItem = (base: string, left: string[]) =>
  `The branch conflicts with ${base} in ${left.map((f) => `\`${f}\``).join(', ')}: merge origin/${base} into it, resolve those conflicts, and run the failing checks again.`;
