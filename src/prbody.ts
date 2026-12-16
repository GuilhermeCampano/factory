// The PR description (the layout in docs/format/pr-body.md). The Builder supplies what only it knows (`prBody` in its
// answer); the factory computes the rest itself: the checks table from the commit's statuses, the QA score and the
// link to the report from the evidence record. A section appears only when it has something to say, so there is never
// an empty heading, and each thing is said once: the report is the one place for per-case proof.
// Pure: the build and hand-off stages and the loop do the I/O.
import { latestChecks } from './cifix.js';
import { resultOf, scoreLine, scoreOf } from './evidence.js';
import { isStatus } from './localci.js';
import type { GhCheck } from './snapshot.js';

/** What the Builder says about its change (`prBody` in its answer), every field but `does` optional. */
export interface PrBodyNotes {
  /** One plain sentence a person who has not seen the issue understands. */
  does: string;
  /** What matters: behaviour, contracts, data, files. One line each, with the file or area. */
  major?: string[];
  /** Renames, copy, tests, docs, small config. */
  minor?: string[];
  risk?: {
    /** What it touches: auth, data, API contract, UI, infra. */
    touches?: string[];
    /** Whether it can lock someone out or lose data, and why not. */
    harm?: string;
    rollout?: string;
    rollback?: string;
  };
  /** The verify commands and what they said, with counts. */
  verified?: { command: string; result: string }[];
  decision?: string;
  outOfScope?: string[];
  lookClosely?: { where: string; why: string }[];
  /** Before and after, as text (an example request and response, or a short description with the report's shots). */
  beforeAfter?: string;
  tryByHand?: string[];
  config?: string[];
  leftForLater?: string[];
  /** For a diff over about 400 lines: whether it was split into slices, and why not. */
  size?: string;
}

const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const lines = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const MAX_LOOK = 3;

/**
 * The Builder's `prBody` made safe to render: wrong-typed or empty fields are dropped, one line each, and what was
 * dropped comes back as problems (the stage records them). Null when there is no usable `does`: the old, shorter
 * body is written instead.
 */
export function cleanPrBody(raw: unknown): { notes: PrBodyNotes | null; problems: string[] } {
  const problems: string[] = [];
  const x = obj(raw);
  if (!x) return { notes: null, problems: raw === undefined ? [] : ['prBody is not an object'] };
  const does = text(x.does);
  if (!does) return { notes: null, problems: ['prBody has no `does` sentence'] };
  const list = (k: string) => {
    if (x[k] !== undefined && !Array.isArray(x[k])) problems.push(`prBody.${k} is not a list`);
    return lines(x[k]);
  };
  const one = (k: string) => {
    if (x[k] !== undefined && typeof x[k] !== 'string') problems.push(`prBody.${k} is not text`);
    return text(x[k]);
  };
  const notes: PrBodyNotes = { does };
  const set = <K extends keyof PrBodyNotes>(k: K, v: PrBodyNotes[K] | undefined | '') => {
    if (v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) notes[k] = v;
  };
  set('major', list('major'));
  set('minor', list('minor'));
  const r = obj(x.risk);
  if (x.risk !== undefined && !r) problems.push('prBody.risk is not an object');
  if (r) {
    const risk = {
      touches: lines(r.touches),
      harm: text(r.harm),
      rollout: text(r.rollout),
      rollback: text(r.rollback),
    };
    const kept: NonNullable<PrBodyNotes['risk']> = {};
    if (risk.touches.length) kept.touches = risk.touches;
    if (risk.harm) kept.harm = risk.harm;
    if (risk.rollout) kept.rollout = risk.rollout;
    if (risk.rollback) kept.rollback = risk.rollback;
    if (Object.keys(kept).length) notes.risk = kept;
  }
  const pairs = <A extends string, B extends string>(k: string, a: A, b: B) => {
    if (x[k] !== undefined && !Array.isArray(x[k])) problems.push(`prBody.${k} is not a list`);
    return (Array.isArray(x[k]) ? (x[k] as unknown[]) : []).flatMap((e) => {
      const o = obj(e);
      const p = { [a]: text(o?.[a]), [b]: text(o?.[b]) } as Record<A | B, string>;
      if (p[a] && p[b]) return [p];
      problems.push(`prBody.${k}: an entry needs \`${a}\` and \`${b}\``);
      return [];
    });
  };
  set('verified', pairs('verified', 'command', 'result'));
  set('decision', one('decision'));
  set('outOfScope', list('outOfScope'));
  const look = pairs('lookClosely', 'where', 'why');
  if (look.length > MAX_LOOK)
    problems.push(`prBody.lookClosely has ${String(look.length)} places: only ${String(MAX_LOOK)} are shown`);
  set('lookClosely', look.slice(0, MAX_LOOK));
  set('beforeAfter', one('beforeAfter'));
  set('tryByHand', list('tryByHand'));
  set('config', list('config'));
  set('leftForLater', list('leftForLater'));
  set('size', one('size'));
  return { notes, problems };
}

