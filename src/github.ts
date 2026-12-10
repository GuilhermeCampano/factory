// GitHub through `gh`: comments, labels, and the open issues and epics the board shows.
import type { Epic, Feature, Item } from './types.js';
import type { Snapshot, SnapshotIssue } from './snapshot.js';
import { broadcast, state } from './state.js';
import { cfg, sh } from './config.js';

// ---------- GitHub ----------
export const gh = (...args: string[]) => sh('gh', args);
export const repo = ['--repo', cfg.repo];
/** An owner changed a story's plan while its card was in flight (src/change.ts). */
export const CHANGE_LABEL = 'factory:change';
/** A shipped card a rollback took back out of its target's last environment. */
export const ROLLED_BACK = 'rolled-back';
export const comment = (n: number, body: string) => gh('issue', 'comment', String(n), ...repo, '--body', body);
/**
 * Posts a comment once: the body carries a hidden marker made from `key`, and a comment that already has it is not
 * posted again. For comments a restart could repeat (a stop, the hand-off), so each lands on the issue exactly once.
 */
export async function commentOnce(n: number, key: string, body: string) {
  const marker = `<!-- factory:${key} -->`;
  const { comments } = JSON.parse(await gh('issue', 'view', String(n), ...repo, '--json', 'comments')) as {
    comments: { body: string }[];
  };
  if (comments.some((m) => m.body.includes(marker))) return;
  await comment(n, `${body}\n\n${marker}`);
}
/** Makes `child` a sub-issue of `parent` (REST takes the child's database id, not its number). */
export async function addSubIssue(parent: number, child: number): Promise<void> {
  const id = (await gh('api', `repos/${cfg.repo}/issues/${String(child)}`, '--jq', '.id')).trim();
  await gh('api', '-X', 'POST', `repos/${cfg.repo}/issues/${String(parent)}/sub_issues`, '-F', `sub_issue_id=${id}`);
}
export const label = (n: number, add: boolean) =>
  gh('issue', 'edit', String(n), ...repo, add ? '--add-label' : '--remove-label', 'factory:needs-human').catch(
    () => {},
  );
/** The labels the factory reads or writes, created once at start (`gh issue edit --add-label` refuses a label the repo
 * lacks): name, colour and what it means. */
export const LABELS: [string, string, string][] = [
  ['factory:needs-human', 'D93F0B', 'The factory stopped: it waits for the owner'],
  // factory:idea turns an idea into an epic: a parent issue labelled `epic`, whose sub-issues are the stories. The label
  // must exist before the skill creates the parent, or the parent lands unlabelled and Auto builds it as a story.
  ['epic', '8B5CF6', 'A parent issue: its sub-issues are the stories'],
  // A feature groups stories that only make sense together; like an epic, it is never a card.
  ['feature', '0EA5E9', 'Stories that make one journey: its Stories line lists them'],
  // A card a deploy took to a target's last environment (OPS-03): live for its users.
  ['shipped', '0E8A16', 'Deployed to production by the factory'],
  [ROLLED_BACK, 'E99695', 'Merged, but a rollback took it out of production'],
  // OPS-12: a problem the release watcher found after a deploy, filed in the Inbox for triage.
  ['watch', 'B60205', 'A problem the release watcher found after a deploy'],
  // A story the owner approved splitting: its slices are its sub-issues, and the factory never builds it itself.
  ['factory:split', 'C5DEF5', 'Split into smaller stories: its sub-issues'],
  // The change step (`factory idea <slug> --change`) put a story in flight on a new plan: its card stops.
  [CHANGE_LABEL, 'FBCA04', 'Its plan changed while it was being built: the card stops'],
  // Triage's ratings (src/rating.ts).
  ...(['P0', 'P1', 'P2', 'P3'] as const).map((p, i): [string, string, string] => [
    p,
    ['B60205', 'D93F0B', 'FBCA04', 'C2E0C6'][i] ?? 'EDEDED',
    ['Broken for users now, or blocks other work', 'Next', 'Soon', 'Some day'][i] ?? '',
  ]),
  ...SIZES.map((x): [string, string, string] => [`size:${x}`, 'BFD4F2', `Size ${x}`]),
  ...TYPES.map((x): [string, string, string] => [`type:${x}`, 'D4C5F9', `Type: ${x}`]),
];
export async function ensureLabels() {
  // Read what the repo has once, then create only what is missing (a create of an existing label fails anyway).
  let have = new Set<string>();
  try {
    const list = JSON.parse(await gh('label', 'list', ...repo, '--json', 'name', '--limit', '500')) as {
      name: string;
    }[];
    have = new Set(list.map((l) => l.name.toLowerCase()));
  } catch {
    // Could not list them: try to create each one.
  }
  for (const [name, color, description] of LABELS)
    if (!have.has(name.toLowerCase()))
      await gh('label', 'create', name, ...repo, '--color', color, '--description', description).catch(() => {});
}
// `idea` is the label epics had before; parents that still carry it count as epics.
export const isEpic = (i: Item) => i.labels.includes('epic') || i.labels.includes('idea');
export const isFeature = (i: Item) => i.labels.includes('feature');
/** The value of a `Name: …` line in an issue body, or ''. */
const lineOf = (body: string, name: string) => new RegExp(`^\\s*${name}:(.*)$`, 'im').exec(body)?.[1]?.trim() ?? '';

