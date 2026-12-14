// The evidence report's diagrams (EVD-06): one renderer per kind, each drawing inline SVG in the Architecture Guide's
// vocabulary (boxes, numbered steps, labelled arrows, lanes with lifelines) with classes only, so the page's CSS
// variables colour them in the light and the dark theme. The shapes the Verifier gives are checked by
// `diagramProblems` (src/answer.ts) before they get here; anything still odd is skipped, never drawn wrong.
import { esc } from './highlight.js';
import { sanitizeSvg } from './svgsafe.js';

export const DIAGRAM_KINDS = ['flow', 'sequence', 'layers', 'state', 'tree', 'svg', 'text'] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];
export type Tone = 'main' | 'ok' | 'bad' | 'muted' | 'gap';
export interface DNode {
  id?: string;
  label: string;
  text?: string;
  ref?: string;
  tone?: Tone;
}
export interface DEdge {
  from: string;
  to: string;
  label?: string;
  tone?: Tone;
}
export interface TreeNode extends DNode {
  children?: TreeNode[];
}
export interface Diagram {
  kind: DiagramKind;
  title: string;
  cases?: string[];
  caption?: string;
  nodes?: DNode[];
  edges?: DEdge[];
  lanes?: DNode[];
  messages?: (DEdge & { ref?: string })[];
  spans?: { from: number; to: number; label: string }[];
  layers?: { label: string; nodes: DNode[] }[];
  states?: DNode[];
  transitions?: (DEdge & { ref?: string })[];
  initial?: string;
  root?: TreeNode;
  svg?: string;
  text?: string;
}

const W = 200; // a box's width
const CH = 7; // an average character's width at 13px, for wrapping
/** Words wrapped to lines of at most `max` characters; a word longer than that gets a line of its own. */
export function wrap(text: string | undefined, max: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const w of (text ?? '').split(/\s+/).filter(Boolean)) {
    if (cur && cur.length + 1 + w.length > max) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines;
}
/** `src/very/long/path/file.ts:12` shortened to fit a box: the file name and line, the whole path in a tooltip. */
const shortRef = (ref: string, max: number) => (ref.length <= max ? ref : (ref.split('/').pop() ?? ref).slice(-max));
const tone = (t: Tone | undefined) => (t ? ` ${t}` : '');

