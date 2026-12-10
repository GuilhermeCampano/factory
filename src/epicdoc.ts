// An epic's page from its files: the epic doc (docs/epics/<slug>.md, factory/epic@1) and the parts of the living docs
// its Steps table links to (the forge brief, the PRD, EXPERIENCE, the architecture). The board shows them as tabs:
// Product brief, UX, Architecture, Stories and Decisions. An epic written before v1 has its sections in the one file,
// and the board reads those as they are.
import path from 'node:path';
import { readFrontmatter } from './format.js';

export interface Part {
  /** Where it came from, for the "on GitHub" link: a repo path, with the anchor when the link had one. */
  file: string;
  anchor: string;
  /** The markdown shown: the linked section, or the whole file without its frontmatter. */
  text: string;
}
export interface Step {
  step: string;
  status: string;
  label: string;
  href: string;
  outcome: string;
}
export interface EpicDoc {
  format: string | null;
  meta: Record<string, unknown>;
  sections: Record<string, string>;
  steps: Step[];
  brief: Part[];
  ux: Part[];
  mockups: { label: string; url: string }[];
  arch: Part[];
}

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
export const slugOf = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');

/** The `## ` sections of a markdown text, by heading, without fenced code confusing them. */
export function sectionsOf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let name: string | null = null,
    fence = '',
    buf: string[] = [];
  for (const line of text.split('\n')) {
    const f = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (f && (!fence || line.startsWith(fence))) fence = fence ? '' : f;
    const m = !fence && /^## +(.+?)\s*$/.exec(line);
    if (m) {
      if (name) out[name] = buf.join('\n').trim();
      name = m[1] ?? '';
      buf = [];
    } else if (name) buf.push(line);
  }
  if (name) out[name] = buf.join('\n').trim();
  return out;
}

/** The section under the heading whose anchor is `anchor`, heading included, up to the next heading as high or higher. */
export function sectionAt(text: string, anchor: string): string {
  const lines = text.split('\n');
  let fence = '',
    start = -1,
    level = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const f = /^(`{3,}|~{3,})/.exec(line)?.[1];
    if (f && (!fence || line.startsWith(fence))) {
      fence = fence ? '' : f;
      continue;
    }
    const m = !fence && /^(#{1,6}) +(.+?)\s*$/.exec(line);
    if (!m) continue;
    const lv = (m[1] ?? '').length;
    if (start < 0 && slugOf(m[2] ?? '') === anchor) {
      start = i;
      level = lv;
    } else if (start >= 0 && lv <= level) return lines.slice(start, i).join('\n').trim();
  }
  return start < 0 ? '' : lines.slice(start).join('\n').trim();
}

const bodyOf = (text: string) => text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, '').trim();

/** Reads a repo file by its path from the repo root; '' when it is not there. */
export type ReadFile = (file: string) => Promise<string>;

/** The Steps table: one row per step, with its artifact link split out. */
export function stepsOf(table: string): Step[] {
  return table
    .split('\n')
    .filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*-/.test(l))
    .slice(1)
    .map((l) => {
      const [step = '', status = '', artifact = '', outcome = ''] = l
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((x) => x.trim());
      const link = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(artifact);
      return { step, status, label: link?.[1] ?? '', href: link?.[2] ?? '', outcome };
    });
}

/** The parts of a linked file the epic page shows. */
async function partsFor(step: Step, from: string, code: string, read: ReadFile): Promise<Part[]> {
  const [p = '', anchor = ''] = step.href.split('#');
  const file = path.posix.normalize(path.posix.join(path.posix.dirname(from), p));
  if (file.startsWith('..')) return [];
  const text = await read(file);
  if (!text) return [];
  const body = bodyOf(text);
  const kind = step.step.toLowerCase();
  if (kind === 'forge') {
    const s = sectionsOf(body);
    return ['The idea', 'Smaller version', 'Verdict']
      .filter((k) => s[k])
      .map((k) => ({ file, anchor: slugOf(k), text: `## ${k}\n\n${s[k] ?? ''}` }));
  }
  if (kind === 'architecture') {
    // The system diagram, then every decision record this epic raised (and the linked one, if it is another's).
    const s = sectionsOf(body);
    const parts: Part[] = s.System ? [{ file, anchor: 'system', text: `## How it fits together\n\n${s.System}` }] : [];
    const records = (s.Decisions ?? '')
      .split(/^(?=### )/m)
      .filter((r) => r.startsWith('### '))
      .filter(
        (r) =>
          new RegExp(`^-?\\s*Epic:\\s*${code}\\b`, 'mi').test(r) || slugOf(r.split('\n')[0]?.slice(4) ?? '') === anchor,
      );
    for (const r of records) parts.push({ file, anchor: slugOf(r.split('\n')[0]?.slice(4) ?? ''), text: r.trim() });
    for (const k of ['Data', 'Contracts'])
      if (s[k]) parts.push({ file, anchor: slugOf(k), text: `## ${k}\n\n${s[k]}` });
    return parts;
  }
  const text2 = anchor ? sectionAt(body, anchor) : '';
  if (text2) return [{ file, anchor, text: text2 }];
  if (kind === 'ux') {
    // No section for the epic (or no anchor): the journeys and screens, and the rules this epic set.
    const s = sectionsOf(body);
    const rules = (s.Rules ?? '')
      .split('\n')
      .filter((l) => new RegExp(`\\(${code}\\)`).test(l))
      .join('\n');
    return [
      ...['Journeys', 'Screens']
        .filter((k) => s[k])
        .map((k) => ({ file, anchor: slugOf(k), text: `## ${k}\n\n${s[k] ?? ''}` })),
      ...(rules ? [{ file, anchor: 'rules', text: `## Rules\n\n${rules}` }] : []),
    ];
  }
  return [{ file, anchor: '', text: body }];
}

/** Everything the epic page shows from the epic's file at `file` (text already read). */
export async function epicDoc(text: string, file: string, read: ReadFile): Promise<EpicDoc> {
  const fm = readFrontmatter(text);
  const meta = fm.data ?? {};
  const format = typeof meta.format === 'string' ? meta.format : null;
  const sections = sectionsOf(bodyOf(text));
  const doc: EpicDoc = { format, meta, sections, steps: [], brief: [], ux: [], mockups: [], arch: [] };
  if (!format?.startsWith('factory/epic@')) return doc;
  doc.steps = stepsOf(sections.Steps ?? '');
  const code = typeof meta.code === 'string' ? meta.code : '';
  for (const s of doc.steps) {
    if (!s.href) continue;
    const kind = s.step.toLowerCase();
    if (/^https?:/.test(s.href)) {
      if (kind === 'mockups' || kind === 'ux') doc.mockups.push({ label: s.label, url: s.href });
      continue;
    }
    const parts = await partsFor(s, file, code, read);
    if (kind === 'forge' || kind === 'prd') doc.brief.push(...parts);
    else if (kind === 'ux' || kind === 'mockups') doc.ux.push(...parts);
    else if (kind === 'architecture') doc.arch.push(...parts);
  }
  return doc;
}
