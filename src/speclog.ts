// A spec's history: the `## Review log` (one `### Round <n> · <date>` per review or fix round) and the `## Run result`.
// Reads them into JSON for the spec-log schema, and writes them back, so the factory and the validator agree on the shape.
import { validator, type Problem } from './format.js';

export interface Finding {
  line?: number;
  id: string;
  bucket: string;
  text: string;
  where?: string;
  verdict: string;
  /** The lens that raised it (#236), written after the verdict as ` · lens: <name>`. */
  lens?: string;
  /** What would settle a deferred finding: kept for its deferred-work item, not written in the Review log. */
  settle?: string;
}
export interface Round {
  line?: number;
  round: number;
  date: string;
  reviewers: 'solo' | string[];
  findings: Finding[];
  fixed: string;
}
export interface RunResult {
  line?: number;
  score: string;
  pr: string;
  evidence: string;
  fixRounds: number;
}
export interface SpecLog {
  reviewLog?: Round[];
  runResult?: RunResult;
}

// The `## <name>` section of a Markdown body: its lines, each with its line number in the file. Fenced code is skipped.
export function section(text: string, name: string, firstLine = 1): { line: number; text: string }[] | null {
  const lines = text.split(/\r?\n/);
  let fence = false;
  let start = -1;
  const out: { line: number; text: string }[] = [];
  for (let i = firstLine - 1; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (/^(```|~~~)/.test(l)) fence = !fence;
    if (!fence && /^## /.test(l)) {
      if (start >= 0) break;
      if (l.slice(3).trim() === name) start = i;
      continue;
    }
    if (start >= 0) out.push({ line: i + 1, text: l });
  }
  return start >= 0 ? out : null;
}

const ROUND = /^### Round (\d+) · (\S+)\s*$/;
const FINDING = /^- ([A-Z]\d+) \[([a-z-]+)\] (.+?)(?: \(([^\s()]+:\d+)\))? → ((?:(?!→).)+)$/;

export function readSpecLog(text: string, firstLine = 1): { log: SpecLog; problems: Problem[] } {
  const problems: Problem[] = [];
  const log: SpecLog = {};
  const bad = (line: number, rule: string, message: string) => problems.push({ line, rule: `format/${rule}`, message });

  const review = section(text, 'Review log', firstLine);
  if (review) {
    log.reviewLog = [];
    let r: Round | null = null;
    let inFindings = false;
    const seen = { reviewers: false, fixed: false };
    const close = () => {
      if (!r) return;
      if (!seen.reviewers) bad(r.line ?? 0, 'review-log', `round ${r.round} has no \`Reviewers:\` line`);
      if (!seen.fixed) bad(r.line ?? 0, 'review-log', `round ${r.round} has no \`Fixed:\` line`);
    };
    for (const { line, text: l } of review) {
      if (!l.trim()) continue;
      const head = ROUND.exec(l);
      if (head) {
        close();
        r = { line, round: Number(head[1]), date: head[2] ?? '', reviewers: [], findings: [], fixed: '' };
        seen.reviewers = seen.fixed = false;
        inFindings = false;
        log.reviewLog.push(r);
        continue;
      }
      if (!r) {
        bad(line, 'review-log', 'text before the first `### Round <n> · <YYYY-MM-DD>` heading');
        continue;
      }
      if (l.startsWith('Reviewers:')) {
        const v = l.slice(10).trim();
        r.reviewers = v === 'solo' ? 'solo' : v.split(',').map((x) => x.trim());
        seen.reviewers = true;
        inFindings = false;
      } else if (l.trim() === 'Findings:') inFindings = true;
      else if (l.startsWith('Fixed:')) {
        r.fixed = l.slice(6).trim();
        seen.fixed = true;
        inFindings = false;
      } else if (inFindings && l.trim() === '- none') continue;
      else if (inFindings && l.startsWith('- ')) {
        const f = FINDING.exec(l);
        if (!f) {
          bad(line, 'review-log', 'a finding is `- <id> [<bucket>] <finding> (<file>:<line>) → <verdict>`');
          continue;
        }
        const tagged = / · lens: (.+)$/.exec(f[5] ?? '');
        r.findings.push({
          line,
          id: f[1] ?? '',
          bucket: f[2] ?? '',
          text: f[3] ?? '',
          ...(f[4] ? { where: f[4] } : {}),
          verdict: tagged ? (f[5] ?? '').slice(0, tagged.index) : (f[5] ?? ''),
          ...(tagged?.[1] ? { lens: tagged[1].trim() } : {}),
        });
      } else
        bad(
          line,
          'review-log',
          `unexpected line in round ${r.round}: lines are Reviewers:, Findings:, findings, Fixed:`,
        );
    }
    close();
    log.reviewLog.forEach((x, i) => {
      if (x.round !== i + 1)
        bad(x.line ?? 0, 'review-log', `round ${x.round} should be round ${i + 1}: rounds count up from 1`);
    });
  }

  const run = section(text, 'Run result', firstLine);
  if (run) {
    const fields: Record<string, { line: number; value: string }> = {};
    let first = 0;
    for (const { line, text: l } of run) {
      if (!l.trim()) continue;
      first ||= line;
      const m = /^(Score|PR|Evidence|Fix rounds): (.+)$/.exec(l);
      if (m?.[1] && m[2]) fields[m[1]] = { line, value: m[2].trim() };
      else bad(line, 'run-result', 'lines are `Score:`, `PR:`, `Evidence:` and `Fix rounds:`');
    }
    const rounds = fields['Fix rounds']?.value;
    log.runResult = {
      line: first,
      score: fields.Score?.value ?? '',
      pr: fields.PR?.value ?? '',
      evidence: fields.Evidence?.value ?? '',
      fixRounds: rounds && /^\d+$/.test(rounds) ? Number(rounds) : -1,
    };
    for (const k of ['Score', 'PR', 'Evidence', 'Fix rounds'])
      if (!fields[k]) bad(first || (run[0]?.line ?? 0), 'run-result', `no \`${k}:\` line`);
  }
  if (problems.length) return { log, problems };
  return { log, problems: schemaLines(log) };
}

