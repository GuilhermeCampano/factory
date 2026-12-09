// One reader for a spec (docs/format/spec.md), shared by the board and the validator: its frontmatter, its sections,
// the Why, the impact, the tasks, the QA matrix and its history. Reads v1 specs and older ones (an `Impact:` line).
import { readFrontmatter } from './format.js';
import { readSpecLog, type SpecLog } from './speclog.js';

export interface Task {
  text: string;
  done: boolean;
}
export interface QaCase {
  id: string;
  text: string;
  check: string;
  done: boolean;
}
export interface Spec {
  meta: Record<string, unknown> | null; // the frontmatter, or null for a spec from before v1
  title: string; // the `# ` heading
  impact: string; // high, medium, low, or '' when the spec has none
  impactReason: string;
  why: string; // the first paragraph of `## Why`
  sections: Record<string, string>; // each `## ` heading's body, trimmed, in order
  tasks: Task[];
  qa: QaCase[];
  log: SpecLog;
}

const FENCE = /^(```|~~~)/;

/** The body's `## ` sections, in order. Headings inside fenced code are text, not sections. */
export function sectionsOf(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  let name: string | null = null;
  let lines: string[] = [];
  let fence = false;
  const close = () => {
    if (name !== null && !(name in out)) out[name] = lines.join('\n').trim();
  };
  for (const l of body.replace(/\r\n/g, '\n').split('\n')) {
    if (FENCE.test(l)) fence = !fence;
    if (!fence && l.startsWith('## ')) {
      close();
      name = l.slice(3).trim();
      lines = [];
    } else if (name !== null) lines.push(l);
  }
  close();
  return out;
}

const CHECKBOX = /^\s*- \[([ xX])\]\s+(.*)$/;
const QA = /^([A-Z]\d+)\s+(.*?)(?:\s*\(check:\s*([^)]+)\))?$/;

const checklist = (text = '') =>
  text
    .split('\n')
    .map((l) => CHECKBOX.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ done: m[1] !== ' ', text: (m[2] ?? '').trim() }));

export function parseSpec(text: string): Spec {
  const fm = readFrontmatter(text);
  const meta = fm.data;
  const body = meta
    ? text
        .replace(/\r\n/g, '\n')
        .split('\n')
        .slice(fm.bodyLine - 1)
        .join('\n')
    : text;
  const sections = sectionsOf(body);
  const legacy = meta ? null : /^Impact:\s*(high|medium|low)\b\.?\s*(.*)$/im.exec(body);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    meta,
    title: /^# (.+)$/m.exec(body)?.[1]?.trim() ?? '',
    impact: meta ? str(meta.impact) : (legacy?.[1]?.toLowerCase() ?? ''),
    impactReason: meta ? str(meta.impact_reason) : (legacy?.[2]?.trim() ?? ''),
    why: (sections.Why ?? '').split(/\n\s*\n/)[0]?.trim() ?? '',
    sections,
    tasks: checklist(sections.Tasks),
    qa: checklist(sections['QA matrix']).map(({ done, text: t }) => {
      const q = QA.exec(t);
      return { id: q?.[1] ?? '', text: q ? (q[2] ?? '') : t, check: q?.[3]?.trim() ?? '', done };
    }),
    log: readSpecLog(text).log,
  };
}
