// The evidence report (EVD-06): evidence.json written out as the page the board serves and the static copy publishers
// upload. Rendered here, in Node, so the page carries its coloured code and its diagrams as plain markup and needs no
// library at all: a summary with an honest score, the diagrams, then one open card per case, grouped by what the
// person does. Every value from the record is escaped; only highlight.js's spans and the diagram renderers' SVG are
// markup, and a Verifier-written SVG is sanitised first (src/svgsafe.ts).
import type { Baselines } from './baselines.js';
import { renderDiagram, type Diagram } from './diagrams.js';
import { resultOf, scoreOf, type Result } from './evidence.js';
import { codeBlock, esc, firstLine, langOf, text, wireBlock } from './highlight.js';

interface Test {
  file?: string;
  line?: number;
  name?: string;
}
interface Excerpt {
  file?: string;
  why?: string;
  snippet?: string;
  cases?: string[];
}
export interface ReportCase {
  id?: string;
  kind?: string;
  text?: string;
  check?: string;
  result?: string;
  proof?: string;
  /** The commit a case was proven on, when a re-verify after a CI-only fix did not run it again (#235). */
  carriedFrom?: string;
  /** The screen next to its mockup (#238): each difference, intended or a defect. */
  design?: { ref?: string; differences?: { text?: string; verdict?: string; spec?: string }[] };
  gap?: string;
  group?: string;
  learn?: string;
  tests?: Test[];
  shots?: string[];
  wire?: string;
  wireFrom?: string;
  code?: Excerpt;
  dom?: string;
  data?: string | { before?: string; after?: string; source?: string };
}
export interface ReportRecord {
  number?: number;
  title?: string;
  code?: string;
  kind?: string;
  journey?: string;
  stories?: number[];
  pr?: number | null;
  spec?: string;
  at?: string;
  round?: number;
  summary?: string;
  cases?: ReportCase[];
  ran?: string[];
  found?: string[];
  excerpts?: Excerpt[];
  diagrams?: Diagram[];
  noDiagram?: string;
  openFindings?: { text?: string; where?: string; cases?: string[] }[];
  otherShots?: string[];
  /** The screenshot baselines the PR changes, base next to head (src/baselines.ts). */
  baselines?: Baselines;
}
export interface ReportOptions {
  /** The address of a screenshot: the board's /api/shot, or a data: URI in a static copy. */
  shot: (file: string) => string;
  /** On the board: a link back to the card. A static copy has none. */
  board?: boolean;
}

const LABEL: Record<Result, string> = {
  pass: 'Pass',
  partial: 'Partial',
  'for-you': 'For you',
  ci: 'By CI',
  fail: 'Fail',
};
const ORDER: Result[] = ['pass', 'partial', 'for-you', 'ci', 'fail'];
const countKey = (r: Result) => (r === 'for-you' ? 'forYou' : r);

