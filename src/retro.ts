// What a retro reads (`factory retro <slug>`), and the action items every retro left (`factory actions`). The retro
// skill writes `docs/epics/<slug>/retro.md` from this digest: every number in it has a file behind it. Pure over the
// checkout it is given (no config, no GitHub), so the skill, CI and the tests share it.
import { scoreOf } from './evidence.js';
import fs from 'node:fs';
import path from 'node:path';
import { sectionsOf, tableOf } from './epicdoc.js';
import { readFrontmatter } from './format.js';
import { readSpecLog } from './speclog.js';

export interface StoryInputs {
  code: string;
  issue: number;
  title: string;
  spec: string | null;
  status: string;
  rounds: number;
  fixRounds: number;
  findings: Record<string, number>;
  evidence: { file: string; passed: number; failed: number; manual: number } | null;
  cost: number;
  minutes: number;
}
export interface RetroInputs {
  slug: string;
  epic: string;
  code: string;
  stories: StoryInputs[];
  deferred: { id: string; file: string; status: string; found: string; resolved: string }[];
  retro: string | null;
}

const body = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n?/, '');
const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The epic's stories table: code, issue number and title, in order (rows without an issue are left out). */
export function storyRows(epicText: string): { code: string; issue: number; title: string }[] {
  const t = tableOf(sectionsOf(body(epicText)).Stories ?? '');
  if (!t) return [];
  const col = (n: string) => t.head.findIndex((h) => h.toLowerCase() === n);
  const [c, i, ti] = ['code', 'issue', 'title'].map(col);
  const cell = (r: string[], k: number | undefined) => (k != null && k >= 0 ? (r[k] ?? '').trim() : '');
  return t.rows
    .map((r) => ({ code: cell(r, c), issue: Number(/#(\d+)/.exec(cell(r, i))?.[1] ?? 0), title: cell(r, ti) }))
    .filter((r) => r.issue > 0);
}

interface Saved {
  cards?: Record<string, { cost?: number; timeline?: { start: number; end: number }[] }>;
}

export function retroInputs(root: string, slug: string): RetroInputs | null {
  const epic = `docs/epics/${slug}.md`;
  const text = read(path.join(root, epic));
  if (!text) return null;
  const code = str(readFrontmatter(text).data?.code);
  const specs = fs.existsSync(path.join(root, 'docs/specs')) ? fs.readdirSync(path.join(root, 'docs/specs')) : [];
  let saved: Saved = {};
  try {
    saved = JSON.parse(read(path.join(root, '.factory/state.json')) || '{}') as Saved;
  } catch {
    saved = {};
  }
  const stories = storyRows(text).map((s): StoryInputs => {
    const file = specs.find((f) => f.startsWith(`issue-${String(s.issue)}-`) && f.endsWith('.md'));
    const spec = file ? `docs/specs/${file}` : null;
    const specText = spec ? read(path.join(root, spec)) : '';
    const { log } = readSpecLog(specText);
    const findings: Record<string, number> = {};
    for (const r of log.reviewLog ?? []) for (const f of r.findings) findings[f.bucket] = (findings[f.bucket] ?? 0) + 1;
    const evFile = `.factory/evidence/${String(s.issue)}/evidence.json`;
    let evidence: StoryInputs['evidence'] = null;
    try {
      const ev = JSON.parse(read(path.join(root, evFile)) || 'null') as { cases?: { result?: string }[] } | null;
      if (ev?.cases) {
        const sc = scoreOf(ev.cases);
        // Partial cases count with the failures here: their proof has a gap.
        evidence = { file: evFile, passed: sc.pass, failed: sc.fail + sc.partial, manual: sc.forYou };
      }
    } catch {
      evidence = null;
    }
    const card = saved.cards?.[String(s.issue)];
    const ms = (card?.timeline ?? []).reduce((t, x) => t + Math.max(0, x.end - x.start), 0);
    return {
      ...s,
      spec,
      status: str(readFrontmatter(specText).data?.status),
      rounds: log.reviewLog?.length ?? 0,
      fixRounds: log.runResult?.fixRounds ?? 0,
      findings,
      evidence,
      cost: card?.cost ?? 0,
      minutes: Math.round(ms / 60000),
    };
  });
  // The deferred-work items the epic's stories found or resolved.
  const mine = new Set(stories.map((s) => `#${String(s.issue)}`));
  const dir = path.join(root, 'docs/deferred');
  const deferred = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((f) => /^DW-\d+\.md$/.test(f))
    .map((f) => {
      const d = readFrontmatter(read(path.join(dir, f))).data ?? {};
      return {
        id: f.slice(0, -3),
        file: `docs/deferred/${f}`,
        status: str(d.status),
        found: str(d.found),
        resolved: str(d.resolved),
      };
    })
    .filter((d) => mine.has(d.found) || mine.has(d.resolved));
  const retro = `docs/epics/${slug}/retro.md`;
  return { slug, epic, code, stories, deferred, retro: fs.existsSync(path.join(root, retro)) ? retro : null };
}

/** The digest the retro skill starts from: its Sources and Numbers, each with the file it came from. */
export function renderInputs(x: RetroInputs): string {
  const sum = (f: (s: StoryInputs) => number) => x.stories.reduce((t, s) => t + f(s), 0);
  const buckets: Record<string, number> = {};
  for (const s of x.stories) for (const [k, v] of Object.entries(s.findings)) buckets[k] = (buckets[k] ?? 0) + v;
  const ev = x.stories.filter((s) => s.evidence);
  const lines = [
    `# Retro inputs: ${x.code || x.slug}`,
    '',
    '## Sources',
    `- Epic: ${x.epic}`,
    ...x.stories.map(
      (s) =>
        `- ${s.code} #${String(s.issue)} ${s.title}: ${s.spec ?? 'no spec found'}${s.evidence ? `, ${s.evidence.file}` : ', no evidence'}`,
    ),
    `- Deferred-work log: ${x.deferred.length ? x.deferred.map((d) => `${d.file} (${d.status})`).join(', ') : 'nothing found or resolved by these stories'}`,
    '',
    '## Numbers',
    `- ${String(x.stories.length)} stories; ${String(sum((s) => s.rounds))} review rounds and ${String(sum((s) => s.fixRounds))} fix rounds in all (spec review logs).`,
    `- Review findings: ${
      Object.entries(buckets)
        .map(([k, v]) => `${String(v)} ${k}`)
        .join(', ') || 'none logged'
    }.`,
    `- Cases: ${String(sum((s) => s.evidence?.passed ?? 0))} passed, ${String(sum((s) => s.evidence?.failed ?? 0))} failed, ${String(sum((s) => s.evidence?.manual ?? 0))} manual, across ${String(ev.length)} evidence files.`,
    `- $${sum((s) => s.cost).toFixed(2)} and ${String(sum((s) => s.minutes))} min of agent time (.factory/state.json).`,
    '',
    '## Per story',
    ...x.stories.map(
      (s) =>
        `- ${s.code} #${String(s.issue)}: status ${s.status || 'unknown'}, ${String(s.rounds)} review rounds, ${String(s.fixRounds)} fix rounds, findings ${JSON.stringify(s.findings)}, ${s.evidence ? `${String(s.evidence.passed)} passed / ${String(s.evidence.failed)} failed` : 'no evidence'}, $${s.cost.toFixed(2)}`,
    ),
  ];
  return lines.join('\n') + '\n';
}

export interface Action {
  retro: string;
  status: string;
  id: string;
  text: string;
  issue: number | null;
}
/** Every action item in every retro (`docs/epics/<slug>/retro.md`), with the issue it became once approved. */
export function actionsOf(root: string): Action[] {
  const dir = path.join(root, 'docs/epics');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'retro.md')))
    .flatMap((d) => {
      const file = `docs/epics/${d.name}/retro.md`;
      const text = read(path.join(root, file));
      const status = str(readFrontmatter(text).data?.status);
      const items = (sectionsOf(body(text))['Action items'] ?? '').split(/\n(?=- A\d+\b)/);
      return items
        .map((l) => l.trim())
        .filter((l) => /^- A\d+\b/.test(l))
        .map((l) => ({
          retro: file,
          status,
          id: /^- (A\d+)/.exec(l)?.[1] ?? '',
          text: l.replace(/^- A\d+\s*/, '').replace(/\s+/g, ' '),
          issue: Number(/#(\d+)\s*$/.exec(l)?.[1] ?? 0) || null,
        }));
    });
}

/** The CLI: `factory retro <slug> [--json]` and `factory actions [--json]`. */
export function retroCli(cmd: string, args: string[], root: string): { code: number; out: string[]; err: string[] } {
  const json = args.includes('--json');
  if (cmd === 'actions') {
    const a = actionsOf(root);
    if (json) return { code: 0, out: [JSON.stringify(a, null, 2)], err: [] };
    return {
      code: 0,
      out: a.length
        ? a.map((x) => `${x.retro} ${x.id}${x.issue ? ` #${String(x.issue)}` : ' (no issue yet)'}: ${x.text}`)
        : ['No retro has action items yet.'],
      err: [],
    };
  }
  const slug = args.find((x) => !x.startsWith('-'));
  if (!slug) return { code: 2, out: [], err: ['Usage: factory retro <epic slug> [--json]'] };
  const x = retroInputs(root, slug);
  if (!x) return { code: 2, out: [], err: [`No epic at docs/epics/${slug}.md`] };
  return { code: 0, out: [json ? JSON.stringify(x, null, 2) : renderInputs(x)], err: [] };
}
