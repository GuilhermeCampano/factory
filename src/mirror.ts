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
  // Not a station: a card stopped for the owner (a question, an approval, an error). Written only when the Project's
  // Status has this option; otherwise the card keeps its station's.
  Waiting: 'Blocked',
};
export interface IterationConfig {
  /** The Project's iteration field. */
  field: string;
  /** The first station whose cards get an iteration; earlier ones stay in the backlog. */
  from: string;
  /** Set in factory.json: a Project without the field is an error. The default is quietly left out instead. */
  explicit: boolean;
}
export interface ProjectConfig {
  owner: string;
  number: number;
  /** Station -> the Status option it sets. */
  status: Record<string, string>;
  /** Field -> a template: {code}, {title}, {number}, {column}, {pr}, {priority}, {size}. */
  fields: Record<string, string>;
  /** Which iteration a card is in; null when turned off (`iteration: false`). */
  iteration: IterationConfig | null;
  /** Single-select fields filled from the card's triage labels (Priority from P0..P3, Size from size:XS..XL), each
   * only when the Project has that field and option; empty when turned off (`ratings: false`). */
  ratings: Record<string, string>;
}
/** The iterative development template's Priority and Size fields, from the labels triage adds. */
export const DEFAULT_RATINGS: Record<string, string> = { Priority: '{priority}', Size: '{size}' };
const STATIONS = ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];
/** The Status keys factory.json may set: each station, and `Waiting` for a card stopped for the owner. */
const STATUS_KEYS = [...STATIONS, 'Waiting'];
/** The iterative development template's iteration field, set from Plan on: its Current iteration view shows a card
 * from the moment the crew takes it. */
export const DEFAULT_ITERATION = { field: 'Iteration', from: 'Plan' };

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
      if (!STATUS_KEYS.includes(k)) errors[`status.${k}`] = `Not a station: use ${STATUS_KEYS.join(', ')}.`;
      else if (typeof v === 'string' && v.trim()) status[k] = v.trim();
    }
  const fields: Record<string, string> = {};
  if (p.fields && typeof p.fields === 'object')
    for (const [k, v] of Object.entries(p.fields as Record<string, unknown>)) if (typeof v === 'string') fields[k] = v;
  let iteration: IterationConfig | null = { ...DEFAULT_ITERATION, explicit: false };
  if (p.iteration === false) iteration = null;
  else if (p.iteration && typeof p.iteration === 'object') {
    const it = p.iteration as Record<string, unknown>;
    const field = typeof it.field === 'string' && it.field.trim() ? it.field.trim() : DEFAULT_ITERATION.field;
    const from = typeof it.from === 'string' ? it.from : DEFAULT_ITERATION.from;
    if (!STATIONS.includes(from)) errors['iteration.from'] = `Not a station: use ${STATIONS.join(', ')}.`;
    iteration = { field, from, explicit: true };
  } else if (p.iteration !== undefined) errors.iteration = 'false, or { "field": "Iteration", "from": "Plan" }.';
  if (p.ratings !== undefined && typeof p.ratings !== 'boolean') errors.ratings = 'true or false.';
  // A field the owner fills with their own template is theirs, not a rating.
  const ratings =
    p.ratings === false ? {} : Object.fromEntries(Object.entries(DEFAULT_RATINGS).filter(([k]) => !(k in fields)));
  if (Object.keys(errors).length) return { errors, project: null };
  return { errors, project: { owner, number, status, fields, iteration, ratings } };
}

export interface MirrorCard {
  number: number;
  column: string;
  code: string;
  title: string;
  pr?: number | null;
  /** When the card reached Done (ms), so it stays in the iteration it was finished in. */
  doneAt?: number | null;
  /** From its labels: P0..P3 and XS..XL, or ''. */
  priority?: string;
  size?: string;
  /** Stopped for the owner: a question, an approval or an error. */
  waiting?: boolean;
  /** An epic or a feature that is not a card: it shows on the Project with a station from its stories, no iteration. */
  parent?: boolean;
}
/**
 * The station an epic or a feature shows on the Project, from its stories: Done once every one is closed, Build
 * (in progress) once the factory took any of them or one closed, otherwise the Inbox (backlog).
 */
