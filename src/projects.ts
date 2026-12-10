// OPS-06: mirrors the board to a GitHub Project (factory.json `project`), one way. After each tick, a card whose
// station or fields changed gets its Project item added if needed, then its Status and text fields set. Projects are
// GraphQL only, through `gh api graphql`. A failure is logged once and tried again at the next tick.
import { record } from './activity.js';
import { cfg } from './config.js';
import { gh } from './github.js';
import { checkProject, mirrorChanges, type MirrorCard, type ProjectConfig } from './mirror.js';
import { save, state } from './state.js';
import { errText } from './types.js';

interface Field {
  id: string;
  name: string;
  options?: { id: string; name: string }[];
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
      ... on ProjectV2SingleSelectField { options { id name } } } } } } } }`;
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
  return meta;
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
  if (f.options) {
    const o = f.options.find((x) => x.name.toLowerCase() === value.toLowerCase());
    if (!o) throw new Error(`${name} has no option ${value}: it has ${f.options.map((x) => x.name).join(', ')}.`);
    v = `{ singleSelectOptionId: "${o.id}" }`;
  } else v = `{ text: ${JSON.stringify(value)} }`;
  await graphql(
    `mutation($p: ID!, $i: ID!, $f: ID!) { updateProjectV2ItemFieldValue(input: { projectId: $p, itemId: $i, fieldId: $f, value: ${v} }) { projectV2Item { id } } }`,
    { p: m.id, i: item, f: f.id },
  );
}

/** One pass: every card whose values changed since the last write. `cards` are the board's summaries. */
export async function mirrorBoard(cards: MirrorCard[]) {
  const { project } = checkProject(cfg.project);
  if (!project || running) return;
  running = true;
  const mir = (state.mirror ??= { items: {}, done: {} });
  try {
    const m = await projectMeta(project);
    for (const ch of mirrorChanges(cards, mir.done, project)) {
      const item = await itemFor(m, ch.number);
      for (const [k, v] of Object.entries(ch.values)) if (v) await setField(m, item, k, v);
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
  summaries: { number: number; column: string; code?: string; title: string; pr?: number | null }[],
): MirrorCard[] {
  const out = summaries
    .filter((c) => c.column !== 'Closed')
    .map((c) => ({ number: c.number, column: c.column, code: c.code ?? '', title: c.title, pr: c.pr ?? null }));
  for (const c of Object.values(state.cards))
    if (c.stage === 'done' && !out.some((x) => x.number === c.number))
      out.push({ number: c.number, column: 'Done', code: c.code, title: c.title, pr: c.pr ?? null });
  return out;
}
