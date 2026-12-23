// Holding a card that shares files (ADR 0009): stories that change the same files, built at once, kept forcing merges
// of the base and full CI runs again and again (Saolora's PLAY epic). With factory.json `holdSharedFiles`, a card
// waits before Build while a card already building or further on changes a file its spec's code map names. A file a
// `conflicts` rule settles does not count: its conflict costs nothing. Pure: the pipeline gives it the files.
import { matches } from './checks.js';
import { ruleFor, type ConflictRule } from './conflicts.js';

const norm = (p: string) => p.replace(/^\.\//, '').replace(/\/+$/, '');
/** Whether two paths from a code map or a diff name the same file: equal, one a folder of the other, or a glob match. */
export function samePath(a: string, b: string): boolean {
  const x = norm(a),
    y = norm(b);
  if (!x || !y) return false;
  if (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)) return true;
  return (/[*?]/.test(x) && matches(y, x)) || (/[*?]/.test(y) && matches(x, y));
}

/** The cards in flight this card's files overlap with, and the files they share; settled-by-rule files left out. */
export function sharedWith(
  mine: string[],
  others: { number: number; files: string[] }[],
  rules: ConflictRule[] = [],
): { number: number; files: string[] }[] {
  const own = mine.filter((f) => !ruleFor(norm(f), rules));
  return others.flatMap((o) => {
    const files = o.files.filter((f) => !ruleFor(norm(f), rules) && own.some((m) => samePath(m, f)));
    return files.length ? [{ number: o.number, files: [...new Set(files)] }] : [];
  });
}

/** The line the card and the activity show while it waits. */
export const holdLine = (held: { number: number; files: string[] }[]) =>
  `Waiting to build: it changes ${held
    .map((h) => `${h.files.map((f) => `\`${f}\``).join(', ')} with #${String(h.number)}`)
    .join(
      '; ',
    )}. It builds once ${held.length === 1 ? 'that card is' : 'those cards are'} merged, so neither has to merge the other's changes.`;
