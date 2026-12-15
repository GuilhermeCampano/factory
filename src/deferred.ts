// The deferred-work log (docs/format/deferred.md): one `docs/deferred/DW-<n>.md` per problem a review set aside.
// The factory writes new items on the story's branch when a review round ends, checks that a spec lists the open
// items its code map touches, and marks the ones a story takes in as resolved at hand-off.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, sh } from './config.js';
import { readFrontmatter, setFields } from './format.js';
import { sectionsOf } from './spec.js';
import { save, state } from './state.js';
import type { Card } from './types.js';
import { placeOf } from './places.js';

export const DIR = 'docs/deferred';
const ID = /^DW-([1-9]\d*)\.md$/;

export interface Item {
  id: string;
  file: string; // relative to the repo
  status: string;
  where: string;
}

/** The items in a checkout's `docs/deferred/`. */
export function readItems(root: string): Item[] {
  const dir = path.join(root, DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => ID.test(f))
    .map((f) => {
      const data = readFrontmatter(fs.readFileSync(path.join(dir, f), 'utf8')).data ?? {};
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      return { id: f.slice(0, -3), file: `${DIR}/${f}`, status: str(data.status), where: str(data.where) };
    });
}

/** The next free id: after the highest on the base branch, in this worktree, and any the factory gave out before. */
export async function nextId(c: Card): Promise<number> {
  const onBase = await sh('git', ['ls-tree', '--name-only', `origin/${cfg.base}`, `${DIR}/`], c.worktree).catch(
    () => '',
  );
  const here = fs.existsSync(path.join(c.worktree, DIR)) ? fs.readdirSync(path.join(c.worktree, DIR)) : [];
  const highest = [...onBase.split('\n').map((l) => path.basename(l)), ...here]
    .map((f) => Number(ID.exec(f)?.[1] ?? 0))
    .reduce((a, b) => Math.max(a, b), 0);
  const n = Math.max(highest + 1, state.deferredNext ?? 1);
  state.deferredNext = n + 1;
  save();
  return n;
}

const title = (text: string) => {
  const first = text.split(/(?<=[.!?])\s/)[0]?.trim() ?? text;
  const t = first.replace(/[.!?]$/, '');
  return t.length > 70 ? `${t.slice(0, 67).trimEnd()}...` : t;
};

/** Writes a new open item in the card's worktree and returns its id and path. */
export async function writeItem(
  c: Card,
  f: { bucket: string; text: string; where?: string; settle?: string },
  round: number,
  today: string,
): Promise<{ id: string; file: string }> {
  const id = `DW-${await nextId(c)}`;
  const file = `${DIR}/${id}.md`;
  const { where, note } = placeOf(f.where);
  const fields = [
    'format: factory/deferred@1',
    `id: ${id}`,
    `kind: ${f.bucket === 'pre-existing' ? 'pre-existing' : 'deferred'}`,
    'status: open',
    `found: '#${c.pr ?? 0}'`,
    `round: ${round}`,
    ...(where ? [`where: ${where}`] : []),
    `created: ${today}`,
    `updated: ${today}`,
  ];
  const settle = f.settle?.trim() || 'The review did not say: decide when a story touches it.';
  fs.mkdirSync(path.join(c.worktree, DIR), { recursive: true });
  fs.writeFileSync(
    path.join(c.worktree, file),
    `---\n${fields.join('\n')}\n---\n# ${id}: ${title(f.text)}\n\n## Problem\n${f.text.trim()}${note}\n\n## Settles it\n${settle}\n`,
  );
  return { id, file };
}

/** The ids a spec lists under `## Deferred items`, and which of them it takes in. */
export function listed(spec: string): { all: Set<string>; takenIn: string[] } {
  // One entry per `- ` line, with its indented continuation lines joined on: a wrapped entry (Prettier, an editor)
  // may break between "taken" and "in".
  const lines: string[] = [];
  for (const l of (sectionsOf(spec)['Deferred items'] ?? '').split('\n')) {
    const last = lines.at(-1);
    if (/^\s+\S/.test(l) && last?.startsWith('- ')) lines[lines.length - 1] = `${last} ${l.trim()}`;
    else lines.push(l.trim());
  }
  const all = new Set<string>();
  const takenIn: string[] = [];
  for (const l of lines) {
    const m = /^- (DW-\d+)\b.*?:\s*(taken in|left)\b/i.exec(l);
    if (!m?.[1]) continue;
    all.add(m[1]);
    if (m[2]?.toLowerCase() === 'taken in') takenIn.push(m[1]);
  }
  return { all, takenIn };
}

/** Open items whose `where` file the spec's code map names, but which its `## Deferred items` leaves out. */
export function missingFromSpec(spec: string, items: Item[]): Item[] {
  const map = sectionsOf(spec)['Code map'] ?? '';
  const { all } = listed(spec);
  return items.filter((i) => {
    const file = i.where.replace(/:\d+$/, '');
    return i.status === 'open' && file && map.includes(file) && !all.has(i.id);
  });
}

/** At hand-off: each item the spec takes in is marked resolved by the card's PR. Returns the files it changed. */
export function resolveTakenIn(c: Card, spec: string, today: string): string[] {
  const changed: string[] = [];
  for (const id of listed(spec).takenIn) {
    const file = `${DIR}/${id}.md`;
    const abs = path.join(c.worktree, file);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    if (readFrontmatter(text).data?.status !== 'open') continue;
    fs.writeFileSync(abs, setFields(text, { status: 'resolved', resolved: `#${c.pr ?? 0}`, updated: today }));
    changed.push(file);
  }
  return changed;
}