/** One box: a step number when given, the label, wrapped text, and the file:line it rests on. */
function box(x: number, y: number, n: DNode, h: number, step?: number): string {
  const lx = step ? x + 34 : x + 12;
  const label = wrap(n.label, Math.floor((W - (lx - x) - 10) / (CH + 0.6)));
  const text = wrap(n.text, Math.floor((W - 20) / CH));
  let yy = y + 22;
  const parts = [`<rect class="dg-box${tone(n.tone)}" x="${x}" y="${y}" width="${W}" height="${h}" rx="10"/>`];
  if (step)
    parts.push(
      `<g class="dg-step"><circle cx="${x + 18}" cy="${y + 18}" r="10"/><text x="${x + 18}" y="${y + 22}">${step}</text></g>`,
    );
  for (const l of label) {
    parts.push(`<text class="dg-lbl" x="${lx}" y="${yy}">${esc(l)}</text>`);
    yy += 17;
  }
  for (const l of text) {
    parts.push(`<text class="dg-txt" x="${x + 12}" y="${yy}">${esc(l)}</text>`);
    yy += 16;
  }
  if (n.ref)
    parts.push(
      `<text class="dg-ref" x="${x + 12}" y="${y + h - 10}"><title>${esc(n.ref)}</title>${esc(shortRef(n.ref, 27))}</text>`,
    );
  return parts.join('');
}
/** The height a box needs for its lines. */
function boxHeight(n: DNode, step = false): number {
  const label = wrap(n.label, Math.floor((W - (step ? 44 : 22)) / (CH + 0.6))).length;
  const text = wrap(n.text, Math.floor((W - 20) / CH)).length;
  return 16 + label * 17 + text * 16 + (n.ref ? 22 : 6);
}
const markers = (id: string) =>
  `<defs>${['main', 'muted', 'bad', 'ok']
    .map(
      (t) =>
        `<marker id="${id}-${t}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="dg-head ${t}"/></marker>`,
    )
    .join('')}</defs>`;
const head = (id: string, t: Tone | undefined) =>
  `url(#${id}-${t === 'bad' ? 'bad' : t === 'ok' ? 'ok' : t === 'muted' || t === 'gap' ? 'muted' : 'main'})`;
const arrowLabel = (x: number, y: number, label: string | undefined, anchor = 'middle') =>
  label ? `<text class="dg-arl" x="${x}" y="${y}" text-anchor="${anchor}">${esc(label)}</text>` : '';
const svgOf = (id: string, w: number, h: number, title: string, body: string) =>
  `<svg class="dg" viewBox="0 0 ${Math.ceil(w)} ${Math.ceil(h)}" width="${Math.ceil(w)}" height="${Math.ceil(h)}" role="img" aria-labelledby="${id}-t"><title id="${id}-t">${esc(title)}</title>${markers(id)}${body}</svg>`;

/** Boxes and arrows, left to right by how far each is from a start, branches stacked; a step number per box. */
function flow(d: Diagram, id: string): string {
  const nodes = d.nodes ?? [];
  const edges = (d.edges ?? []).filter((e) => nodes.some((n) => n.id === e.from) && nodes.some((n) => n.id === e.to));
  // An arrow back to a box already on the path (a retry, a loop) is drawn under the boxes and does not push its target
  // right; the rest give each box its column: the longest path from a start.
  const back = new Set<DEdge>();
  const seen = new Map<string, 1 | 2>();
  const visit = (nid: string) => {
    seen.set(nid, 1);
    for (const e of edges.filter((x) => x.from === nid)) {
      const s = seen.get(e.to);
      if (s === 1) back.add(e);
      else if (!s) visit(e.to);
    }
    seen.set(nid, 2);
  };
  for (const n of nodes) if (!seen.has(n.id ?? '')) visit(n.id ?? '');
  const rank = new Map(nodes.map((n) => [n.id ?? '', 0]));
  for (let pass = 0; pass < nodes.length; pass++)
    for (const e of edges) {
      if (back.has(e)) continue;
      const r = (rank.get(e.from) ?? 0) + 1;
      if (r > (rank.get(e.to) ?? 0)) rank.set(e.to, r);
    }
  const cols = new Map<number, string[]>();
  for (const n of nodes) {
    const r = rank.get(n.id ?? '') ?? 0;
    cols.set(r, [...(cols.get(r) ?? []), n.id ?? '']);
  }
  const H = Math.max(...nodes.map((n) => boxHeight(n, true)), 60);
  const GX = 50,
    GY = 34;
  const pos = new Map<string, { x: number; y: number }>();
  for (const [r, ids] of cols) ids.forEach((nid, i) => pos.set(nid, { x: 2 + r * (W + GX), y: 2 + i * (H + GY) }));
  const width = 4 + cols.size * (W + GX) - GX + (back.size ? 20 : 0);
  const rows = Math.max(...[...cols.values()].map((c) => c.length));
  let height = 4 + rows * (H + GY) - GY;
  const lines: string[] = [];
  let below = 0;
  for (const e of edges) {
    const a = pos.get(e.from),
      b = pos.get(e.to);
    if (!a || !b) continue;
    if (b.x > a.x) {
      const ax = a.x + W,
        ay = a.y + H / 2,
        bx = b.x,
        by = b.y + H / 2,
        mx = ax + GX / 2;
      lines.push(
        `<path class="dg-ar${tone(e.tone)}" d="M${ax},${ay} H${mx} V${by} H${bx - 2}" marker-end="${head(id, e.tone)}"/>`,
        arrowLabel(bx - 6, by - 6, e.label, 'end'),
      );
    } else {
      // Back to an earlier box (a retry, a loop): under the boxes, so it crosses nothing.
      below += 18;
      const yb = height + below;
      // Out of the box's right side and down its gap, so it crosses no box below it.
      const side = a.x + W + 10 + below / 3;
      lines.push(
        `<path class="dg-ar${tone(e.tone)}" d="M${a.x + W},${a.y + H / 2 + 8} H${side} V${yb} H${b.x + W / 2} V${b.y + H + 2}" marker-end="${head(id, e.tone)}"/>`,
        arrowLabel((a.x + b.x + W) / 2, yb - 4, e.label),
      );
    }
  }
  height += below + (below ? 8 : 0);
  const boxes = nodes.map((n, i) => {
    const p = pos.get(n.id ?? '') ?? { x: 0, y: 0 };
    return box(p.x, p.y, n, H, i + 1);
  });
  return svgOf(id, width, height, d.title, lines.join('') + boxes.join(''));
}

/** Lanes with dashed lifelines and numbered messages down the page; a span marks messages (say, not captured). */
function sequence(d: Diagram, id: string): string {
  const lanes = d.lanes ?? [];
  const msgs = d.messages ?? [];
  const LW = 220,
    top = 76,
    step = 52;
  const x = new Map(lanes.map((l, i) => [l.id ?? '', 2 + LW / 2 + i * LW]));
  const width = 4 + lanes.length * LW;
  const height = top + msgs.length * step + 20 + (d.spans ?? []).length * 18;
  const parts: string[] = [];
  for (const s of d.spans ?? []) {
    const within = msgs.slice(s.from - 1, s.to);
    if (!within.length) continue;
    const xs = within.flatMap((m) => [x.get(m.from) ?? 0, x.get(m.to) ?? 0]);
    const x0 = Math.min(...xs) - 70,
      x1 = Math.max(...xs) + 70;
    const off = (d.spans ?? []).filter((sp) => sp.to < s.from).length * 18;
    const y0 = top + (s.from - 1) * step + off - 28,
      y1 = top + (s.to - 1) * step + off + 46;
    parts.push(
      `<rect class="dg-span" x="${Math.max(x0, 2)}" y="${y0}" width="${Math.min(x1, width - 2) - Math.max(x0, 2)}" height="${y1 - y0}" rx="10"/>`,
      `<text class="dg-spantxt" x="${Math.min(x1, width - 2) - 8}" y="${y1 - 8}" text-anchor="end">${esc(s.label)}</text>`,
    );
  }
  for (const l of lanes) {
    const cx = x.get(l.id ?? '') ?? 0;
    parts.push(
      `<rect class="dg-lane" x="${cx - LW / 2 + 8}" y="2" width="${LW - 16}" height="46" rx="10"/>`,
      `<text class="dg-lbl" x="${cx}" y="22" text-anchor="middle">${esc(l.label)}</text>`,
      l.text ? `<text class="dg-txt" x="${cx}" y="39" text-anchor="middle">${esc(l.text)}</text>` : '',
      `<line class="dg-life" x1="${cx}" y1="50" x2="${cx}" y2="${height - 4}"/>`,
    );
  }
  msgs.forEach((m, i) => {
    // A message after a span's end starts below the span's label.
    const y = top + i * step + (d.spans ?? []).filter((sp) => sp.to < i + 1).length * 18;
    const a = x.get(m.from),
      b = x.get(m.to);
    if (a === undefined || b === undefined) return;
    const cls = `dg-msg${m.tone === 'bad' ? ' bad' : m.tone === 'muted' ? ' back' : ''}`;
    if (a === b) {
      parts.push(
        `<path class="${cls}" d="M${a},${y} h40 v16 h-36" marker-end="${head(id, m.tone)}"/>`,
        `<text class="dg-arl" x="${a + 48}" y="${y + 4}">${esc(m.label)}</text>`,
        m.ref ? `<text class="dg-ref" x="${a + 48}" y="${y + 20}">${esc(m.ref)}</text>` : '',
      );
    } else {
      const dir = b > a ? 1 : -1;
      parts.push(
        `<path class="${cls}" d="M${a + dir * 4},${y} H${b - dir * 4}" marker-end="${head(id, m.tone)}"/>`,
        `<text class="dg-arl" x="${(a + b) / 2}" y="${y - 7}" text-anchor="middle">${esc(m.label)}</text>`,
        m.ref ? `<text class="dg-ref" x="${(a + b) / 2}" y="${y + 15}" text-anchor="middle">${esc(m.ref)}</text>` : '',
      );
    }
    parts.push(
      `<g class="dg-step"><circle cx="${a - (b >= a ? 16 : -16)}" cy="${y}" r="10"/><text x="${a - (b >= a ? 16 : -16)}" y="${y + 4}">${i + 1}</text></g>`,
    );
  });
  return svgOf(id, width, height, d.title, parts.join(''));
}

/** Stacked containers (C4-like): each layer a labelled band of boxes, arrows between boxes by id. */
function layers(d: Diagram, id: string): string {
  const ls = d.layers ?? [];
  const GX = 24,
    PAD = 16,
    LH = 26;
  const H = Math.max(...ls.flatMap((l) => l.nodes.map((n) => boxHeight(n))), 56);
  const width = 4 + Math.max(...ls.map((l) => l.nodes.length), 1) * (W + GX) - GX + 2 * PAD;
  const pos = new Map<string, { x: number; y: number }>();
  const parts: string[] = [];
  let y = 2;
  for (const l of ls) {
    const bandH = LH + H + PAD;
    parts.push(
      `<rect class="dg-layer" x="2" y="${y}" width="${width - 4}" height="${bandH}" rx="12"/>`,
      `<text class="dg-layertxt" x="${PAD}" y="${y + 19}">${esc(l.label)}</text>`,
    );
    l.nodes.forEach((n, i) => {
      const bx = 2 + PAD + i * (W + GX);
      if (n.id) pos.set(n.id, { x: bx, y: y + LH });
      parts.push(box(bx, y + LH, n, H));
    });
    y += bandH + 30;
  }
  const lines: string[] = [];
  for (const e of d.edges ?? []) {
    const a = pos.get(e.from),
      b = pos.get(e.to);
    if (!a || !b) continue;
    const down = b.y > a.y;
    const x1 = a.x + W / 2,
      x2 = b.x + W / 2;
    const y1 = down ? a.y + H : a.y,
      y2 = down ? b.y - 2 : b.y + H + 2;
    const mid = (y1 + y2) / 2;
    lines.push(
      `<path class="dg-ar${tone(e.tone)}" d="M${x1},${y1} V${mid} H${x2} V${y2}" marker-end="${head(id, e.tone)}"/>`,
      arrowLabel(x2 + 6, mid - 4, e.label, 'start'),
    );
  }
  return svgOf(id, width, y - 28, d.title, parts.join('') + lines.join(''));
}

/** States in a row; transitions forward arc above, backward arc below, a loop over its state; each one numbered. */
function state(d: Diagram, id: string): string {
  const ss = d.states ?? [];
  const GX = 90;
  const H = Math.max(...ss.map((n) => boxHeight(n)), 56);
  const tr = (d.transitions ?? []).filter((t) => ss.some((s) => s.id === t.from) && ss.some((s) => s.id === t.to));
  const above =
    30 +
    tr.filter((t) => t.from === t.to || ss.findIndex((s) => s.id === t.to) > ss.findIndex((s) => s.id === t.from))
      .length *
      22;
  const belowN = tr.filter((t) => ss.findIndex((s) => s.id === t.to) < ss.findIndex((s) => s.id === t.from)).length;
  const x0 = d.initial ? 46 : 2;
  const xOf = (sid: string) => x0 + ss.findIndex((s) => s.id === sid) * (W + GX);
  const y = above + 4;
  const parts: string[] = [];
  if (d.initial && ss.some((s) => s.id === d.initial)) {
    const ix = xOf(d.initial);
    parts.push(
      `<circle class="dg-start" cx="14" cy="${y + H / 2}" r="8"/>`,
      `<path class="dg-ar" d="M22,${y + H / 2} H${ix - 2}" marker-end="${head(id, 'main')}"/>`,
    );
  }
  let up = 0,
    down = 0;
  tr.forEach((t, i) => {
    const a = xOf(t.from) + W / 2,
      b = xOf(t.to) + W / 2;
    const n = i + 1;
    let d0: string, lx: number, ly: number;
    if (t.from === t.to) {
      up += 1;
      const r = 18 + up * 8;
      d0 = `M${a - 30},${y} C${a - 30},${y - r * 1.6} ${a + 30},${y - r * 1.6} ${a + 30},${y - 2}`;
      lx = a;
      ly = y - r * 1.2 - 6;
    } else if (b > a) {
      up += 1;
      const r = 14 + up * 22;
      d0 = `M${a + 20},${y} C${a + 20},${y - r} ${b - 20},${y - r} ${b - 20},${y - 2}`;
      lx = (a + b) / 2;
      ly = y - r * 0.75 - 4;
    } else {
      down += 1;
      const r = 14 + down * 22;
      d0 = `M${a - 20},${y + H} C${a - 20},${y + H + r} ${b + 20},${y + H + r} ${b + 20},${y + H + 2}`;
      lx = (a + b) / 2;
      ly = y + H + r * 0.75 + 14;
    }
    parts.push(
      `<path class="dg-ar${tone(t.tone)}" d="${d0}" marker-end="${head(id, t.tone)}"/>`,
      `<g class="dg-step"><circle cx="${lx - 4 - (t.label ? (t.label.length * 6.5) / 2 : 0) - 10}" cy="${ly - 4}" r="9"/><text x="${lx - 4 - (t.label ? (t.label.length * 6.5) / 2 : 0) - 10}" y="${ly}">${n}</text></g>`,
      arrowLabel(lx, ly, t.ref ? `${t.label ?? ''} (${t.ref})` : t.label),
    );
  });
  ss.forEach((s) => parts.push(box(xOf(s.id ?? ''), y, s, H)));
  const width = x0 + ss.length * (W + GX) - GX + 4;
  const height = y + H + 20 + belowN * 22 + (belowN ? 20 : 0);
  return svgOf(id, width, height, d.title, parts.join(''));
}

/** A hierarchy, top down: leaves side by side, each parent centred over its children. */
function tree(d: Diagram, id: string): string {
  const root = d.root;
  if (!root) return '';
  const GX = 24,
    GY = 46;
  const all: { n: TreeNode; depth: number }[] = [];
  const walk = (n: TreeNode, depth: number) => {
    all.push({ n, depth });
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  walk(root, 0);
  const H = Math.max(...all.map((a) => boxHeight(a.n)), 56);
  const xs = new Map<TreeNode, number>();
  let leaf = 0;
  const place = (n: TreeNode): number => {
    const kids = n.children ?? [];
    const x = kids.length ? kids.map(place).reduce((s, v) => s + v, 0) / kids.length : 2 + leaf++ * (W + GX);
    xs.set(n, x);
    return x;
  };
  place(root);
  const parts: string[] = [];
  for (const { n, depth } of all) {
    const x = xs.get(n) ?? 0,
      y = 2 + depth * (H + GY);
    for (const c of n.children ?? []) {
      const cx = (xs.get(c) ?? 0) + W / 2,
        cy = y + H + GY;
      parts.push(
        `<path class="dg-ar" d="M${x + W / 2},${y + H} V${y + H + GY / 2} H${cx} V${cy - 2}" marker-end="${head(id, 'main')}"/>`,
      );
    }
    parts.push(box(x, y, n, H));
  }
  const depth = Math.max(...all.map((a) => a.depth));
  return svgOf(id, 4 + leaf * (W + GX) - GX, 4 + (depth + 1) * (H + GY) - GY, d.title, parts.join(''));
}

/** One diagram as the report's figure: the SVG (or the text), its title, its caption and the cases it explains. */
export function renderDiagram(d: Diagram, index: number): string {
  const id = `dg${String(index)}`;
  let body = '';
  let note = '';
  switch (d.kind) {
    case 'flow':
      body = flow(d, id);
      break;
    case 'sequence':
      body = sequence(d, id);
      break;
    case 'layers':
      body = layers(d, id);
      break;
    case 'state':
      body = state(d, id);
      break;
    case 'tree':
      body = tree(d, id);
      break;
    case 'svg': {
      const s = sanitizeSvg(d.svg ?? '');
      body = s.svg ?? '';
      if (s.dropped.length)
        note = `<p class="sub">Taken out of this SVG: ${esc(s.dropped.slice(0, 6).join('; '))}.</p>`;
      if (!s.svg) note = '<p class="sub">This SVG could not be shown safely, so it is left out.</p>';
      break;
    }
    case 'text':
      body = `<pre class="dg-text" tabindex="0">${esc(d.text ?? '')}</pre>`;
      break;
  }
  const cases = (d.cases ?? []).map((c) => `<a href="#case-${esc(c)}">${esc(c)}</a>`).join(', ');
  return `<figure class="fig" id="diagram-${String(index + 1)}"><h3>${esc(d.title)}</h3><div class="figscroll">${body}</div>${note}<figcaption>${d.caption ? esc(d.caption) : ''}${cases ? `${d.caption ? ' ' : ''}Explains ${cases}.` : ''}</figcaption></figure>`;
}