/** `code` in the Verifier's sentences, as code. */
const inline = (t: unknown) =>
  text(t)
    .split(/(`[^`\n]+`)/)
    .map((s) => (s.length > 2 && s.startsWith('`') && s.endsWith('`') ? `<code>${esc(s.slice(1, -1))}</code>` : esc(s)))
    .join('');
const block = (label: string, html: string) => `<div class="blk"><p class="label">${label}</p>${html}</div>`;

/** A piece of code with its file:line, numbered from the line it starts on. */
function codeFigure(x: Excerpt, label: string): string {
  if (!x.snippet) return '';
  return `<figure class="snip"><figcaption><code>${esc(x.file ?? '')}</code>${x.why ? ` <span class="why">${inline(x.why)}</span>` : ''}</figcaption>${codeBlock(x.snippet, langOf(x.file), firstLine(x.file), label)}</figure>`;
}

function shotsOf(c: ReportCase, o: ReportOptions): string {
  const shots = c.shots ?? [];
  if (!shots.length) return '';
  return `<div class="shots">${shots
    .map((f) => {
      const alt = `${c.id ?? ''}: ${c.text ?? ''} (${f})`;
      return `<figure><button type="button" class="zoom" data-src="${esc(o.shot(f))}" data-alt="${esc(alt)}" aria-label="Zoom: ${esc(alt)}"><img src="${esc(o.shot(f))}" alt="${esc(alt)}" loading="lazy"></button><figcaption>${esc(f)}</figcaption></figure>`;
    })
    .join('')}</div>`;
}

function dataOf(c: ReportCase): string {
  const d = c.data;
  if (!d) return '';
  if (typeof d === 'string') return block('The data, before → after', wireBlock(d, `${c.id ?? ''}: the data`));
  return block(
    `The data, before and after${d.source ? ` <span class="why">${inline(d.source)}</span>` : ''}`,
    `<div class="pair">${wireBlock(d.before ?? '', `${c.id ?? ''}: before`)}${wireBlock(d.after ?? '', `${c.id ?? ''}: after`)}</div>`,
  );
}

/** One side of a before / after pair: the image, or why there is none. */
function side(label: string, file: string, shot: string | undefined, none: string, o: ReportOptions): string {
  const alt = `${label}: ${file}`;
  const body = shot
    ? `<button type="button" class="zoom" data-src="${esc(o.shot(shot))}" data-alt="${esc(alt)}" aria-label="Zoom: ${esc(alt)}"><img src="${esc(o.shot(shot))}" alt="${esc(alt)}" loading="lazy"></button>`
    : `<p class="none">${esc(none)}</p>`;
  return `<figure><figcaption class="label">${esc(label)}</figcaption>${body}</figure>`;
}

const CHANGE = { changed: '', new: 'New screen', removed: 'Removed' } as const;

/** Before / after: each changed screenshot baseline from the base branch next to the PR's, phone screens first. */
export function baselinesSection(b: Baselines | undefined, o: ReportOptions): string {
  const pairs = b?.pairs ?? [];
  if (!b || !pairs.length) return '';
  const n = b.total;
  const left = b.leftOut
    ? ` ${String(b.leftOut)} more ${b.leftOut === 1 ? 'is' : 'are'} left out, past the cap on pairs or on the images' size.`
    : '';
  const at = b.base && b.head ? ` Base \`${b.base.slice(0, 7)}\`, PR head \`${b.head.slice(0, 7)}\`.` : '';
  const items = pairs
    .map((p) => {
      const name = p.file.split('/').pop() ?? p.file;
      const dir = p.file.slice(0, p.file.length - name.length);
      const tag = CHANGE[p.change] ? ` <span class="tag nc">${CHANGE[p.change]}</span>` : '';
      const note = p.note ? ` <span class="sub">(${esc(p.note)})</span>` : '';
      const tooLarge = 'Too large to show';
      return `<div class="bapair"><p class="baname"><code>${esc(name)}</code>${tag}${note}${dir ? ` <span class="sub">${esc(dir)}</span>` : ''}</p><div class="ba">${side(
        'Before (base)',
        p.file,
        p.before,
        p.change === 'new' ? 'New screen: no baseline on the base branch' : tooLarge,
        o,
      )}${side('After (PR)', p.file, p.after, p.change === 'removed' ? 'Removed by this PR' : tooLarge, o)}</div></div>`;
    })
    .join('');
  return `<section aria-labelledby="beforeafter"><h2 id="beforeafter">Before / after</h2><p class="sub">${inline(
    `${String(n)} screenshot baseline${n === 1 ? '' : 's'} ${n === 1 ? 'changes' : 'change'} in this PR, phone first.${at}${left}`,
  )}</p>${items}</section>`;
}

/** One case: its title and result, one line on what it teaches, and its proof, open. */
function caseCard(c: ReportCase, o: ReportOptions, own: Excerpt[], elsewhere: Map<Excerpt, string>): string {
  const r = resultOf(c.result);
  const id = c.id ?? '';
  const shots = shotsOf(c, o);
  const tests = (c.tests ?? []).filter((t) => t.file || t.name);
  const shared = [...elsewhere].filter(([x]) => x.cases?.includes(id)).map(([, first]) => first);
  const carried = c.carriedFrom ?? '';
  const diffs = c.design?.differences ?? [];
  const design = c.design?.ref
    ? block(
        `Against the mockup <code>${esc(c.design.ref)}</code>`,
        diffs.length
          ? `<ul>${diffs.map((d) => `<li><span class="tag${d.verdict === 'defect' ? ' nc' : ''}">${d.verdict === 'defect' ? 'Defect' : 'Intended'}</span> ${inline(d.text ?? '')}${d.spec ? ` <span class="sub">(${inline(d.spec)})</span>` : ''}</li>`).join('')}</ul>`
          : '<p>No visible difference.</p>',
      )
    : '';
  const proof = [
    carried
      ? `<p><span class="tag nc">Carried over: proven on ${esc(carried.slice(0, 7))}, not run again after a CI-only fix</span></p>`
      : '',
    c.proof ? `<p>${inline(c.proof)}</p>` : '',
    design,
    r === 'partial' && c.gap ? `<p class="gap"><strong>Gap:</strong> ${inline(c.gap)}</p>` : '',
    tests.length
      ? `<ul class="tests">${tests.map((t) => `<li><code>${esc(t.file ?? '')}${t.line ? `:${String(t.line)}` : ''}</code> ${esc(t.name ?? '')}</li>`).join('')}</ul>`
      : '',
    c.wire
      ? block(
          c.wireFrom
            ? `Requests and answers <span class="tag nc">Shape from ${esc(c.wireFrom)}, not captured by this run</span>`
            : 'Requests and answers',
          wireBlock(c.wire, `${id}: requests and answers`),
        )
      : '',
    dataOf(c),
    c.dom
      ? block(
          'The screen, as the browser exposes it',
          `<pre tabindex="0" aria-label="${esc(id)}: the screen">${esc(c.dom)}</pre>`,
        )
      : '',
    c.code?.snippet ? block('The code that decides it', codeFigure(c.code, `${id}: ${c.code.file ?? 'code'}`)) : '',
    ...own.map((x) => block('The code that decides it', codeFigure(x, `${id}: ${x.file ?? 'code'}`))),
    shared.length
      ? `<p class="sub">Decided by the code shown with ${shared.map((s) => `<a href="#case-${esc(s)}">${esc(s)}</a>`).join(', ')}.</p>`
      : '',
  ].join('');
  return `<article class="case${shots ? ' withshots' : ''}" id="case-${esc(id)}" data-s="${r}">
<header><span class="ticket">${esc(id)}</span><span class="st ${r}">${LABEL[r]}</span>${c.kind ? `<span class="kind ${esc(c.kind)}">${esc(c.kind)}</span>` : ''}<h3>${esc(c.text)}</h3></header>
${c.learn ? `<p class="learn"><b>Learn:</b> ${inline(c.learn)}</p>` : ''}
<details open><summary>Proof${c.check ? ` · checked by ${esc(c.check)}` : ''}</summary><div class="body">${shots}<div class="proof">${proof}</div></div></details></article>`;
}