// ---------- the pieces the factory computes ----------

export interface CheckRow {
  name: string;
  result: 'pass' | 'fail' | 'pending' | 'skipped';
  url?: string;
}
const FAILED = ['failure', 'error', 'cancelled', 'timed_out', 'action_required', 'startup_failure'];
/** The newest run of each check as a row; with local CI on, only commit statuses (Actions marks a refused job skipped). */
export function checkRows(checks: GhCheck[], local: boolean): CheckRow[] {
  return latestChecks(local ? checks.filter(isStatus) : checks).map((k) => {
    const s = (k.conclusion || k.state || '').toLowerCase();
    const result = FAILED.includes(s)
      ? 'fail'
      : s === 'skipped'
        ? 'skipped'
        : s === 'success' || s === 'neutral'
          ? 'pass'
          : 'pending';
    return { name: k.name || k.context || 'check', result, url: k.detailsUrl || k.targetUrl || undefined };
  });
}

const cell = (s: string | number | undefined, max = 120) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const bullets = (items: string[]) => items.map((i) => `- ${i}`).join('\n');

/**
 * The Checks section: one row per check with its result and where it ran (CI, or local when Actions is down and
 * scripts/ci-local.sh posted the statuses), the commit they are for, and the repo's own verify commands. Empty when
 * there is nothing to show.
 */
export function checksSection(o: {
  rows: CheckRow[];
  sha?: string;
  local: boolean;
  verified?: { command: string; result: string }[];
  extra?: string;
}): string {
  const parts: string[] = [];
  if (o.rows.length) {
    const where = o.local ? 'local' : 'CI';
    const sha = o.sha ? ` (commit \`${o.sha.slice(0, 7)}\`)` : '';
    parts.push(
      `Required and other checks on the head${sha}:\n\n| Check | Result | Ran |\n| --- | --- | --- |\n${o.rows
        .map((r) => `| ${cell(r.name)} | ${r.result} | ${where} |`)
        .join('\n')}`,
    );
  }
  if (o.verified?.length)
    parts.push(
      `Verify commands:\n\n${bullets(o.verified.map((v) => `\`${cell(v.command, 80)}\`: ${cell(v.result)}`))}`,
    );
  if (o.extra) parts.push(o.extra);
  return parts.length ? `## Checks\n\n${parts.join('\n\n')}` : '';
}

export interface QaCase {
  id?: string;
  text?: string;
  result?: unknown;
  proof?: string;
  gap?: string;
  group?: string;
}
/**
 * The QA matrix: the headline counted from the cases, every case that is not a pass on its own row with the reason,
 * the passing ones as a count per group (one line each when there are 8 cases or fewer), and the report's link, the
 * one place for proof. Empty when there are no cases.
 */
