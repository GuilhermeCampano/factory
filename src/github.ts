// GitHub through `gh`: comments, labels, and the open issues and epics the board shows.
import type { Epic, GhIssue, Item } from './types.js';
import { broadcast, state } from './state.js';
import { cfg, sh } from './config.js';

// ---------- GitHub ----------
export const gh = (...args: string[]) => sh('gh', args);
export const repo = ['--repo', cfg.repo];
export const comment = (n: number, body: string) => gh('issue', 'comment', String(n), ...repo, '--body', body);
export const label = (n: number, add: boolean) =>
  gh('issue', 'edit', String(n), ...repo, add ? '--add-label' : '--remove-label', 'factory:needs-human').catch(
    () => {},
  );
export async function ensureLabels() {
  await gh('label', 'create', 'factory:needs-human', ...repo, '--color', 'D93F0B').catch(() => {}); // already there
  // factory:idea turns an idea into an epic: a parent issue labelled `epic`, whose sub-issues are the stories.
  // The label must exist before the skill creates the parent, or the parent lands unlabelled and Auto builds it as a story.
  await gh(
    'label',
    'create',
    'epic',
    ...repo,
    '--color',
    '8B5CF6',
    '--description',
    'A parent issue: its sub-issues are the stories',
  ).catch(() => {});
}
// `idea` is the label epics had before; parents that still carry it count as epics.
export const isEpic = (i: Item) => i.labels.includes('epic') || i.labels.includes('idea');

// factory:idea gives each epic a short acronym and prefixes its stories "ACRONYM-01: …" (the epic itself just "ACRONYM: …").
// Strip that prefix off here so every other piece of code sees a plain title, and carry the code as its own field for the board's chip.
export const CODE = /^([A-Z][A-Z0-9]{1,4}(?:-\d{1,3})?):\s*/;
export const splitCode = (title: string | undefined): { code: string; title: string } => {
  const m = CODE.exec(title || '');
  return m ? { code: m[1] ?? '', title: (title ?? '').slice(m[0].length) } : { code: '', title: title || '' };
};

export const PRIORITY = /^(?:priority[\s:/-]*)?p([0-3])$/i;
export let issues: Item[] = [];
export let epics: Epic[] = [];
export async function refreshIssues() {
  const list = JSON.parse(
    await gh('issue', 'list', ...repo, '--state', 'open', '--limit', '500', '--json', 'number,title,url,labels,body'),
  ) as GhIssue[];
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
    };
  });
  // An epic (factory:idea's parent issue) is not a card: its stories, its sub-issues, are.
  epics = await Promise.all(
    issues.filter(isEpic).map(async (i) => {
      const subs: { number: number; title: string; state: string }[] = await gh(
        'api',
        `repos/${cfg.repo}/issues/${i.number}/sub_issues`,
      )
        .then((s) => JSON.parse(s) as { number: number; title: string; state: string }[])
        .catch(() => []);
      return {
        number: i.number,
        title: i.title,
        code: i.code,
        url: i.url,
        body: i.body ?? '',
        stories: subs.map((x) => ({ number: x.number, ...splitCode(x.title), closed: x.state === 'closed' })),
      };
    }),
  );
  // Cards the factory took keep their place after their issue closes (merged → Done).
  for (const c of Object.values(state.cards))
    if (!issues.some((i) => i.number === c.number))
      issues.push({ number: c.number, title: c.title, code: c.code || '', url: c.url, labels: [], priority: '' });
  broadcast({ type: 'board' });
}