/** The report's markup, for the page's `<!--report-->`: the header, the score, the diagrams, the cases, the rest. */
export function renderReport(e: ReportRecord, o: ReportOptions): string {
  const cases = e.cases ?? [];
  const s = scoreOf(cases);
  const journey = e.kind === 'journey';
  const meta = [
    e.code,
    journey && `Journey across ${(e.stories ?? []).map((x) => `#${String(x)}`).join(', ')}`,
    e.pr && `PR #${String(e.pr)}`,
    e.spec,
    journey && e.journey,
    e.round
      ? journey
        ? `run ${String(e.round + 1)}`
        : `after ${String(e.round)} fix round${e.round > 1 ? 's' : ''}`
      : null,
    e.at && !Number.isNaN(Date.parse(e.at))
      ? new Date(e.at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
      : null,
  ].filter(Boolean) as string[];

  // Each excerpt shows once: in the first case it names, or in "The code behind it" when it names none.
  const excerpts = e.excerpts ?? [];
  const firstOf = new Map<Excerpt, string>();
  for (const x of excerpts) {
    const first = cases.find((c) => c.id && x.cases?.includes(c.id))?.id;
    if (first) firstOf.set(x, first);
  }
  const loose = excerpts.filter((x) => !firstOf.has(x));

  // Grouped by what the person does, in the order the groups first appear; ungrouped cases last.
  const groups: [string, ReportCase[]][] = [];
  for (const c of cases) {
    const g = c.group?.trim() || '';
    const at = groups.find(([name]) => name === g);
    if (at) at[1].push(c);
    else groups.push([g, [c]]);
  }
  groups.sort(([a], [b]) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0));
  const grouped = groups.some(([g]) => g);
  const cards = groups
    .map(([g, cs]) => {
      const html = cs
        .map((c) => {
          const own = [...firstOf].filter(([, first]) => first === c.id).map(([x]) => x);
          const elsewhere = new Map(
            [...firstOf].filter(([x, first]) => first !== c.id && x.cases?.includes(c.id ?? '')),
          );
          return caseCard(c, o, own, elsewhere);
        })
        .join('\n');
      return grouped
        ? `<section class="group"><h3 class="gh">${esc(g || 'Other cases')} <span class="n">${String(cs.length)}</span></h3>${html}</section>`
        : html;
    })
    .join('\n');

  const segs = ORDER.filter((r) => s[countKey(r)])
    .map((r) => {
      const n = s[countKey(r)];
      return `<button type="button" class="seg ${r}" data-f="${r}" style="flex-grow:${String(n)}" aria-pressed="false"><strong>${String(n)}</strong> ${LABEL[r].toLowerCase()}</button>`;
    })
    .join('');
  const diagrams = (e.diagrams ?? []).map((d, i) => renderDiagram(d, i)).join('');
  const others = e.otherShots ?? [];
  const found = e.found ?? [];
  const open = e.openFindings ?? [];

  return `<header class="top">
<div class="toprow"><p class="sub">${o.board ? `<a id="home" href="/#/card/${String(e.number ?? '')}">← Back to the board</a>` : 'Factory'} · Evidence</p><button type="button" class="btn ghost" id="theme">Dark</button></div>
<h1>#${String(e.number ?? '')} ${esc(e.title)}</h1>
${meta.length ? `<p class="sub">${esc(meta.join(' · '))}</p>` : ''}
${e.summary ? `<p class="verdict">${inline(e.summary)}</p>` : ''}
${e.ran?.length ? `<ul class="ran">${e.ran.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
</header>
<main>
<section class="panel" aria-label="Score">
${cases.length ? `<div class="bar" role="group" aria-label="Show only the cases with this result">${segs}</div>` : '<p>No cases were recorded.</p>'}
<div class="tools"><span class="sub">${String(s.pass)} pass · ${String(s.partial)} partial · ${String(s.forYou)} for you${s.ci ? ` · ${String(s.ci)} by CI` : ''} · ${String(s.fail)} fail, of ${String(s.total)}. Press a result to show only those cases.</span>
<button type="button" class="btn" id="clear" hidden>Show all</button><button type="button" class="btn main" id="fold" aria-pressed="false">Collapse all</button></div>
</section>
${diagrams ? `<section aria-labelledby="how"><h2 id="how">How it works</h2>${diagrams}</section>` : e.noDiagram ? `<section aria-labelledby="how"><h2 id="how">How it works</h2><p class="sub">No diagram: ${esc(e.noDiagram)}</p></section>` : ''}
${baselinesSection(e.baselines, o)}
<section aria-labelledby="cases" class="cases"><h2 id="cases">${grouped ? 'What the person does' : 'The cases'}</h2>
${cards}
</section>
${
  loose.length
    ? `<section aria-labelledby="code"><h2 id="code">The code behind it</h2><div class="code">${loose
        .map(
          (x) =>
            `<div class="panel"><h3>${esc(x.file)}</h3>${x.why ? `<p>${inline(x.why)}</p>` : ''}${codeBlock(x.snippet ?? '', langOf(x.file), firstLine(x.file), x.file ?? 'code')}</div>`,
        )
        .join('')}</div></section>`
    : ''
}
${
  others.length
    ? `<section aria-labelledby="others"><h2 id="others">Other screenshots</h2><p class="sub">In the evidence folder but named by no case: an earlier round's.</p><div class="shots others">${others
        .map(
          (f) =>
            `<figure><button type="button" class="zoom" data-src="${esc(o.shot(f))}" data-alt="${esc(f)}" aria-label="Zoom: ${esc(f)}"><img src="${esc(o.shot(f))}" alt="${esc(f)}" loading="lazy"></button><figcaption>${esc(f)}</figcaption></figure>`,
        )
        .join('')}</div></section>`
    : ''
}
${
  open.length
    ? `<section aria-labelledby="open"><h2 id="open">Review findings still open</h2><ul class="found panel">${open
        .map(
          (f) =>
            `<li>${inline(f.text)}${f.where ? ` <code>${esc(f.where)}</code>` : ''}${f.cases?.length ? ` (keeps ${f.cases.map((c) => `<a href="#case-${esc(c)}">${esc(c)}</a>`).join(', ')} from passing)` : ''}</li>`,
        )
        .join('')}</ul></section>`
    : ''
}
${found.length ? `<section aria-labelledby="found"><h2 id="found">What the run found</h2><ul class="found panel">${found.map((f) => `<li class="${/pre-existing|not caused/i.test(f) ? 'warn' : ''}">${inline(f)}</li>`).join('')}</ul></section>` : ''}
</main>`;
}

const MARK = '<!--report-->';
/** The evidence page: the template (public/evidence.html) with the report in place of its mark. */
export function reportPage(template: string, e: ReportRecord, o: ReportOptions): string {
  const i = template.indexOf(MARK);
  if (i < 0) throw new Error('the evidence page has no <!--report--> mark');
  const title = `<title>Evidence #${esc(String(e.number ?? ''))}${e.title ? ` ${esc(e.title)}` : ''}</title>`;
  return (template.slice(0, i) + renderReport(e, o) + template.slice(i + MARK.length)).replace(
    /<title>[^<]*<\/title>/,
    title,
  );
}

/** The page for a card with no evidence yet. */
export function noEvidencePage(template: string, board: boolean): string {
  return template.replace(
    MARK,
    `<header class="top"><div class="toprow"><p class="sub">${board ? '<a id="home" href="/">← Back to the board</a>' : 'Factory'} · Evidence</p><button type="button" class="btn ghost" id="theme">Dark</button></div><h1>Evidence</h1></header><main><p class="panel"><strong>No evidence yet.</strong> The Verifier writes this page when it checks the card.</p></main>`,
  );
}