// The spec-log schema checks the values (buckets, verdicts, dates, the score); each error points at its round or line.
function schemaLines(log: SpecLog): Problem[] {
  const v = validator('spec-log');
  if (v(log)) return [];
  return (v.errors ?? [])
    .filter((e) => e.keyword !== 'oneOf')
    .map((e) => {
      // The nearest object on the path that has a line: a finding, a round, or the run result.
      const parts = e.instancePath.split('/').slice(1);
      let node: unknown = log;
      let line = 0;
      for (const p of parts) {
        node = (node as Record<string, unknown> | undefined)?.[p];
        const l = (node as { line?: number } | undefined)?.line;
        if (typeof l === 'number') line = l;
      }
      const field = parts.filter((p) => !/^\d+$/.test(p)).pop() ?? '';
      const p = e.params as Record<string, unknown>;
      const what =
        e.keyword === 'enum'
          ? `must be one of: ${(p.allowedValues as unknown[]).map(String).join(', ')}`
          : e.keyword === 'pattern'
            ? 'is not in the documented form'
            : (e.message ?? 'is invalid');
      return {
        line,
        rule: e.schemaPath.startsWith('#') ? `spec-log${e.schemaPath}` : e.schemaPath.replace('.schema.json', ''),
        message: `${field || 'value'} ${what}`,
      };
    });
}

// ---------- writing ----------
export function renderRound(r: Round): string {
  const findings = r.findings.length
    ? r.findings.map(
        (f) =>
          `- ${f.id} [${f.bucket}] ${f.text}${f.where ? ` (${f.where})` : ''} → ${f.verdict}${f.lens ? ` · lens: ${f.lens}` : ''}`,
      )
    : ['- none'];
  return [
    `### Round ${r.round} · ${r.date}`,
    `Reviewers: ${r.reviewers === 'solo' ? 'solo' : r.reviewers.join(', ')}`,
    'Findings:',
    ...findings,
    `Fixed: ${r.fixed}`,
  ].join('\n');
}

export function renderRunResult(r: RunResult): string {
  return [`Score: ${r.score}`, `PR: ${r.pr}`, `Evidence: ${r.evidence}`, `Fix rounds: ${r.fixRounds}`].join('\n');
}

// ---------- editing a spec's text ----------
// The lines of `## <name>`: [heading index, end index) in the file's lines, or null. Fenced code is skipped.
function bounds(lines: string[], name: string): [number, number] | null {
  let fence = false;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (/^(```|~~~)/.test(l)) fence = !fence;
    if (fence || !/^## /.test(l)) continue;
    if (start >= 0) return [start, i];
    if (l.slice(3).trim() === name) start = i;
  }
  return start >= 0 ? [start, lines.length] : null;
}

const trimEnd = (xs: string[]) => {
  while (xs.length && !xs[xs.length - 1]?.trim()) xs.pop();
  return xs;
};

// Replaces the body of `## <name>`, or adds the section: before `## <before>` if that exists, else at the end.
export function putSection(text: string, name: string, body: string, before?: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const block = [`## ${name}`, '', ...body.split('\n'), ''];
  const at = bounds(lines, name);
  if (at) lines.splice(at[0], at[1] - at[0], ...block);
  else {
    const next = before ? bounds(lines, before) : null;
    if (next) lines.splice(next[0], 0, ...block);
    else {
      trimEnd(lines);
      lines.push('', ...block);
    }
  }
  return trimEnd(lines).join('\n') + '\n';
}

// The body of `## <name>` as text, without its heading and surrounding blank lines.
export function sectionBody(text: string, name: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const at = bounds(lines, name);
  if (!at) return '';
  return trimEnd(lines.slice(at[0] + 1, at[1]))
    .join('\n')
    .replace(/^\n+/, '');
}

/** Adds a round to the Review log (numbered after the rounds already there), keeping the Run result last. */
export function appendRound(text: string, round: Omit<Round, 'round'>): { text: string; round: number } {
  const n = (readSpecLog(text).log.reviewLog?.length ?? 0) + 1;
  const old = sectionBody(text, 'Review log');
  const entry = renderRound({ ...round, round: n });
  return { text: putSection(text, 'Review log', old ? `${old}\n\n${entry}` : entry, 'Run result'), round: n };
}
