// Where a card's evidence goes (EVD-01): evidence.json rendered to one static page, and the publishers factory.json
// `evidence.publish` names. `board` (the default) keeps the page in the card's evidence folder, where the board serves
// it; `pr` puts a case table, with no images, in the PR's Evidence section. Pure: the verify and hand-off stages do the I/O.

export const PUBLISHERS = ['board', 'pr'] as const;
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

/** Embeds the record and its screenshots in the evidence page, so the file opens anywhere without the board. */
export function staticPage(template: string, record: unknown, shots: Record<string, string>): string {
  // `</` would end the script early: written as `<\/`, which JSON reads the same.
  const json = (v: unknown) =>
    JSON.stringify(v)
      .replace(/<\//g, '<\\/')
      .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
      .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029');
  const data = `<script>window.__EVIDENCE__ = ${json(record)}; window.__SHOTS__ = ${json(shots)};</script>`;
  const i = template.indexOf('<script>');
  if (i < 0) throw new Error('the evidence page has no script to feed');
  return (
    template
      .slice(0, i)
      // Fonts and the icon come from the board; offline the page falls back to system fonts.
      .replace(/<link[^>]+href="\/vendor\/fonts\.css"[^>]*>\s*/, '')
      .replace(/<link rel="icon"[^>]*>\s*/, '') +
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
): string {
  const parts = [verifierText.trim()];
  if (publishers.includes('pr') && e) parts.push(caseTable(e));
  if (publishers.includes('board'))
    parts.push(`Screenshots and every case's proof: the evidence page on the factory board (${boardLink}).`);
  return `## Evidence\n\n${parts.filter(Boolean).join('\n\n')}`;
}
