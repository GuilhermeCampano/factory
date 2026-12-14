// Where a card's evidence goes (EVD-01): evidence.json rendered to one static page, and the publishers factory.json
// `evidence.publish` names. `board` (the default) keeps the page in the card's evidence folder, where the board serves
// it; `pr` puts the score and the cases left for the owner, no per-case table, in the PR's Evidence section. Pure: the verify and hand-off stages do the I/O.
import { createRequire } from 'node:module';

/** highlight.js's browser build, which colours the evidence page's code: served at /vendor, inlined in a static copy. */
export const HIGHLIGHTER = createRequire(import.meta.url).resolve('@highlightjs/cdn-assets/highlight.min.js');
const HIGHLIGHTER_TAG = /<script src="\/vendor\/highlight\.min\.js"><\/script>/;

export const PUBLISHERS = ['board', 'pr', 'artifact', 's3'] as const;
export type Publisher = (typeof PUBLISHERS)[number];
export const publishersOf = (list: string[] | undefined): Publisher[] => {
  const known = (list ?? ['board']).filter((p): p is Publisher => (PUBLISHERS as readonly string[]).includes(p));
  return known.length ? [...new Set(known)] : ['board'];
};

interface Case {
  id?: string;
  kind?: string;
  text?: string;
  check?: string;
  result?: string;
  proof?: string;
  shots?: string[];
}
export interface Evidence {
  number: number;
  title?: string;
  pr?: number | null;
  score?: string;
  summary?: string;
  cases?: Case[];
  ran?: string[];
}

/** A table cell: one line, no pipes, at most `max` characters. */
const cell = (s: string | number | undefined, max = 160) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
/**
 * The PR's evidence summary: the score, which cases are for the owner, and nothing per case. The report (S3 or the
 * board) is the single place that shows each case with its proof, so the PR never repeats it.
 */
export function caseSummary(e: Evidence): string {
  const cases = e.cases ?? [];
  const manual = cases.filter((c) => c.result === 'manual').map((c) => cell(c.id, 12));
  const failed = cases.filter((c) => c.result === 'fail').map((c) => cell(c.id, 12));
  return [
    `**${e.score ?? 'No score'}**${cases.length ? '' : ' (no cases were recorded)'}`,
    manual.length ? `For you to check by hand (outside the score): ${manual.join(', ')}.` : '',
    failed.length ? `Failing: ${failed.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** A table is a per-case list: the Verifier's own summary may not carry one into the PR. */
const withoutTables = (text: string) =>
  text
    .split('\n')
    .filter((l) => !/^\s*\|.*\|\s*$/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/**
 * Embeds the record, its screenshots and the code highlighter (HIGHLIGHTER's text) in the evidence page, so the file
 * opens anywhere without the board. Without a highlighter the code shows uncoloured.
 */
export function staticPage(template: string, record: unknown, shots: Record<string, string>, highlighter = ''): string {
  // `</` would end the script early: written as `<\/`, which JSON reads the same.
  const json = (v: unknown) =>
    JSON.stringify(v)
      .replace(/<\//g, '<\\/')
      .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
      .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029');
  const data = `<script>window.__EVIDENCE__ = ${json(record)}; window.__SHOTS__ = ${json(shots)};</script>`;
  const i = template.indexOf('<script>');
  if (i < 0) throw new Error('the evidence page has no script to feed');
  // A function replacement, so `$` in the library is not read as a pattern; `</script` would end it early.
  const inline = highlighter ? `<script>${highlighter.replace(/<\/script/gi, '<\\/script')}</script>` : '';
  return (
    template
      .slice(0, i)
      // Fonts and the icon come from the board; offline the page falls back to system fonts.
      .replace(/<link[^>]+href="\/vendor\/fonts\.css"[^>]*>\s*/, '')
      .replace(/<link rel="icon"[^>]*>\s*/, '')
      .replace(HIGHLIGHTER_TAG, () => inline) +
    data +
    template.slice(i)
  );
}

/** The Evidence section of the PR body for the publishers in use. */
export function evidenceSection(
  e: Evidence | null,
  verifierText: string,
  publishers: Publisher[],
  boardLink: string,
  artifactPage?: string,
  reportUrl?: string,
): string {
  const parts = [withoutTables(verifierText)];
  if (publishers.includes('s3'))
    parts.push(
      reportUrl
        ? `${REPORT_LINE} ${reportUrl}`
        : 'The evidence report could not be uploaded (the factory log says why); the board still has it.',
    );
  if (publishers.includes('artifact'))
    parts.push(
      artifactPage
        ? `${ARTIFACT_LINE} ${artifactPage}`
        : 'The evidence page goes to the evidence artifact from the owner’s session ([ADR 0005](docs/decisions/0005-artifact-publishing.md)); its link lands here once it is published.',
    );
  if (publishers.includes('pr') && e) parts.push(caseSummary(e));
  if (publishers.includes('board'))
    parts.push(`Screenshots and every case's proof: the evidence page on the factory board (${boardLink}).`);
  return `## Evidence\n\n${parts.filter(Boolean).join('\n\n')}`;
}

// EVD-03: the `artifact` publisher (ADR 0005). Agents can't publish to a Claude artifact, so the factory gives the owner
// one command for their own Claude Code session, and the owner gives the page's link back.
export const ARTIFACT_LINE = '**Evidence page:**';
/** The prompt the owner runs in their own Claude Code, signed in with claude.ai, from the repo root. */
export function publishCommand(n: number, title: string, artifact: string, page: string): string {
  const what = `#${String(n)} ${title}`.replace(/["\\$`]/g, '');
  return `claude "Publish ${page} as the page for ${what} in the artifact ${artifact}, keeping its other pages, then print the page's link."`;
}
/** A page link the owner pastes: an https link on claude.ai, nothing else. */
export function artifactLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' && u.hostname === 'claude.ai' ? u.toString() : null;
  } catch {
    return null;
  }
}
/** Puts the page's link in a PR body's Evidence section, in place of the waiting line or an earlier link. */
export function withArtifactLink(body: string, link: string): string {
  const line = `${ARTIFACT_LINE} ${link}`;
  const lines = body.split('\n');
  const i = lines.findIndex(
    (l) => l.startsWith(ARTIFACT_LINE) || l.startsWith('The evidence page goes to the evidence artifact'),
  );
  if (i >= 0) {
    lines[i] = line;
    return lines.join('\n');
  }
  return /\n## Evidence\n/.test(body)
    ? body.replace(/\n## Evidence\n\n/, `\n## Evidence\n\n${line}\n\n`)
    : `${body.trimEnd()}\n\n## Evidence\n\n${line}\n`;
}

// ---------- the `s3` publisher (ADR 0007) ----------
// The factory uploads each verify run to `<prefix>/<card>/<run>/` (index.html, evidence.json, the screenshots), never
// changed afterwards, and rewrites `<prefix>/<card>/index.html` to point at the newest run. The bucket sits behind the
// project's own CDN and login; the factory only needs the AWS CLI and a profile that may write under the prefix.
export const REPORT_LINE = '**Evidence report:**';

/** factory.json `evidence.s3`. */
export interface S3Target {
  bucket: string;
  baseUrl: string;
  prefix?: string;
  profile?: string;
  region?: string;
}

/** A run's folder name, from the record's time: `20261212T123005Z`, sortable and safe in a URL. */
export function runId(at: unknown, now = new Date()): string {
  const d = typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? new Date(at) : now;
  return d
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:]/g, '');
}

