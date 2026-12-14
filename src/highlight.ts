// Code colours for the evidence report, worked out when the page is written (EVD-06): highlight.js's own browser build,
// which the factory already ships, loaded once in Node. The page carries the coloured spans, never the library.
import { createRequire } from 'node:module';

interface Hljs {
  getLanguage(name: string): unknown;
  highlight(code: string, o: { language: string; ignoreIllegals: boolean }): { value: string };
}
/** highlight.js's browser build: the one file `@highlightjs/cdn-assets` ships, with the common languages in it. */
export const HIGHLIGHTER = createRequire(import.meta.url).resolve('@highlightjs/cdn-assets/highlight.min.js');
let lib: Hljs | null = null;
const hljs = (): Hljs => (lib ??= createRequire(import.meta.url)(HIGHLIGHTER) as Hljs);

/** Text as HTML text: the five characters that could start markup. */
/** A value as text: a string or number as it is, anything else as nothing. */
export const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
export const esc = (s: unknown): string =>
  text(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const LANGS: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  json: 'json',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'bash',
  bash: 'bash',
  sql: 'sql',
  css: 'css',
  scss: 'scss',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  md: 'markdown',
  go: 'go',
  rs: 'rust',
  rb: 'ruby',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  php: 'php',
  graphql: 'graphql',
  diff: 'diff',
  patch: 'diff',
};
/** `src/a.ts:18`, `src/a.ts:18-30` or `src/a.ts`: the language from the extension; null when highlight.js has none. */
export function langOf(file: unknown): string | null {
  const ext = /\.([a-z]+)(?::[\d\-–]+)?$/i.exec(text(file))?.[1]?.toLowerCase() ?? '';
  return LANGS[ext] ?? null;
}

/** The first line a `path:12` or `path:12-20` reference names, or null. */
export function firstLine(file: unknown): number | null {
  const m = /:(\d+)(?:[-–]\d+)?$/.exec(text(file));
  return m ? Number(m[1]) : null;
}

/** Coloured HTML for some code, or the escaped text when the language is unknown. */
export function colour(code: string, lang: string | null): string {
  if (!lang || !hljs().getLanguage(lang)) return esc(code);
  return hljs().highlight(code, { language: lang, ignoreIllegals: true }).value;
}

/**
 * Coloured code cut into lines: a token that spans lines (a comment, a template string) is closed at each line's end
 * and opened again on the next, so every line stands alone in its own element.
 */
export function colourLines(code: string, lang: string | null): string[] {
  const html = colour(code, lang);
  const lines: string[] = [];
  const open: string[] = [];
  let cur = '';
  for (const m of html.matchAll(/(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+)/g)) {
    if (m[1]) {
      open.push(m[1]);
      cur += m[1];
    } else if (m[2]) {
      open.pop();
      cur += m[2];
    } else if (m[3]) {
      lines.push(cur + '</span>'.repeat(open.length));
      cur = open.join('');
    } else cur += m[4] ?? '';
  }
  lines.push(cur);
  return lines;
}

/**
 * A code block: one `<span class="l">` per line, numbered from `first` by CSS (`data-n`), so copying the block gives
 * the code without its numbers.
 */
export function codeBlock(code: string, lang: string | null, first: number | null, label: string): string {
  const trimmed = code.replace(/\n+$/, '');
  if (!first)
    return `<pre tabindex="0" aria-label="${esc(label)}"><code class="hljs">${colour(trimmed, lang)}</code></pre>`;
  const lines = colourLines(trimmed, lang);
  const body = lines.map((l, i) => `<span class="l" data-n="${String(first + i)}">${l}</span>`).join('\n');
  return `<pre class="num" tabindex="0" aria-label="${esc(label)}"><code class="hljs">${body}</code></pre>`;
}

// ---------- the wire: request lines, headers, statuses and JSON bodies ----------

/** Where the bracket at `start` closes, strings skipped; -1 when it never does. */
function jsonEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}
/** A line of the wire as [text, json, text, …]: JSON objects and arrays that parse, the rest as text. */
function jsonParts(line: string): (string | object)[] {
  const parts: (string | object)[] = [];
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '{' && line[i] !== '[') continue;
    const end = jsonEnd(line, i);
    if (end < 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(line.slice(i, end));
    } catch {
      continue;
    }
    if (value === null || typeof value !== 'object') continue;
    parts.push(line.slice(from, i), value);
    from = end;
    i = end - 1;
  }
  parts.push(line.slice(from));
  return parts;
}
const METHOD = /^(\s*)(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(\s+)(\S+)/;
const HEADER = /^(\s*)([A-Za-z][A-Za-z0-9-]*)(:\s)/;
/** Statuses coloured (2xx and 3xx pass, 4xx and 5xx refuse) at a line's start or after an arrow; arrows muted. */
function textPart(text: string, line: string, first: boolean): string {
  let out = '';
  let rest = text;
  if (first) {
    const m = METHOD.exec(rest);
    const h = m ? null : HEADER.exec(rest);
    if (m) {
      out += `${esc(m[1])}<span class="hljs-keyword">${esc(m[2])}</span>${esc(m[3])}<span class="hljs-string">${esc(m[4])}</span>`;
      rest = rest.slice(m[0].length);
    } else if (h && !/^\s*\d/.test(rest)) {
      out += `${esc(h[1])}<span class="hljs-attr">${esc(h[2])}</span>${esc(h[3])}`;
      rest = rest.slice(h[0].length);
    }
  }
  const pieces = rest.split(/(\b[1-5]\d\d\b(?= |$)(?: [A-Z][A-Za-z ]*[A-Za-z])?|unchanged[^)\n]*|\(no [^)]*\)|→)/);
  pieces.forEach((s, j) => {
    if (j % 2 === 0) out += esc(s).replace(/(&lt;[^&\n]*?&gt;)/g, '<span class="hljs-comment">$1</span>');
    else if (/^[1-5]\d\d/.test(s)) {
      const before = line.split(s)[0] ?? '';
      out += /^\s*$|→\s*$/.test(before) ? `<span class="${s[0] && s[0] < '4' ? 'ok' : 'no'}">${esc(s)}</span>` : esc(s);
    } else out += `<span class="${s === '→' ? 'c' : 'ok'}">${esc(s)}</span>`;
  });
  return out;
}
const SHORT_JSON = 48;
/** The wire or the data as one block: statuses and headers marked, JSON bodies coloured and laid out when long. */
export function wireBlock(wire: string, label: string): string {
  const lines = wire.split('\n').map((line) =>
    jsonParts(line)
      .map((part, j) => {
        if (typeof part === 'string') return textPart(part, line, j === 0);
        const flat = JSON.stringify(part);
        if (flat.length <= SHORT_JSON) return colour(flat, 'json');
        const indent = /^\s*/.exec(line)?.[0] ?? '';
        return `\n${indent}${colour(JSON.stringify(part, null, 2).replaceAll('\n', `\n${indent}`), 'json')}`;
      })
      .join(''),
  );
  return `<pre tabindex="0" aria-label="${esc(label)}"><code class="hljs">${lines.join('\n')}</code></pre>`;
}
