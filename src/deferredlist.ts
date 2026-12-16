// The pure part of deferred work (docs/format/deferred.md): what a spec lists under `## Deferred items` and what it
// leaves out. No config, state or git, so tests and the validator can import it without a repo (src/deferred.ts does
// the rest).
import { sectionsOf } from './spec.js';

export interface Item {
  id: string;
  file: string; // relative to the repo
  status: string;
  where: string;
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
