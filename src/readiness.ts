// `factory ready <slug>`: the readiness check before an epic's hand-off, as bmad-sprint-planning checks a plan.
// Every requirement the epic added is served by a story, every UI story has its screens, every structural decision is
// recorded, no step is left open or stale, and nothing is still undecided. Pure over the files it is given, so the
// idea skill, CI and the tests share it. Exit 0 when ready, 1 with the gaps, 2 on bad usage.
import fs from 'node:fs';
import path from 'node:path';
import { sectionsOf, stepsOf, tableOf } from './epicdoc.js';
import { readFrontmatter } from './format.js';
import { productPaths } from './validate.js';

export interface Docs {
  epic: string;
  prd: string;
  experience: string;
  architecture: string;
}
export interface Story {
  code: string;
  serves: string[];
  layer: string;
  depends: string[];
}

const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n?/, '');
const ids = (cell: string) => cell.match(/\b(?:N?FR)-\d+\b/g) ?? [];
const codes = (cell: string) => cell.match(/\b[A-Z]{2,5}-\d{2,}\b/g) ?? [];

/** The epic's stories table, by its column names (any order); Layer is optional in the format. */
export function storiesOf(epicText: string): Story[] | null {
  const t = tableOf(sectionsOf(body(epicText)).Stories ?? '');
  if (!t) return null;
  const col = (name: string) => t.head.findIndex((h) => h.toLowerCase() === name);
  const [c, s, l, d] = ['code', 'serves', 'layer', 'depends on'].map(col);
  return t.rows.map((r) => ({
    code: c != null && c >= 0 ? (r[c] ?? '').trim() : '',
    serves: s != null && s >= 0 ? ids(r[s] ?? '') : [],
    layer: l != null && l >= 0 ? (r[l] ?? '').trim().toLowerCase() : '',
    depends: d != null && d >= 0 ? codes(r[d] ?? '') : [],
  }));
}

export interface FeatureRow {
  name: string;
  stories: string[];
  journey: string;
}
/** The epic's features table (optional): each feature's name, its story codes in order, and its journey. */
export function featuresOf(epicText: string): FeatureRow[] {
  const t = tableOf(sectionsOf(body(epicText)).Features ?? '');
  if (!t) return [];
  const col = (name: string) => t.head.findIndex((h) => h.toLowerCase() === name);
  const [f, s, j] = ['feature', 'stories', 'journey'].map(col);
  const cell = (r: string[], i: number | undefined) => (i != null && i >= 0 ? (r[i] ?? '').trim() : '');
  return t.rows.map((r) => ({ name: cell(r, f), stories: codes(cell(r, s)), journey: cell(r, j) }));
}

/** The requirement ids an epic added or changed in the PRD (struck-through ones are left out). */
export function requirementsOf(prdText: string, code: string): string[] {
  const req = sectionsOf(body(prdText)).Requirements ?? '';
  const mine = new RegExp(`\\((?:[^)]*\\b)?${code}\\)\\s*$`);
  return req
    .split('\n')
    .filter((l) => /^\s*-\s*(N?FR)-\d+/.test(l) && !/^\s*-\s*~~/.test(l) && mine.test(l.trim()))
    .map((l) => /(N?FR-\d+)/.exec(l)?.[1] ?? '')
    .filter(Boolean);
}