/** The prefix with no slash at either end, `''` when there is none. */
const trimSlashes = (p = '') => p.replace(/^\/+|\/+$/g, '');
/** The key of a card's folder (`saolora/510/`) and of one run in it (`saolora/510/20261212T123005Z/`). */
export function s3Folders(t: Pick<S3Target, 'prefix'>, n: number, run: string): { card: string; run: string } {
  const prefix = trimSlashes(t.prefix);
  const card = `${prefix ? `${prefix}/` : ''}${String(n)}/`;
  return { card, run: `${card}${run}/` };
}

/** The public link to a key: the base URL with one slash, and each part of the key encoded. */
export function s3Url(t: Pick<S3Target, 'baseUrl'>, key: string): string {
  return `${t.baseUrl.replace(/\/+$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
/** A run's files never change once uploaded; the card's pointer always does. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';
export const NO_CACHE = 'no-cache';

export interface Upload {
  /** The file's name in the evidence folder (or the pointer's own temp file, for the last one). */
  file: string;
  key: string;
  contentType: string;
  cacheControl: string;
}

/**
 * What one run uploads, in order: the run's own files (only plain names of a known type, so nothing outside the
 * folder and no Playwright traces), then the card's pointer last, so it never points at a run not there yet.
 */
export function s3Uploads(t: S3Target, n: number, run: string, files: string[], pointer: string): Upload[] {
  const at = s3Folders(t, n, run);
  const type = (f: string) => TYPES[(f.split('.').pop() ?? '').toLowerCase()];
  const own = [...new Set(files)]
    .filter((f) => f === f.split(/[\\/]/).pop() && !f.startsWith('.') && type(f))
    .sort((a, b) => (a === 'index.html' ? 1 : b === 'index.html' ? -1 : a.localeCompare(b)))
    .map((f) => ({ file: f, key: `${at.run}${f}`, contentType: type(f) ?? '', cacheControl: IMMUTABLE }));
  return [
    ...own,
    { file: pointer, key: `${at.card}index.html`, contentType: TYPES.html ?? '', cacheControl: NO_CACHE },
  ];
}

/** The card's index.html: sends the reader on to the newest run, with a plain link for when it does not. */
export function pointerPage(n: number, run: string): string {
  const href = `./${encodeURIComponent(run)}/`;
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=${href}">
<title>Evidence for #${String(n)}</title>
<p>The newest evidence for #${String(n)} is <a href="${href}">run ${run}</a>.</p>
</html>
`;
}

/** The AWS CLI's arguments for one upload. */
export function awsArgs(t: S3Target, local: string, u: Upload): string[] {
  return [
    's3',
    'cp',
    local,
    `s3://${t.bucket}/${u.key}`,
    '--content-type',
    u.contentType,
    '--cache-control',
    u.cacheControl,
    '--only-show-errors',
    ...(t.profile ? ['--profile', t.profile] : []),
    ...(t.region ? ['--region', t.region] : []),
  ];
}

/**
 * Puts the report's link in a PR body's Evidence section: in place of an earlier link or the "could not be uploaded"
 * line, else first in the section, else in a new section at the end (`factory evidence publish` on older PRs).
 */
export function withReportLink(body: string, url: string): string {
  const line = `${REPORT_LINE} ${url}`;
  const lines = body.split('\n');
  const i = lines.findIndex(
    (l) => l.startsWith(REPORT_LINE) || l.startsWith('The evidence report could not be uploaded'),
  );
  if (i >= 0) {
    lines[i] = line;
    return lines.join('\n');
  }
  return /\n## Evidence\n/.test(`\n${body}`)
    ? `\n${body}`.replace(/\n## Evidence\n\n?/, `\n## Evidence\n\n${line}\n\n`).slice(1)
    : `${body.trimEnd()}\n\n## Evidence\n\n${line}\n`;
}