// factory:idea gives each epic a short acronym and prefixes its stories "ACRONYM-01: …" (the epic itself just "ACRONYM: …").
// Strip that prefix off here so every other piece of code sees a plain title, and carry the code as its own field for the board's chip.
export const CODE = /^([A-Z][A-Z0-9]{1,4}(?:-\d{1,3})?):\s*/;
export const splitCode = (title: string | undefined): { code: string; title: string } => {
  const m = CODE.exec(title || '');
  return m ? { code: m[1] ?? '', title: (title ?? '').slice(m[0].length) } : { code: '', title: title || '' };
};

// ---------- who may put work in front of an agent ----------
export const isOwner = (login: string | undefined) =>
  !!login && cfg.owners.some((o) => o.toLowerCase() === login.toLowerCase());

/** Whether the latest time the issue got `inboxLabel`, an owner added it (the label event's actor, not the issue's author). */
const labelledByOwner = (i: SnapshotIssue) => isOwner(i.labelled.findLast((e) => e.label === cfg.inboxLabel)?.actor);
/** An owner's issue is trusted; anyone else's only once an owner gave it `inboxLabel`. */
function trusted(i: SnapshotIssue, labels: string[]): boolean {
  if (isOwner(i.author?.login)) return true;
  if (!cfg.inboxLabel || !labels.includes(cfg.inboxLabel)) return false;
  return labelledByOwner(i);
}

/**
 * The change an owner made to the story's plan while its card was in flight (the change step's `Spec changed:` line),
 * once an owner gave the issue `factory:change`. Anyone else's label is ignored: it would stop the owner's card.
 */
function specChanged(i: SnapshotIssue, labels: string[]): string | undefined {
  if (!labels.includes(CHANGE_LABEL)) return undefined;
  if (!isOwner(i.labelled.findLast((e) => e.label === CHANGE_LABEL)?.actor)) return undefined;
  return [...(i.body || '').matchAll(/^\s*Spec changed:\s*(.+?)\s*$/gim)].pop()?.[1] || 'the plan changed';
}

export { PRIORITY } from './rating.js';
import { PRIORITY, SIZES, TYPES } from './rating.js';
export let issues: Item[] = [];
export let epics: Epic[] = [];
export let features: Feature[] = [];
/** The board's issues and epics, from the tick's snapshot (snapshot.ts): no call of its own. */
export function refreshIssues(snap: Snapshot) {
  const list = snap.issues;
  const open = new Set(list.map((i) => i.number));
  issues = list.map((i) => {
    const labels = i.labels.map((l) => l.name);
    const p = labels.map((l) => l.match(PRIORITY)).find(Boolean);
    // "Depends on: #12, #14" lines (factory:idea writes them): the card waits until those issues close.
    const deps = [...(i.body || '').matchAll(/^\s*Depends on:(.*)$/gim)].flatMap((m) =>
      [...(m[1] ?? '').matchAll(/#(\d+)/g)].map((d) => Number(d[1])),
    );
    const { code, title } = splitCode(i.title);
    return {
      number: i.number,
      title,
      code,
      url: i.url,
      body: i.body || '',
      labels,
      priority: p ? `P${p[1]}` : '',
      waitsFor: deps.filter((d) => open.has(d)),
      dependsOn: deps,
      trusted: trusted(i, labels),
      specChanged: specChanged(i, labels),
    };
  });
  // An epic (factory:idea's parent issue) is not a card: its stories, its sub-issues, are.
  const subs = new Map(list.map((i) => [i.number, i.subIssues]));
  const labelsOf = new Map(list.map((i) => [i.number, i.labels.map((l) => l.name)]));
  const stateOf = (n: number) => (open.has(n) ? 'OPEN' : 'CLOSED');
  // A story split into slices stands for its slices, in their place: its sub-issues while it is open, or the slices
  // its card made once the factory closed it (so an epic and a feature keep counting them).
  type Sub = { number: number; title: string; state: string };
  const expand = (x: Sub, depth = 0): Sub[] => {
    const c = state.cards[x.number];
    const fromSubs = labelsOf.get(x.number)?.includes('factory:split') ? (subs.get(x.number) ?? []) : [];
    const fromCard =
      c?.stage === 'split'
        ? (c.sliceIssues ?? []).map((n) => {
            const k = state.cards[n];
            const known = list.find((i) => i.number === n);
            return {
              number: n,
              title: known?.title ?? (k?.code ? `${k.code}: ${k.title}` : (k?.title ?? '')),
              state: stateOf(n),
            };
          })
        : [];
    const slices = fromSubs.length ? fromSubs : fromCard;
    return slices.length && depth < 3 ? slices.flatMap((s) => expand(s, depth + 1)) : [x];
  };
  epics = issues.filter(isEpic).map((i) => ({
    number: i.number,
    title: i.title,
    code: i.code,
    url: i.url,
    body: i.body ?? '',
    stories: (subs.get(i.number) ?? [])
      .flatMap((x) => expand(x))
      .map((x) => ({
        number: x.number,
        ...splitCode(x.title),
        closed: x.state.toLowerCase() === 'closed',
      })),
  }));
  features = issues.filter(isFeature).map((i) => ({
    number: i.number,
    title: i.title,
    url: i.url,
    journey: lineOf(i.body ?? '', 'Journey'),
    // A split story's slices take its place in the journey, in their order.
    stories: [...lineOf(i.body ?? '', 'Stories').matchAll(/#(\d+)/g)]
      .flatMap((m) => expand({ number: Number(m[1]), title: '', state: stateOf(Number(m[1])) }))
      .map((x) => x.number),
  }));
  // Cards the factory took keep their place after their issue closes (merged → Done).
  for (const c of Object.values(state.cards))
    if (!issues.some((i) => i.number === c.number))
      issues.push({ number: c.number, title: c.title, code: c.code || '', url: c.url, labels: [], priority: '' });
  broadcast({ type: 'board' });
}
