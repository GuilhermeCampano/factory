// `factory mockups <slug>`: the mockup step's checker. Every screen EXPERIENCE gives the epic is drawn in every state
// its States table lists (a state whose row says `n/a` is left out) at phone (390) and desktop (1280) widths; the page
// offers two or three layouts with a recommended one and an art-direction board; the epic links the page; and, with
// `--base <ref>`, nothing outside docs/ changed; and no rendered image sits in the epic's folder (ADR 0008). Frames
// are found by their labels, `<Screen> · <state> · <width>`, in the page's text or a `data-frame` attribute. Pure over the files it is given, except `--base`, which asks git.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sectionsOf, stepsOf, uxView } from './epicdoc.js';
import { readFrontmatter } from './format.js';
import { productPaths } from './validate.js';
import { DESIGN_DIR, MEDIA } from './media.js';

export const WIDTHS = [390, 1280] as const;

export interface MockupCheck {
  slug: string;
  page: string;
  screens: { name: string; states: string[] }[];
  frames: number;
  gaps: string[];
}

const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', nbsp: ' ' };
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) =>
    e.startsWith('#')
      ? String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : (ENTITIES[e.toLowerCase()] ?? m),
  );
const LABEL = /([^<>·\n]+?)\s*·\s*([^<>·\n]+?)\s*·\s*(\d{3,4})\b/g;

/** Every frame label on the page, as `screen|state|width`, lower-case. */
export function framesOf(html: string): Set<string> {
  const out = new Set<string>();
  const add = (text: string) => {
    for (const m of decode(text).matchAll(LABEL)) out.add([norm(m[1] ?? ''), norm(m[2] ?? ''), m[3]].join('|'));
  };
  for (const m of html.matchAll(/data-frame\s*=\s*"([^"]*)"/g)) add(m[1] ?? '');
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (const l of text) add(l);
  return out;
}

/** The labels the page must have: two or three layouts, a recommended one, and the art-direction board. */
export function extrasGaps(html: string): string[] {
  const text = decode(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));
  const options = new Set([...text.matchAll(/\bOption ([A-Z])\b/g)].map((m) => m[1]));
  const gaps: string[] = [];
  if (options.size < 2) gaps.push('the page offers fewer than two layouts (label them "Option A", "Option B")');
  if (options.size > 3) gaps.push(`the page offers ${String(options.size)} layouts: two or three`);
  if (!/\brecommended\b/i.test(text)) gaps.push('no layout is marked "Recommended"');
  if (!/\bart[ -]direction\b/i.test(text)) gaps.push('no art-direction board (a section titled "Art direction")');
  return gaps;
}

/** Files changed since `base` outside docs/: the mockup step changes no app code. */
function appCode(root: string, base: string): string[] {
  const r = spawnSync('git', ['diff', '--name-only', `${base}...HEAD`], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) return [`git could not compare with ${base}: ${(r.stderr || '').trim().split('\n')[0] ?? ''}`];
  return r.stdout
    .split('\n')
    .filter((f) => f && !f.startsWith('docs/'))
    .map((f) => `app code changed: ${f} (the mockup step changes nothing outside docs/)`);
}

/** Rendered images under the epic's folder: the page links frames kept outside git (ADR 0008). */
function imagesIn(root: string, rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (MEDIA.test(e.name))
        out.push(
          `image in the repo: ${path.relative(root, p)} (move it to ${DESIGN_DIR}/ and \`factory design push\`, ADR 0008)`,
        );
    }
  };
  walk(path.join(root, rel));
  return out.sort();
}

export function checkMockups(
  root: string,
  slug: string,
  opts: { page?: string; base?: string } = {},
): MockupCheck | null {
  const epicText = read(path.join(root, `docs/epics/${slug}.md`));
  if (!epicText) return null;
  const raw = readFrontmatter(epicText).data?.code;
  const code = typeof raw === 'string' ? raw : '';
  const experience = productPaths(root).experience ?? 'docs/product/EXPERIENCE.md';
  const expText = read(path.join(root, experience)).replace(/^---\n[\s\S]*?\n---\n?/, '');
  const page = opts.page ?? `docs/epics/${slug}/mockups/index.html`;
  const html = read(path.resolve(root, page));
  const gaps: string[] = [];
  const screens = uxView([{ file: experience, anchor: '', text: expText }], code, []).screens.map((s) => ({
    name: s.name,
    states: s.states.filter((x) => !x.na).map((x) => x.name),
  }));
  if (!expText) gaps.push(`no EXPERIENCE at ${experience}: run the UX step first`);
  else if (!screens.length) gaps.push(`EXPERIENCE names no screen for ${code || slug} (a "Stories:" line on each)`);
  if (!html) gaps.push(`no mockups page at ${page}`);
  const frames = framesOf(html);
  if (html)
    for (const s of screens)
      for (const st of s.states)
        for (const w of WIDTHS)
          if (!frames.has([norm(s.name), norm(st), String(w)].join('|')))
            gaps.push(`missing frame: ${s.name} · ${st} · ${String(w)}`);
  if (html) gaps.push(...extrasGaps(html));
  const row = stepsOf(sectionsOf(epicText.replace(/^---\n[\s\S]*?\n---\n?/, '')).Steps ?? '').find(
    (r) => r.step.toLowerCase() === 'mockups',
  );
  if (!row?.href) gaps.push("the epic's Mockups row does not link the page");
  if (opts.base) gaps.push(...appCode(root, opts.base));
  gaps.push(...imagesIn(root, `docs/epics/${slug}`));
  return { slug, page, screens, frames: frames.size, gaps };
}

/** The outcome line the epic's Mockups row takes once the check passes. */
export function outcomeOf(x: MockupCheck): string {
  const counts = [...new Set(x.screens.map((s) => s.states.length))];
  const each = counts.length === 1 ? `${String(counts[0])} states each` : `${counts.join(' to ')} states`;
  return `${String(x.screens.length)} screens, ${each}, phone and desktop`;
}

/** The CLI: `factory mockups <slug> [--page <file>] [--base <ref>] [--json]`. Exit 0 when complete, 1 with gaps. */
export function mockupsCli(args: string[], root: string): { code: number; out: string[]; err: string[] } {
  const opt = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const values = new Set([opt('--page'), opt('--base')]);
  const slug = args.find((x) => !x.startsWith('-') && !values.has(x));
  if (!slug)
    return { code: 2, out: [], err: ['Usage: factory mockups <epic slug> [--page <file>] [--base <ref>] [--json]'] };
  const x = checkMockups(root, slug, { page: opt('--page'), base: opt('--base') });
  if (!x) return { code: 2, out: [], err: [`No epic at docs/epics/${slug}.md`] };
  if (args.includes('--json')) return { code: x.gaps.length ? 1 : 0, out: [JSON.stringify(x, null, 2)], err: [] };
  if (x.gaps.length)
    return {
      code: 1,
      out: [],
      err: [`${x.page}: ${String(x.gaps.length)} gap${x.gaps.length === 1 ? '' : 's'}`, ...x.gaps.map((g) => `- ${g}`)],
    };
  return { code: 0, out: [`${x.page}: complete. ${outcomeOf(x)}.`], err: [] };
}
