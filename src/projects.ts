// OPS-06: mirrors the board to a GitHub Project (factory.json `project`), one way. After each tick, a card whose
// station or fields changed gets its Project item added if needed, then its Status and text fields set. Projects are
// GraphQL only, through `gh api graphql`. A failure is logged once and tried again at the next tick.
import { record } from './activity.js';
import { cfg } from './config.js';
import { epics, features, gh } from './github.js';
import {
  checkProject,
  fightingWorkflows,
  mirrorChanges,
  parentColumn,
  type Iteration,
  type MirrorCard,
  type ProjectConfig,
} from './mirror.js';
import { save, state } from './state.js';
import { errText } from './types.js';

interface Field {
  id: string;
  name: string;
  options?: { id: string; name: string }[];
  /** An iteration field: the iterations still to come or running, and the finished ones. */
  configuration?: { iterations: Iteration[]; completedIterations: Iteration[] };
}
interface Meta {
  id: string;
  fields: Field[];
}
let meta: Meta | null = null;
let metaKey = '';
let lastError = '';
let running = false;

const graphql = async <T>(q: string, vars: Record<string, string | number>): Promise<T> => {
  const args = ['api', 'graphql', '-f', `query=${q}`];
  for (const [k, v] of Object.entries(vars)) args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${String(v)}`);
  const out = JSON.parse(await gh(...args)) as { data?: T; errors?: { message: string }[] };
  if (out.errors?.length) throw new Error(out.errors.map((e) => e.message).join('; '));
  if (!out.data) throw new Error('GitHub gave no data.');
  return out.data;
};

const META = `query($owner: String!, $number: Int!) {
  repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) { id
    fields(first: 50) { nodes { ... on ProjectV2FieldCommon { id name }
      ... on ProjectV2SingleSelectField { options { id name } }
      ... on ProjectV2IterationField { configuration {
        iterations { id title startDate duration } completedIterations { id title startDate duration } } } } } } } } }`;
async function projectMeta(p: ProjectConfig): Promise<Meta> {
  const key = `${p.owner}/${String(p.number)}`;
  if (meta && metaKey === key) return meta;
  const d = await graphql<{ repositoryOwner: { projectV2: { id: string; fields: { nodes: Field[] } } | null } | null }>(
    META,
    { owner: p.owner, number: p.number },
  );
  const pr = d.repositoryOwner?.projectV2;
  if (!pr)
    throw new Error(`No Project ${String(p.number)} for ${p.owner}, or gh can't read it (it needs the project scope).`);
  meta = { id: pr.id, fields: pr.fields.nodes.filter((f) => f.id) };
  metaKey = key;
  await warnWorkflows(pr.id, key);
  return meta;
}

// Which Projects were already checked for workflows that set Status, so the warning is logged once per start.
const checkedWorkflows = new Set<string>();
/** Logs once when the Project's own Status workflows are on: they move items on GitHub's events, and the mirror
 * writes over them at the card's next move, so Status flips between the two. Only a warning: the mirror still runs.
 * A failure to read them (an older GitHub, a missing scope) is ignored. */
async function warnWorkflows(id: string, key: string) {
  if (checkedWorkflows.has(key)) return;
  checkedWorkflows.add(key);
  try {
    const d = await graphql<{ node: { workflows: { nodes: { name: string; enabled: boolean }[] } } | null }>(
      'query($id: ID!) { node(id: $id) { ... on ProjectV2 { workflows(first: 50) { nodes { name enabled } } } } }',
      { id },
    );
    const on = fightingWorkflows(d.node?.workflows.nodes ?? []);
    if (on.length)
      record(
        'factory',
        `GitHub Project ${key}: turn off its workflows that set Status (${on.join(', ')}). The board sets Status, and they move items back.`,
        { kind: 'error' },
      );
  } catch {
    // Reading workflows is a courtesy check; the mirror works without it.
  }
}

async function itemFor(m: Meta, n: number): Promise<string> {
  const mir = (state.mirror ??= { items: {}, done: {} });
  const known = mir.items[String(n)];
  if (known) return known;
  const [owner = '', name = ''] = cfg.repo.split('/');
  const d = await graphql<{ repository: { issue: { id: string } | null } }>(
    'query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { issue(number: $n) { id } } }',
    { owner, name, n },
  );
  if (!d.repository.issue) throw new Error(`#${String(n)} is not an issue of ${cfg.repo}.`);
  const add = await graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
    'mutation($p: ID!, $c: ID!) { addProjectV2ItemById(input: { projectId: $p, contentId: $c }) { item { id } } }',
    { p: m.id, c: d.repository.issue.id },
  );
  mir.items[String(n)] = add.addProjectV2ItemById.item.id;
  save();
  return add.addProjectV2ItemById.item.id;
}

async function setField(m: Meta, item: string, name: string, value: string) {
  const f = m.fields.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!f) throw new Error(`The Project has no field named ${name}.`);
  let v: string;
  if (f.configuration) {
    // An iteration is written by its id (valuesFor gives the id of one the field has).
    if (![...f.configuration.iterations, ...f.configuration.completedIterations].some((i) => i.id === value))
      throw new Error(`${name} has no iteration ${value}.`);
    v = `{ iterationId: ${JSON.stringify(value)} }`;
  } else if (f.options) {
    const o = f.options.find((x) => x.name.toLowerCase() === value.toLowerCase());
    if (!o) throw new Error(`${name} has no option ${value}: it has ${f.options.map((x) => x.name).join(', ')}.`);
    v = `{ singleSelectOptionId: "${o.id}" }`;
  } else v = `{ text: ${JSON.stringify(value)} }`;
  await graphql(
    `mutation($p: ID!, $i: ID!, $f: ID!) { updateProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f, value: ${v} }) { projectV2Item { id } } }`,
    { p: m.id, i: item, f: f.id },
  );
}

