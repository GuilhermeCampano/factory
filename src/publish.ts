// Where a card's evidence goes (EVD-01): evidence.json rendered to one static page, and the publishers factory.json
// `evidence.publish` names. `board` (the default) keeps the page in the card's evidence folder, where the board serves
// it; `pr` puts a case table, with no images, in the PR's Evidence section. Pure: the verify and hand-off stages do the I/O.
import { createRequire } from 'node:module';

/** highlight.js's browser build, which colours the evidence page's code: served at /vendor, inlined in a static copy. */
export const HIGHLIGHTER = createRequire(import.meta.url).resolve('@highlightjs/cdn-assets/highlight.min.js');
const HIGHLIGHTER_TAG = /<script src="\/vendor\/highlight\.min\.js"><\/script>/;

export const PUBLISHERS = ['board', 'pr', 'artifact'] as const;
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

const RESULT: Record<string, string> = { pass: '✅ pass', fail: '❌ fail', manual: '👀 for you' };
/** A table cell: one line, no pipes, at most `max` characters. */
const cell = (s: string | number | undefined, max = 160) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
/** The PR's case table: score, one row per case (no images: screenshots stay on the evidence page). */
export function caseTable(e: Evidence): string {
  const rows = (e.cases ?? []).map(
    (c) =>
      `| ${cell(c.id, 12)} | ${cell(c.kind, 8)} | ${cell(c.text)} | ${cell(c.check, 12)} | ${RESULT[c.result ?? ''] ?? cell(c.result)} | ${cell(c.proof)}${c.shots?.length ? ` (${String(c.shots.length)} screenshot${c.shots.length === 1 ? '' : 's'})` : ''} |`,
  );
  return [
    `**${e.score ?? 'No score'}**`,
    '',
    '| Case | Kind | What | Check | Result | Proof |',
    '| --- | --- | --- | --- | --- | --- |',
    ...(rows.length ? rows : ['| | | No cases were recorded. | | | |']),
  ].join('\n');
}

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
): string {
  const parts = [verifierText.trim()];
  if (publishers.includes('artifact'))
    parts.push(
      artifactPage
        ? `${ARTIFACT_LINE} ${artifactPage}`
        : 'The evidence page goes to the evidence artifact from the owner’s session ([ADR 0005](docs/decisions/0005-artifact-publishing.md)); its link lands here once it is published.',
    );
  if (publishers.includes('pr') && e) parts.push(caseTable(e));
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
