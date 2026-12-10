// OPS-06: the pure half of the GitHub Projects mirror (src/projects.ts writes it). A Project can still show the work:
// each card's station sets the Project's Status, and text fields such as Story are filled from the card. One way: the
// factory leads, and a change made on the Project is written over at the card's next move.

/** The iterative development template's Status options, by station. */
export const DEFAULT_STATUS: Record<string, string> = {
  Inbox: 'Backlog',
  Plan: 'Ready',
  Build: 'In progress',
  Review: 'In review',
  Verify: 'In review',
  Merge: 'In review',
  Done: 'Done',
};
export interface ProjectConfig {
  owner: string;
  number: number;
  /** Station -> the Status option it sets. */
  status: Record<string, string>;
  /** Text field -> a template: {code}, {title}, {number}, {column}, {pr}. */
  fields: Record<string, string>;
}
const STATIONS = ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];

/** Checks `project` as factory.json writes it; errors keyed by field. */
export function checkProject(raw: unknown): { errors: Record<string, string>; project: ProjectConfig | null } {
  if (raw == null) return { errors: {}, project: null };
  const errors: Record<string, string> = {};
  const p = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const owner = typeof p.owner === 'string' ? p.owner.trim() : '';
  if (!/^[\w-]+$/.test(owner)) errors.owner = 'The user or organization that owns the Project, like GuilhermeCampano.';
  const number = Number(p.number);
  if (!Number.isInteger(number) || number < 1) errors.number = 'The Project’s number, from its address (…/projects/9).';
  const status = { ...DEFAULT_STATUS };
  if (p.status && typeof p.status === 'object')
    for (const [k, v] of Object.entries(p.status as Record<string, unknown>)) {
      if (!STATIONS.includes(k)) errors[`status.${k}`] = `Not a station: use ${STATIONS.join(', ')}.`;
      else if (typeof v === 'string' && v.trim()) status[k] = v.trim();
    }
  const fields: Record<string, string> = {};
  if (p.fields && typeof p.fields === 'object')
    for (const [k, v] of Object.entries(p.fields as Record<string, unknown>)) if (typeof v === 'string') fields[k] = v;
  if (Object.keys(errors).length) return { errors, project: null };
  return { errors, project: { owner, number, status, fields } };
}

export interface MirrorCard {
  number: number;
  column: string;
  code: string;
  title: string;
  pr?: number | null;
}
/** The field values a card's Project item should hold. */
export function valuesFor(c: MirrorCard, p: ProjectConfig): Record<string, string> {
  const fill = (t: string) =>
    t
      .replaceAll('{code}', c.code)
      .replaceAll('{title}', c.title)
      .replaceAll('{number}', String(c.number))
      .replaceAll('{column}', c.column)
      .replaceAll('{pr}', c.pr ? `#${String(c.pr)}` : '')
      .trim();
  const out: Record<string, string> = {};
  const status = p.status[c.column];
  if (status) out.Status = status;
  for (const [k, t] of Object.entries(p.fields)) out[k] = fill(t);
  return out;
}
/** The cards whose item differs from what was last written (`done`: number -> the values' key). */
export function mirrorChanges(
  cards: MirrorCard[],
  done: Record<string, string>,
  p: ProjectConfig,
): { number: number; values: Record<string, string>; key: string }[] {
  return cards.flatMap((c) => {
    const values = valuesFor(c, p);
    const key = JSON.stringify(values);
    return done[String(c.number)] === key ? [] : [{ number: c.number, values, key }];
  });
}
