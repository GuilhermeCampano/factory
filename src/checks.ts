// Path-scoped checks: a `verify` or `setup` entry may name the paths it is for, so a change runs only the checks it
// needs (`{ "run": "cd apps/api && uv run pytest", "paths": ["apps/api/**"] }` runs only when the change touches the
// API). An entry without paths always runs. The board edits them one per line, a scoped one as `[apps/api/**] <cmd>`.
// Pure: the pipeline gives it the changed files.

export type CheckEntry = string | { run: string; paths?: string[] };
export interface Check {
  run: string;
  paths: string[];
  /** A short label for the board ("Unit tests"); the command when unset. */
  name?: string;
}

/** Every form the config allows, as checks: a string, a list of strings and objects, or nothing. */
export function checksOf(v: unknown): Check[] {
  const list = Array.isArray(v) ? (v as unknown[]) : typeof v === 'string' && v.trim() ? [v] : [];
  return list.flatMap((x): Check[] => {
    if (typeof x === 'string') return x.trim() ? [{ run: x.trim(), paths: [] }] : [];
    if (x && typeof x === 'object' && typeof (x as { run?: unknown }).run === 'string') {
      const o = x as { run: string; paths?: unknown; name?: unknown };
      const paths = Array.isArray(o.paths) ? o.paths.filter((p): p is string => typeof p === 'string' && !!p) : [];
      const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : undefined;
      return [{ run: o.run.trim(), paths, ...(name ? { name } : {}) }];
    }
    return [];
  });
}

/** A glob as a regular expression: `**` any path (and `dir/**` the folder itself), `*` within one segment, `?` one character. */
export function globRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] ?? '';
    if (ch === '/' && glob.slice(i) === '/**') {
      re += '(?:/.*)?'; // `dir/**` is the folder and everything in it
      break;
    }
    if (ch === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export const matches = (file: string, glob: string) =>
  globRe(glob.replace(/^\.\//, '')).test(file.replace(/^\.\//, ''));

/** Whether a check runs for these files: always when it names no paths, else when any file matches one. */
export const applies = (c: Check, files: string[]) =>
  !c.paths.length || files.some((f) => c.paths.some((g) => matches(f, g)));

/** The checks to run for these files, and the scoped ones they leave out. */
export function scoped(checks: Check[], files: string[]): { run: Check[]; skipped: Check[] } {
  return { run: checks.filter((c) => applies(c, files)), skipped: checks.filter((c) => !applies(c, files)) };
}

/** One line per check, for an agent's prompt: the command, and when it runs. */
export function describe(checks: Check[]): string {
  return checks
    .map((c) => (c.paths.length ? `${c.run}   (only when the change touches ${c.paths.join(', ')})` : c.run))
    .join('\n');
}

/** The checks for the files a change touches, for the Verifier or a fix: what runs, and what was left out and why. */
export function forChange(checks: Check[], files: string[]): string {
  const s = scoped(checks, files);
  const lines = s.run.map((c) => c.run);
  if (s.skipped.length)
    lines.push(
      '',
      `Not run, the change touches none of their paths: ${s.skipped.map((c) => `\`${c.run}\` (${c.paths.join(', ')})`).join(', ')}`,
    );
  return lines.join('\n');
}

/** The board's lines: `cmd`, or `[glob, glob] cmd` for a scoped check. */
export const toLines = (checks: Check[]) =>
  checks.map((c) => (c.paths.length ? `[${c.paths.join(', ')}] ${c.run}` : c.run));

/** The board's lines back to the file's form: a string for an unscoped check, an object for a scoped one. */
export function fromLines(lines: string[]): CheckEntry[] {
  return lines
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      // `[ -f x ]` is a shell test, not paths: paths start right after the bracket.
      const m = /^\[(\S[^\]]*)\]\s+(\S.*)$/.exec(l);
      if (!m) return l;
      const paths = (m[1] ?? '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      return { run: (m[2] ?? '').trim(), paths };
    });
}
