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
  /** The UX and Architecture tabs as the board draws them. */
  uxView?: UxView;
  archView?: ArchView;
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
  doc.uxView = uxView(doc.ux, code, doc.mockups);
  doc.archView = archView(doc.arch);
  return doc;
}

// ---------- The UX and Architecture tabs, read into what the board draws ----------

export interface ScreenView {
  name: string;
  stories: string[];
  mockup: string;
  /** Each state's name; `na` when the row says it cannot happen. */
  states: { name: string; sees: string; na: boolean }[];
}
export interface JourneyView {
  name: string;
  steps: { who: string; text: string }[];
}
export interface UxView {
  screens: ScreenView[];
  journeys: JourneyView[];
}
export interface ContractView {
  /** GET, POST, PUT, PATCH, DELETE, EVENT or MESSAGE; '' when the line names none. */
  kind: string;
  target: string;
  text: string;
}
export interface ArchView {
  /** The System section's mermaid source, and the node marks it uses, in the legend's order. */
  diagram: string;
  marks: string[];
  data: { head: string[]; rows: string[][] } | null;
  contracts: ContractView[];
}

/** The `### ` blocks of some markdown, by heading. */
function blocksOf(text: string): { name: string; body: string }[] {
  return text
    .split(/^(?=### )/m)
    .filter((b) => b.startsWith('### '))
    .map((b) => {
      const [first = '', ...rest] = b.split('\n');
      return { name: first.slice(4).trim(), body: rest.join('\n').trim() };
    });
}

/** The cells of a markdown table row. */
const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((x) => x.trim());

/** A markdown table's header and rows, or null when the text has none. */
export function tableOf(text: string): { head: string[]; rows: string[][] } | null {
  const lines = text.split('\n').filter((l) => /^\s*\|/.test(l));
  if (lines.length < 2 || !/^\s*\|\s*:?-/.test(lines[1] ?? '')) return null;
  return { head: cellsOf(lines[0] ?? ''), rows: lines.slice(2).map(cellsOf) };
}

/** The value of a `Name: value` line in a block (`- Name:` and `**Name:**` too), or ''. */
function lineValue(body: string, name: string): string {
  const m = new RegExp(`^\\s*(?:-\\s*)?(?:\\*\\*)?${name}:(?:\\*\\*)?\\s*(.+)$`, 'mi').exec(body);
  return m?.[1]?.trim() ?? '';
}

/**
 * The screens and journeys in the UX parts, for one epic. A `### ` block with a States table is a screen, one with a
 * numbered list is a journey. A block names its epic with a `Stories:` line (story codes) or an `Epic:` line; once
 * any block does, only those naming this epic's code are kept. A screen's `Mockup:` line links its frames; without
 * one it falls back to the epic's mockups.
 */
export function uxView(parts: Part[], code: string, mockups: { url: string }[]): UxView {
  const blocks = parts.flatMap((p) => blocksOf(p.text));
  const tagged = (b: { body: string }) => !!(lineValue(b.body, 'Stories') || lineValue(b.body, 'Epic'));
  const ours = (b: { body: string }) =>
    new RegExp(`\\b${code}(-\\d+)?\\b`).test(`${lineValue(b.body, 'Stories')} ${lineValue(b.body, 'Epic')}`);
  const kept = code && blocks.some(tagged) ? blocks.filter(ours) : blocks;
  const fallback = mockups[0]?.url ?? '';
  const screens: ScreenView[] = [],
    journeys: JourneyView[] = [];
  for (const b of kept) {
    const t = tableOf(b.body);
    if (t && /^state$/i.test(t.head[0] ?? '')) {
      const link = lineValue(b.body, 'Mockup');
      screens.push({
        name: b.name,
        stories: lineValue(b.body, 'Stories').match(/\b[A-Z][A-Z0-9]*-\d+\b/g) ?? [],
        mockup: /\(([^)\s]+)\)/.exec(link)?.[1] ?? (/^https?:\S+$/.test(link) ? link : fallback),
        states: t.rows
          .filter((r) => r[0])
          .map((r) => ({ name: r[0] ?? '', sees: r[1] ?? '', na: /^n\/a\b/i.test(r[1] ?? '') })),
      });
      continue;
    }
    const steps = b.body
      .split('\n')
      .map((l) => /^\s*\d+\.\s+(.+)$/.exec(l)?.[1])
      .filter((l): l is string => !!l)
      .map((l) => {
        const m = /^\*\*([^*]+)\*\*[:,]?\s*(.*)$/.exec(l);
        return m ? { who: m[1]?.trim() ?? '', text: m[2]?.trim() ?? '' } : { who: '', text: l };
      });
    if (steps.length) journeys.push({ name: b.name, steps });
  }
  return { screens, journeys };
}

const MARKS = ['new', 'changed', 'outside', 'data'];
const KINDS = /^(GET|POST|PUT|PATCH|DELETE|EVENT|MESSAGE)\s+(\S.*)$/;

/** The System diagram, its marks, the Data table and the Contracts list from the Architecture parts. */
export function archView(parts: Part[]): ArchView {
  const at = (anchor: string) => parts.find((p) => p.anchor === anchor)?.text ?? '';
  const diagram = /```mermaid\n([\s\S]*?)\n```/.exec(at('system'))?.[1] ?? '';
  const contracts = at('contracts')
    .split('\n')
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1])
    .filter((l): l is string => !!l)
    .map((l) => {
      const first = /^`([^`]+)`\s*(.*)$/.exec(l);
      const m = first && KINDS.exec(first[1]?.trim() ?? '');
      return m
        ? { kind: m[1] ?? '', target: m[2] ?? '', text: (first[2] ?? '').replace(/^[:–-]\s*/, '') }
        : { kind: '', target: '', text: l };
    });
  return {
    diagram,
    marks: MARKS.filter((k) => new RegExp(`:::${k}\\b`).test(diagram)),
    data: tableOf(at('data')),
    contracts,
  };
}