export function parentColumn(stories: { number: number; closed: boolean }[], taken: (n: number) => boolean): string {
  if (stories.length && stories.every((s) => s.closed)) return 'Done';
  return stories.some((s) => s.closed || taken(s.number)) ? 'Build' : 'Inbox';
}
export interface Iteration {
  id: string;
  title?: string;
  /** YYYY-MM-DD, the first day. */
  startDate: string;
  /** Days. */
  duration: number;
}
/** The iteration whose days hold `t` (UTC), or null before the first one and after the last. */
export function iterationAt(iterations: Iteration[], t: number): Iteration | null {
  return (
    iterations.find((i) => {
      const start = Date.parse(`${i.startDate}T00:00:00Z`);
      return t >= start && t < start + i.duration * 86_400_000;
    }) ?? null
  );
}
/** Which iteration a card belongs in: none before `from`; a finished card's own iteration; otherwise the one running
 * now, so a card still in flight moves on with the board when an iteration ends. */
export function iterationFor(
  c: MirrorCard,
  it: IterationConfig,
  iterations: Iteration[],
  now: number,
): Iteration | null {
  if (STATIONS.indexOf(c.column) < STATIONS.indexOf(it.from)) return null;
  return iterationAt(iterations, c.column === 'Done' && c.doneAt ? c.doneAt : now);
}
/** The field values a card's Project item should hold. With `iterations` (the Project's, when it has the field) the
 * iteration field gets the id of the card's iteration. An empty value is never written: the mirror clears the field
 * only when it wrote a value there before (src/projects.ts). */
export function valuesFor(
  c: MirrorCard,
  p: ProjectConfig,
  iterations?: Iteration[] | null,
  now = Date.now(),
): Record<string, string> {
  const fill = (t: string) =>
    t
      .replaceAll('{code}', c.code)
      .replaceAll('{title}', c.title)
      .replaceAll('{number}', String(c.number))
      .replaceAll('{column}', c.column)
      .replaceAll('{pr}', c.pr ? `#${String(c.pr)}` : '')
      .replaceAll('{priority}', c.priority ?? '')
      .replaceAll('{size}', c.size ?? '')
      .trim();
  const out: Record<string, string> = {};
  const status = (c.waiting && p.status.Waiting) || p.status[c.column];
  if (status) out.Status = status;
  for (const [k, t] of Object.entries(p.ratings)) out[k] = fill(t);
  for (const [k, t] of Object.entries(p.fields)) out[k] = fill(t);
  if (p.iteration && iterations && !c.parent)
    out[p.iteration.field] = iterationFor(c, p.iteration, iterations, now)?.id ?? '';
  return out;
}
/** The cards whose item differs from what was last written (`done`: number -> the values' key). */
export function mirrorChanges(
  cards: MirrorCard[],
  done: Record<string, string>,
  p: ProjectConfig,
  iterations?: Iteration[] | null,
  now = Date.now(),
): { number: number; values: Record<string, string>; key: string }[] {
  return cards.flatMap((c) => {
    const values = valuesFor(c, p, iterations, now);
    const key = JSON.stringify(values);
    return done[String(c.number)] === key ? [] : [{ number: c.number, values, key }];
  });
}

/** GitHub's built-in Project workflows that set Status on their own events (an item closed, a PR linked or merged,
 * a review): while one is on, it and the mirror fight over Status. "Item added to project" is left out: it sets
 * Backlog, which is what the mirror writes for the Inbox. */
export const STATUS_WORKFLOWS = [
  'Item closed',
  'Item reopened',
  'Pull request linked to issue',
  'Pull request merged',
  'Code changes requested',
  'Code review approved',
];
/** The enabled workflows that fight the mirror, in GitHub's order. */
export function fightingWorkflows(workflows: { name: string; enabled: boolean }[]): string[] {
  const names = STATUS_WORKFLOWS.map((n) => n.toLowerCase());
  return workflows.filter((w) => w.enabled && names.includes(w.name.toLowerCase())).map((w) => w.name);
}