/** Each screen's name and the stories its `Stories:` line names, from EXPERIENCE's `## Screens`. */
export function screensOf(experienceText: string): { name: string; stories: string[] }[] {
  return (sectionsOf(body(experienceText)).Screens ?? '')
    .split(/^(?=### )/m)
    .filter((x) => x.startsWith('### '))
    .map((x) => ({
      name: x.split('\n')[0]?.slice(4).trim() ?? '',
      stories: codes(/^Stories:(.*)$/m.exec(x)?.[1] ?? ''),
    }));
}

/** Every gap that keeps the epic from its hand-off; empty when it is ready. */
export function readiness(d: Docs): string[] {
  const gaps: string[] = [];
  const fm = readFrontmatter(d.epic).data;
  const code = typeof fm?.code === 'string' ? fm.code : '';
  if (!code) return ['The epic has no code in its frontmatter.'];
  const s = sectionsOf(body(d.epic));
  const steps = stepsOf(s.Steps ?? '');
  const step = (name: string) => steps.find((x) => x.step.toLowerCase() === name);

  // Every step before the stories is done, or skipped with its reason.
  for (const x of steps) {
    const name = x.step.toLowerCase();
    if (name === 'stories' || name === 'hand-off' || name === 'retro') continue;
    if (x.status === 'skipped' && !x.outcome) gaps.push(`${x.step} is skipped without a reason.`);
    else if (x.status !== 'done' && x.status !== 'skipped') gaps.push(`${x.step} is ${x.status || 'not run'}.`);
  }

  const stories = storiesOf(d.epic);
  if (!stories?.length) return [...gaps, 'The epic has no stories table.'];
  const known = new Set(stories.map((x) => x.code));

  // Every requirement the epic added is served by a story, and every story serves one that exists.
  const reqs = requirementsOf(d.prd, code);
  if (step('prd')?.status === 'done' && !reqs.length) gaps.push(`The PRD has no requirement marked (${code}).`);
  const served = new Set(stories.flatMap((x) => x.serves));
  for (const r of reqs.filter((r) => r.startsWith('FR-') && !served.has(r))) gaps.push(`${r} is served by no story.`);
  const all = new Set((sectionsOf(body(d.prd)).Requirements ?? '').match(/\bN?FR-\d+\b/g) ?? []);
  for (const x of stories) {
    if (!x.serves.length) gaps.push(`${x.code} serves no requirement.`);
    for (const r of x.serves.filter((r) => !all.has(r)))
      gaps.push(`${x.code} serves ${r}, which the PRD does not have.`);
    for (const dep of x.depends.filter((c) => !known.has(c) && c.startsWith(`${code}-`)))
      gaps.push(`${x.code} depends on ${dep}, which is not a story of the epic.`);
  }

  // Each feature groups at least two of the epic's stories, none twice, and says the journey they make.
  const inFeature = new Map<string, string>();
  for (const f of featuresOf(d.epic)) {
    const name = f.name || 'A feature';
    if (f.stories.length < 2)
      gaps.push(`${name} has fewer than two stories: a story that stands alone needs no feature.`);
    if (!f.journey) gaps.push(`${name} has no journey.`);
    for (const c of f.stories) {
      if (!known.has(c)) gaps.push(`${name} lists ${c}, which is not a story of the epic.`);
      const other = inFeature.get(c);
      if (other) gaps.push(`${c} is in two features, ${other} and ${name}.`);
      inFeature.set(c, name);
    }
  }

  // Every UI story has its screens, once the UX step has run.
  if (step('ux')?.status === 'done') {
    const drawn = new Set(screensOf(d.experience).flatMap((x) => x.stories));
    for (const x of stories) {
      if (!x.layer) gaps.push(`${x.code} has no layer (ui, api, data, infra or docs).`);
      else if (x.layer === 'ui' && !drawn.has(x.code)) gaps.push(`${x.code} is a UI story that no screen names.`);
    }
  }

  // Every structural decision is recorded: the architecture step left a decision record for the epic.
  if (step('architecture')?.status === 'done') {
    const records = (sectionsOf(body(d.architecture)).Decisions ?? '').split(/^(?=### )/m);
    const mine = records.filter((r) => new RegExp(`^-?\\s*Epic:\\s*${code}\\b`, 'mi').test(r));
    if (!mine.length) gaps.push(`The architecture doc has no decision record for ${code}.`);
  }

  const open = (s['Open questions'] ?? '').trim();
  if (open && !/^none\.?$/i.test(open)) gaps.push('Open questions are not settled.');
  return gaps;
}

/** The CLI: reads the epic and the product docs where factory.json puts them. */
export function ready(args: string[], root: string): { code: number; out: string[]; err: string[] } {
  const slug = args[0];
  if (!slug || slug.startsWith('-')) return { code: 2, out: [], err: ['Usage: factory ready <epic slug>'] };
  const file = path.join(root, 'docs/epics', `${slug}.md`);
  if (!fs.existsSync(file)) return { code: 2, out: [], err: [`No epic at docs/epics/${slug}.md`] };
  const p = productPaths(root);
  const read = (rel: string | undefined) => {
    try {
      return rel ? fs.readFileSync(path.join(root, rel), 'utf8') : '';
    } catch {
      return '';
    }
  };
  const gaps = readiness({
    epic: fs.readFileSync(file, 'utf8'),
    prd: read(p.prd),
    experience: read(p.experience),
    architecture: read(p.architecture),
  });
  if (!gaps.length) return { code: 0, out: [`${slug} is ready for its hand-off.`], err: [] };
  return {
    code: 1,
    out: [
      `${slug} is not ready: ${gaps.length === 1 ? '1 gap' : `${gaps.length} gaps`}.`,
      ...gaps.map((g) => `- ${g}`),
    ],
    err: [],
  };
}
