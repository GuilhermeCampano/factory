// `factory impact <slug>`: what a change to an epic in flight can touch, for the change step (`factory idea <slug>
// --change "<what>"`). Every section of the epic and its planning docs, every story with its spec and whether it is
// built, in flight or not built yet, and the next decision number. The skill picks what the change touches from this
// list, so nothing it proposes rests on a file it did not see. Pure over the checkout it is given (no config, no
// GitHub), like `factory retro`, so the skill, CI and the tests share it.
import fs from 'node:fs';
import path from 'node:path';
import { sectionsOf } from './epicdoc.js';
import { readFrontmatter } from './format.js';
import { storyRows } from './retro.js';
import { productPaths } from './validate.js';

/** Where a story stands for a change: built stories are left alone (a follow-up story instead), in-flight cards stop. */
export type Standing = 'built' | 'in flight' | 'not built';

export interface ImpactStory {
  code: string;
  issue: number;
  title: string;
  spec: string | null;
  status: string;
  stage: string;
  standing: Standing;
}
export interface ImpactDoc {
  kind: string;
  path: string;
  sections: string[];
}
export interface Impact {
  slug: string;
  epic: string;
  code: string;
  issue: string;
  nextDecision: string;
  docs: ImpactDoc[];
  stories: ImpactStory[];
}

const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n?/, '');

/** The `##` and `###` headings of a Markdown file, outside code fences, in order. */
export function headingsOf(text: string): string[] {
  const out: string[] = [];
  let fence = '';
  for (const line of body(text).split('\n')) {
    const f = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (f && (!fence || line.startsWith(fence))) {
      fence = fence ? '' : f;
      continue;
    }
    const m = !fence && /^(#{2,3}) +(.+?)\s*$/.exec(line);
    if (m) out.push(`${m[1] === '###' ? '  ' : ''}${m[2] ?? ''}`);
  }
  return out;
}

/** The decision after the epic's last `D<n>` (D1 when it has none). */
export function nextDecision(epicText: string): string {
  const d = sectionsOf(body(epicText)).Decisions ?? '';
  const ns = [...d.matchAll(/\bD(\d+)\b/g)].map((m) => Number(m[1]));
  return `D${String((ns.length ? Math.max(...ns) : 0) + 1)}`;
}

/**
 * Built once its card is done (merged) or its spec says `done`; in flight while a card holds it or its spec is past
 * `planned`; otherwise not built, and its spec, if any, can still be rewritten.
 */
export function standingOf(stage: string, status: string): Standing {
  if (stage === 'done' || status === 'done') return 'built';
  if (stage && stage !== 'split') return 'in flight';
  if (['building', 'in-review', 'verifying', 'stopped'].includes(status)) return 'in flight';
  return 'not built';
}

export function impactOf(root: string, slug: string): Impact | null {
  const epic = `docs/epics/${slug}.md`;
  const text = read(path.join(root, epic));
  if (!text) return null;
  const fm = readFrontmatter(text).data ?? {};
  let cards: Record<string, { stage?: string }> = {};
  try {
    cards = (JSON.parse(read(path.join(root, '.factory/state.json')) || '{}') as { cards?: typeof cards }).cards ?? {};
  } catch {
    cards = {};
  }
  const specs = fs.existsSync(path.join(root, 'docs/specs')) ? fs.readdirSync(path.join(root, 'docs/specs')) : [];
  const stories = storyRows(text).map((s): ImpactStory => {
    const file = specs.find((f) => f.startsWith(`issue-${String(s.issue)}-`) && f.endsWith('.md'));
    const spec = file ? `docs/specs/${file}` : null;
    const status = spec ? str(readFrontmatter(read(path.join(root, spec))).data?.status) : '';
    const stage = str(cards[String(s.issue)]?.stage);
    return { ...s, spec, status, stage, standing: standingOf(stage, status) };
  });
  const docs: ImpactDoc[] = [{ kind: 'epic', path: epic, sections: headingsOf(text) }];
  const forge = `docs/epics/${slug}/forge.md`;
  if (fs.existsSync(path.join(root, forge)))
    docs.push({ kind: 'forge', path: forge, sections: headingsOf(read(path.join(root, forge))) });
  for (const [kind, at] of Object.entries(productPaths(root)))
    if (fs.existsSync(path.join(root, at)))
      docs.push({ kind, path: at, sections: headingsOf(read(path.join(root, at))) });
  return {
    slug,
    epic,
    code: str(fm.code),
    issue: str(fm.issue),
    nextDecision: nextDecision(text),
    docs,
    stories,
  };
}

export function renderImpact(x: Impact): string {
  const by = (k: Standing) => x.stories.filter((s) => s.standing === k);
  const story = (s: ImpactStory) =>
    `- ${s.code} #${String(s.issue)} ${s.title}: ${s.spec ?? 'no spec yet'}${s.status ? ` (${s.status})` : ''}${s.stage ? `, card in ${s.stage}` : ''}`;
  const group = (k: Standing, say: string) => {
    const list = by(k);
    return [
      `## ${k[0]?.toUpperCase() ?? ''}${k.slice(1)} (${String(list.length)}): ${say}`,
      ...(list.length ? list.map(story) : ['- none']),
      '',
    ];
  };
  return [
    `# What a change to ${x.code || x.slug} can touch`,
    '',
    `Epic ${x.epic}${x.issue ? `, issue ${x.issue}` : ''}. The change is recorded as ${x.nextDecision}.`,
    '',
    '## Docs',
    ...x.docs.flatMap((d) => [`- ${d.path} (${d.kind})`, ...d.sections.map((h) => `  - ${h}`)]),
    '',
    ...group('not built', 'edit their specs (or the stories table) and revalidate'),
    ...group('in flight', 'their cards stop with the change named: label `factory:change`, a `Spec changed:` line'),
    ...group('built', 'leave them alone; a follow-up story where the change needs one'),
  ].join('\n');
}

/** The CLI: `factory impact <slug> [--json]`. */
export function impactCli(args: string[], root: string): { code: number; out: string[]; err: string[] } {
  const slug = args.find((x) => !x.startsWith('-'));
  if (!slug) return { code: 2, out: [], err: ['Usage: factory impact <epic slug> [--json]'] };
  const x = impactOf(root, slug);
  if (!x) return { code: 2, out: [], err: [`No epic at docs/epics/${slug}.md`] };
  return { code: 0, out: [args.includes('--json') ? JSON.stringify(x, null, 2) : renderImpact(x)], err: [] };
}