export function qaSection(cases: QaCase[], reportLine: string): string {
  if (!cases.length) return '';
  const why = (c: QaCase) => cell(resultOf(c.result) === 'partial' ? c.gap || c.proof : c.proof, 90);
  const row = (c: QaCase) =>
    `| ${cell(c.id, 12)} | ${cell(c.text, 90)} | ${resultLabel(resultOf(c.result))} | ${why(c)} |`;
  const open = cases.filter((c) => resultOf(c.result) !== 'pass');
  const passing = cases.filter((c) => resultOf(c.result) === 'pass');
  const small = cases.length <= 8;
  const shown = small ? cases : open;
  const parts = [`**${scoreLine(scoreOf(cases))}**`];
  if (shown.length)
    parts.push(`| Case | Tested | Result | Why |\n| --- | --- | --- | --- |\n${shown.map(row).join('\n')}`);
  if (!small && passing.length) {
    const groups = new Map<string, number>();
    for (const c of passing) groups.set(text(c.group) || 'other', (groups.get(text(c.group) || 'other') ?? 0) + 1);
    parts.push(`Passing: ${[...groups].map(([g, n]) => `${g} (${String(n)})`).join(', ')}.`);
  }
  if (reportLine) parts.push(reportLine);
  return `## QA matrix\n\n${parts.join('\n\n')}`;
}
const resultLabel = (r: string) => (r === 'for-you' ? 'for you' : r);

/** The Repo rules section: only the rules the Builder spoke to; `n/a` ones share one line. Empty when none. */
export function touchedRules(rules: string[], said: { rule: string; how: string }[] = []): string {
  const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const kept: string[] = [];
  const na: string[] = [];
  for (const r of rules) {
    const how = said.find((x) => key(x.rule) === key(r))?.how.trim();
    if (!how) continue;
    if (/^n\/?a\b/i.test(how)) na.push(r.trim());
    else kept.push(`- **${r.trim()}** ${how}`);
  }
  if (na.length) kept.push(`- n/a: ${na.join('; ')}`);
  return kept.length ? `## Repo rules\n\n${kept.join('\n')}` : '';
}

export const FOOTER = '🤖 Generated with [Claude Code](https://claude.com/claude-code)';
/** The repo's own "Generated with Claude Code" line from an earlier body, else the standard one. */
export const footerOf = (body: string) => /^.*Generated with \[Claude Code\].*$/m.exec(body)?.[0].trim() ?? FOOTER;

/** The order sections appear in. */
export const SECTIONS = [
  'Changes',
  'Risk and rollout',
  'Checks',
  'QA matrix',
  'Look closely here',
  'Before and after',
  'Decision and trade-off',
  'Out of scope',
  'Try it by hand',
  'Config, data and migrations',
  'Left for later',
  'Size',
  'Repo rules',
] as const;

export interface BodyInput {
  issue: number;
  notes: PrBodyNotes;
  /** Cases from the evidence record, when verified. */
  cases?: QaCase[];
  /** The evidence report's link line, or the board/artifact line. */
  reportLine?: string;
  /** With changed screenshot baselines: `3 screens change: see Before / after in the evidence report.` */
  screens?: string;
  /** The review's open findings, used for "Look closely here" when the Builder named no places. */
  openFindings?: { text: string; where?: string }[];
  checks?: string;
  rules?: string;
  /** Lines changed (added + removed), for the size note. */
  lines?: number;
  footer?: string;
}