/** Empties a field the mirror wrote before, now that its value is gone (a triage label removed, say). */
async function clearField(m: Meta, item: string, name: string) {
  const f = m.fields.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!f) return;
  await graphql(
    'mutation($p: ID!, $i: ID!, $f: ID!) { clearProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f }) { projectV2Item { id } } }',
    { p: m.id, i: item, f: f.id },
  );
}

/** Whether the Project has a single-select field `name` with option `value`: a rating is written only then, so a
 * Project without Priority, or a P3 the template lacks, is left alone instead of reported at every pass. */
function hasOption(m: Meta, name: string, value: string): boolean {
  const f = m.fields.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return !!f?.options?.some((o) => o.name.toLowerCase() === value.toLowerCase());
}

/** The Project's iterations, finished ones included, or null when the mirror leaves the iteration alone: turned off,
 * or the default field on a Project that has none. A field named in factory.json must exist and be an iteration. */
function iterationsOf(m: Meta, p: ProjectConfig): Iteration[] | null {
  if (!p.iteration) return null;
  const name = p.iteration.field.toLowerCase();
  const f = m.fields.find((x) => x.name.toLowerCase() === name);
  if (!f?.configuration) {
    if (!p.iteration.explicit) return null;
    throw new Error(
      f
        ? `${p.iteration.field} is not an iteration field.`
        : `The Project has no iteration field named ${p.iteration.field}.`,
    );
  }
  return [...f.configuration.completedIterations, ...f.configuration.iterations];
}

/** One pass: every card whose values changed since the last write. `cards` are the board's summaries. */
export async function mirrorBoard(cards: MirrorCard[]) {
  const { project } = checkProject(cfg.project);
  if (!project || running) return;
  running = true;
  const mir = (state.mirror ??= { items: {}, done: {} });
  try {
    const m = await projectMeta(project);
    const iterations = iterationsOf(m, project);
    // A Status without the Waiting option (the template has none): a stopped card keeps its station's Status.
    const { Waiting, ...stations } = project.status;
    const p = Waiting && !hasOption(m, 'Status', Waiting) ? { ...project, status: stations } : project;
    for (const ch of mirrorChanges(cards, mir.done, p, iterations)) {
      const item = await itemFor(m, ch.number);
      const before = JSON.parse(mir.done[String(ch.number)] ?? '{}') as Record<string, string>;
      for (const [k, v] of Object.entries(ch.values))
        if (v) {
          if (!(k in project.ratings && !hasOption(m, k, v))) await setField(m, item, k, v);
        } else if (before[k]) await clearField(m, item, k); // a label taken off: the Project lets go of it too
      mir.done[String(ch.number)] = ch.key;
      save();
    }
    lastError = '';
  } catch (e) {
    const why = errText(e);
    if (why !== lastError) record('factory', `Couldn't update the GitHub Project: ${why}`, { kind: 'error' });
    lastError = why;
    meta = null; // read the fields again next time: the owner may have fixed them
  } finally {
    running = false;
  }
}
/** The board's cards, as the mirror sees them, plus merged cards whose issue already closed (so Done is written). */
export function mirrorCards(
  summaries: {
    number: number;
    column: string;
    code?: string;
    title: string;
    pr?: number | null;
    priority?: string;
    size?: string;
    waiting?: unknown;
    error?: string | null;
  }[],
): MirrorCard[] {
  const out: MirrorCard[] = summaries
    .filter((c) => c.column !== 'Closed')
    .map((c) => ({
      number: c.number,
      // A card whose issue was closed without merging shows Done, as GitHub's own "Item closed" would set it.
      column: state.cards[c.number]?.closedAt ? 'Done' : c.column,
      waiting: !!c.waiting || !!c.error,
      code: c.code ?? '',
      title: c.title,
      pr: c.pr ?? null,
      doneAt: state.cards[c.number]?.doneAt ?? null,
      priority: c.priority ?? '',
      size: c.size ?? '',
    }));
  for (const c of Object.values(state.cards))
    if (c.stage === 'done' && !out.some((x) => x.number === c.number))
      out.push({
        number: c.number,
        column: 'Done',
        code: c.code,
        title: c.title,
        pr: c.pr ?? null,
        doneAt: c.doneAt ?? null,
      });
  // Epics and features are never cards, but the Project shows them too, moving with their stories. A feature whose
  // journey runs is a card, and shows as one.
  const taken = (n: number) => !!state.cards[n];
  for (const e of epics)
    if (!out.some((x) => x.number === e.number))
      out.push({
        number: e.number,
        column: parentColumn(e.stories, taken),
        code: e.code,
        title: e.title,
        parent: true,
      });
  for (const f of features) {
    if (out.some((x) => x.number === f.number)) continue;
    const known = epics.flatMap((e) => e.stories);
    const stories = f.stories.map((n) => ({ number: n, closed: !!known.find((s) => s.number === n)?.closed }));
    out.push({ number: f.number, column: parentColumn(stories, taken), code: '', title: f.title, parent: true });
  }
  return out;
}
