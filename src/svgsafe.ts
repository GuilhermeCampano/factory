// The escape hatch of the evidence diagrams (`kind: "svg"`, EVD-06): an SVG the Verifier wrote, kept only as far as an
// allow-list lets it. It is rebuilt from what survives (element names from the list, attributes from the list with
// their values checked and escaped, text escaped), so nothing the input spells oddly can reach the page as markup.

const ELEMENTS = [
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'title',
  'desc',
  'defs',
  'marker',
  'linearGradient',
  'radialGradient',
  'stop',
];
const ELEMENT = new Map(ELEMENTS.map((e) => [e.toLowerCase(), e]));
/** Dropped with everything inside them, whatever else they hold. */
const DROP_SUBTREE = new Set(['script', 'style', 'foreignobject', 'iframe', 'object', 'embed', 'image', 'use', 'a']);

const ATTRIBUTES = [
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'dx',
  'dy',
  'width',
  'height',
  'd',
  'points',
  'viewBox',
  'transform',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'font-size',
  'font-weight',
  'font-family',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'class',
  'id',
  'marker-start',
  'marker-mid',
  'marker-end',
  'refX',
  'refY',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'orient',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'preserveAspectRatio',
  'role',
  'aria-label',
  'aria-hidden',
  'xmlns',
];
const ATTRIBUTE = new Map(ATTRIBUTES.map((a) => [a.toLowerCase(), a]));
const PAINT = new Set(['fill', 'stroke', 'stop-color', 'marker-start', 'marker-mid', 'marker-end']);
/** A paint value: a colour, a CSS variable, currentColor, none, or a reference inside the same SVG. */
const PAINT_VALUE =
  /^(none|currentColor|transparent|inherit|[a-z]{3,20}|#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([\d\s.,%/]+\)|var\(--[\w-]+\)|url\(#[A-Za-z][\w-]*\))$/i;
const NAME_VALUE = /^[A-Za-z][\w\- ]*$/;
const NUMBERISH = /^[\d\s.,%eE+\-a-zA-Z()#]*$/; // numbers, lists, units, transforms like rotate(45 10 10)

/** HTML and XML character references, read back to their characters before any check. */
function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(
      /&(lt|gt|quot|apos|amp);/g,
      (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n] ?? '',
    );
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Why an attribute is refused, or null when it may stay. */
function refused(name: string, value: string): string | null {
  const v = value.trim();
  if (/javascript:|vbscript:|data:|expression\s*\(|@import|\\/i.test(v)) return 'a script or external value';
  if (/url\(/i.test(v) && !/^url\(#[A-Za-z][\w-]*\)$/.test(v)) return 'an external url()';
  if (PAINT.has(name)) return PAINT_VALUE.test(v) ? null : 'an unknown paint';
  if (name === 'id' || name === 'class' || name === 'role') return NAME_VALUE.test(v) ? null : 'an odd name';
  if (name === 'aria-label' || name === 'font-family') return /[<>]/.test(v) ? 'markup' : null;
  if (name === 'xmlns') return v === 'http://www.w3.org/2000/svg' ? null : 'another namespace';
  return NUMBERISH.test(v) ? null : 'an unexpected value';
}

export interface Sanitised {
  /** The rebuilt SVG, or null when nothing usable was left (no root `<svg>`, or too big). */
  svg: string | null;
  /** What was taken out, one line each: for the report's note and the tests. */
  dropped: string[];
}

const MAX = 200_000;
interface Token {
  tok: string;
  close?: string;
  name?: string;
  attrs?: string;
  self?: boolean;
}
/** Where `end` first occurs from `from`, or the end of the text. */
const upTo = (text: string, from: number, end: string) => {
  const i = text.indexOf(end, from);
  return i < 0 ? text.length : i + end.length;
};
/**
 * The input as tokens in one pass: text, comments and declarations, closing tags, and opening tags whose end is found
 * by walking their quotes. Linear in the input, so no spelling of a tag can make it slow.
 */
function* tokens(text: string): Generator<Token> {
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '<') {
      const j = text.indexOf('<', i);
      const end = j < 0 ? text.length : j;
      yield { tok: text.slice(i, end) };
      i = end;
      continue;
    }
    let end: number;
    if (text.startsWith('<!--', i)) end = upTo(text, i + 4, '-->');
    else if (text.startsWith('<![CDATA[', i)) end = upTo(text, i + 9, ']]>');
    else if (text.startsWith('<!', i)) end = upTo(text, i + 2, '>');
    else if (text.startsWith('<?', i)) end = upTo(text, i + 2, '?>');
    else {
      const m = /^<(\/?)\s*([A-Za-z][\w:.-]*)/.exec(text.slice(i, i + 80));
      if (!m) {
        yield { tok: '<' };
        i++;
        continue;
      }
      // The tag ends at the first `>` outside quotes.
      let quote = '';
      let k = i + m[0].length;
      for (; k < text.length; k++) {
        const ch = text[k];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') break;
      }
      const raw = text.slice(i, Math.min(k + 1, text.length));
      const inner = text.slice(i + m[0].length, k);
      if (m[1]) yield { tok: raw, close: m[2] ?? '' };
      else yield { tok: raw, name: m[2] ?? '', attrs: inner.replace(/\/\s*$/, ''), self: /\/\s*$/.test(inner) };
      i = k + 1;
      continue;
    }
    yield { tok: text.slice(i, end) };
    i = end;
  }
}
const ATTR = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/** Keeps the safe part of an SVG: allowed elements and attributes only, no script, no external reference. */
export function sanitizeSvg(input: string): Sanitised {
  const dropped: string[] = [];
  if (typeof input !== 'string' || input.length > MAX)
    return { svg: null, dropped: ['the SVG is missing or over 200 kB'] };
  const out: string[] = [];
  const open: string[] = [];
  let skip = 0; // depth inside a dropped element
  let skipName = '';
  let rooted = false;
  for (const { tok, close, name, attrs = '', self = false } of tokens(input)) {
    if (close !== undefined) {
      const lower = close.toLowerCase();
      if (skip) {
        if (lower === skipName) skip--;
        continue;
      }
      const canon = ELEMENT.get(lower);
      const i = canon ? open.lastIndexOf(canon) : -1;
      if (i >= 0) while (open.length > i) out.push(`</${open.pop() ?? ''}>`);
      if (rooted && !open.length) break; // the root closed: anything after it is not part of the picture
      continue;
    }
    if (name !== undefined) {
      const lower = name.toLowerCase();
      if (skip) {
        if (lower === skipName && !self) skip++;
        continue;
      }
      const canon = ELEMENT.get(lower);
      if (!canon || (!rooted && canon !== 'svg')) {
        dropped.push(`<${name}>`);
        if (!self && (DROP_SUBTREE.has(lower) || !canon)) {
          skip = 1;
          skipName = lower;
        }
        continue;
      }
      rooted = true;
      const kept: string[] = [];
      for (const a of attrs.matchAll(ATTR)) {
        const an = (a[1] ?? '').toLowerCase();
        const value = decode(a[2] ?? a[3] ?? a[4] ?? '');
        const attr = ATTRIBUTE.get(an);
        if (!attr) {
          dropped.push(`${an}= on <${canon}>`);
          continue;
        }
        const why = refused(attr, value);
        if (why) dropped.push(`${attr}= on <${canon}>: ${why}`);
        else kept.push(` ${attr}="${esc(value)}"`);
      }
      out.push(`<${canon}${kept.join('')}${self ? '/>' : '>'}`);
      if (!self) open.push(canon);
      continue;
    }
    if (skip) continue;
    if (tok.startsWith('<!--')) continue;
    if (tok.startsWith('<')) {
      dropped.push(tok.slice(0, 20));
      continue;
    }
    if (open.length) out.push(esc(decode(tok)));
  }
  while (open.length) out.push(`</${open.pop() ?? ''}>`);
  return { svg: rooted ? out.join('') : null, dropped };
}