/** The whole PR body in the layout. Sections with nothing to say are not written. */
export function prBody(i: BodyInput): string {
  const n = i.notes;
  const cases = i.cases ?? [];
  const forYou = cases.filter((c) => resultOf(c.result) === 'for-you');
  const out: Record<string, string> = {};
  const changes = [
    n.major?.length ? `**Major**\n\n${bullets(n.major)}` : '',
    n.minor?.length ? `**Minor**\n\n${bullets(n.minor)}` : '',
  ].filter(Boolean);
  if (changes.length) out['Changes'] = changes.join('\n\n');
  const r = n.risk ?? {};
  const risk = [
    r.touches?.length ? `**Touches:** ${r.touches.join(', ')}.` : '',
    r.harm ? `**Lock-out or data loss:** ${r.harm}` : '',
    r.rollout ? `**Rollout:** ${r.rollout}` : '',
    r.rollback ? `**Roll back:** ${r.rollback}` : '',
    forYou.length ? `**Needs you:**\n\n${bullets(forYou.map((c) => `${cell(c.id, 12)}: ${cell(c.text, 120)}`))}` : '',
  ].filter(Boolean);
  if (risk.length) out['Risk and rollout'] = risk.join('\n\n');
  const byCi = cases.filter((c) => resultOf(c.result) === 'ci').map((c) => cell(c.id, 12));
  const ciLine = byCi.length ? `These QA cases rest on the checks above: ${byCi.join(', ')}.` : '';
  const checks = [i.checks?.replace(/^## Checks\n\n/, '') ?? '', ciLine].filter(Boolean).join('\n\n');
  if (checks) out['Checks'] = checks;
  const qa = qaSection(cases, i.reportLine ?? '');
  if (qa) out['QA matrix'] = qa.replace(/^## QA matrix\n\n/, '');
  const look = n.lookClosely?.length
    ? n.lookClosely.map((l) => ({ where: l.where, why: l.why }))
    : (i.openFindings ?? [])
        .filter((f) => text(f.where))
        .slice(0, MAX_LOOK)
        .map((f) => ({ where: text(f.where), why: text(f.text) }));
  if (look.length) out['Look closely here'] = bullets(look.map((l) => `\`${l.where}\`: ${l.why}`));
  const beforeAfter = [i.screens ?? '', n.beforeAfter ?? ''].filter(Boolean).join('\n\n');
  if (beforeAfter) out['Before and after'] = beforeAfter;
  if (n.decision) out['Decision and trade-off'] = n.decision;
  if (n.outOfScope?.length) out['Out of scope'] = bullets(n.outOfScope);
  if (n.tryByHand?.length && forYou.length)
    out['Try it by hand'] = n.tryByHand.map((s, k) => `${String(k + 1)}. ${s}`).join('\n');
  if (n.config?.length) out['Config, data and migrations'] = bullets(n.config);
  if (n.leftForLater?.length) out['Left for later'] = bullets(n.leftForLater);
  if ((i.lines ?? 0) > 400) out['Size'] = `${String(i.lines)} lines changed. ${n.size ?? ''}`.trim();
  const rules = i.rules?.replace(/^## Repo rules\n\n/, '');
  if (rules) out['Repo rules'] = rules;
  const head = `Closes #${String(i.issue)}\n\n**What this does.** ${n.does}`;
  const sections = SECTIONS.filter((s) => out[s]).map((s) => `## ${s}\n\n${out[s]}`);
  return `${[head, ...sections, i.footer ?? FOOTER].join('\n\n')}\n`;
}

/**
 * Puts a section in a body, in place of the one with that heading, else before the first later section of the layout,
 * else before the footer. An empty section removes it.
 */
export function putSection(body: string, heading: (typeof SECTIONS)[number], section: string): string {
  const own = new RegExp(`\\n*## ${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n[\\s\\S]*?(?=\\n## |\\n🤖 |$)`);
  const cleaned = section ? `\n\n${section.trim()}` : '';
  if (own.test(body)) return body.replace(own, cleaned);
  if (!section) return body;
  const later = SECTIONS.slice(SECTIONS.indexOf(heading) + 1)
    .map((s) => body.indexOf(`\n## ${s}\n`))
    .filter((k) => k >= 0);
  const foot = /\n+[^\n]*Generated with \[Claude Code\]/.exec(body)?.index;
  const at = later.length ? Math.min(...later) : (foot ?? body.length);
  return `${body.slice(0, at).trimEnd()}${cleaned}\n${body.slice(at).replace(/^\n+/, '\n')}`;
}
