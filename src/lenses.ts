// The Reviewer's lenses (DLV-09): which reviewers run on a PR, as factory.json `review` turns them off or adds the
// repo's own, and the backstop that keeps a finding an earlier round settled from coming back.
// Pure: the review stage asks it, and the tests import it without a repo.
import type { Round } from './speclog.js';
import { matches } from './checks.js';

/** The lenses the review skill ships, by id: its file in `reviewers/`, and when it runs. */
export const LENSES = [
  { id: 'blind', name: 'blind', file: 'blind.md', when: 'always' },
  {
    id: 'edge-cases',
    name: 'edge cases',
    file: 'edge-cases.md',
    when: 'it ends with the deletion and claims checks',
  },
  { id: 'acceptance', name: 'acceptance', file: 'acceptance.md', when: 'always' },
  { id: 'structure', name: 'structure', file: 'structure.md', when: 'only on a diff over the solo threshold' },
] as const;
export type LensId = (typeof LENSES)[number]['id'];

/** The lens that checks a change against AWS guidance: shipped, but only run when the diff touches `awsGuidance.paths`. */
export const AWS_LENS = {
  name: 'aws guidance',
  file: 'aws-guidance.md',
  when: 'only because the diff touches factory.json awsGuidance.paths; it needs the aws-docs tools',
} as const;

/** factory.json `awsGuidance`: the repo's API, data and infrastructure paths. Empty or unset: the feature is off. */
export interface AwsGuidanceConfig {
  paths?: string[];
}
/** Whether AWS guidance applies to a change: some changed file matches one of the repo's paths. Off when no paths. */
export const awsGuidanceApplies = (aws: AwsGuidanceConfig | undefined, files: string[]) =>
  !!aws?.paths?.length && files.some((f) => aws.paths?.some((g) => matches(f, g)));

export interface ReviewConfig {
  /** Lenses to leave out, by id. */
  off?: string[];
  /**
   * The repo's own lenses: a name and a Markdown file in the repo. One reviewer follows all that apply, with
   * structure. With `paths`, a file counts only when the diff touches one of them (web standards on `apps/web/**`).
   */
  add?: { name: string; file: string; paths?: string[] }[];
}

/** Whether a repo lens runs on this diff: always without paths, else when a changed file matches one. */
const addedApplies = (a: { paths?: string[] }, files: string[] | undefined) =>
  !a.paths?.length || !files || files.some((f) => a.paths?.some((g) => matches(f, g)));
export interface LensFile {
  /** Under the skill's `reviewers/` for a shipped file; from the repo root for one of the repo's own. */
  file: string;
  repo: boolean;
  when: string;
}
/** One reviewer: its name and the files it follows. Only the standards lens follows more than one. */
export interface Lens {
  name: string;
  files: LensFile[];
}

/**
 * Whether the panel can leave out the edge-case lens: the Builder already ran it on this change before the PR (its round
 * in the spec's Review log says so), and the card's impact is known and not high.
 */
export const edgeCasesCovered = (impact: string | undefined, rounds: Round[]) =>
  (impact === 'low' || impact === 'medium') &&
  rounds.some(
    (r) => r.reviewers !== 'solo' && r.reviewers.some((n) => n === 'builder: edge cases' || n === 'builder: solo'),
  );

/**
 * The lenses for a diff. `files` are the changed files; without them every repo lens counts (the skill's own list).
 * The repo's own lenses and structure are one reviewer: they all ask whether the code is clean and in the right place,
 * and a reviewer for each read the same diff again to find little. `covered` leaves edge cases out (edgeCasesCovered).
 */
export function lensesFor(review: ReviewConfig | undefined, aws = false, files?: string[], covered = false): Lens[] {
  const off = new Set(review?.off ?? []);
  const shipped = LENSES.filter((l) => !off.has(l.id) && !(covered && l.id === 'edge-cases')).map((l) => ({
    id: l.id,
    lens: { name: l.name, files: [{ file: l.file, repo: false, when: l.when }] },
  }));
  const own: LensFile[] = (review?.add ?? [])
    .filter((a) => addedApplies(a, files))
    .map((a) => ({
      file: a.file,
      repo: true,
      when: `${a.name}, ${a.paths?.length ? `because the diff touches ${a.paths.join(', ')}` : 'always'}`,
    }));
  const structure = shipped.find((s) => s.id === 'structure')?.lens;
  const standards: Lens[] = own.length
    ? [{ name: structure ? 'standards and structure' : 'standards', files: [...own, ...(structure?.files ?? [])] }]
    : structure
      ? [structure]
      : [];
  return [
    ...shipped.filter((s) => s.id !== 'structure').map((s) => s.lens),
    ...standards,
    ...(aws ? [{ name: AWS_LENS.name, files: [{ file: AWS_LENS.file, repo: false, when: AWS_LENS.when }] }] : []),
  ];
}
/** The lens ids factory.json names that the skill doesn't have. */
export const unknownLenses = (review: ReviewConfig | undefined) =>
  (review?.off ?? []).filter((id) => !LENSES.some((l) => l.id === id) && !RETIRED.includes(id));

/** Lenses the skill no longer ships (#236): `verification-gap` became part of acceptance. Turning one off is a no-op. */
export const RETIRED = ['verification-gap'];

/** What the Reviewer is told about its lenses, when they differ from the skill's list; nothing when they don't. */
export function lensPrompt(review: ReviewConfig | undefined, aws = false, files?: string[], covered = false): string {
  const off = (review?.off ?? []).filter((id) => LENSES.some((l) => l.id === id));
  const skipped = covered && !off.includes('edge-cases');
  if (!off.length && !review?.add?.length && !aws && !skipped) return '';
  const name = (f: LensFile) =>
    `\`${f.repo ? f.file : `reviewers/${f.file}`}\`${f.repo ? ' (from the repo root)' : ''}, ${f.when}`;
  const list = lensesFor(review, aws, files, covered)
    .map((l) =>
      l.files.length === 1 && l.files[0]
        ? `- ${l.name}: ${name(l.files[0])}`
        : `- ${l.name}: one reviewer that follows all of these files\n${l.files.map((f) => `  - ${name(f)}`).join('\n')}`,
    )
    .join('\n');
  return `\n\nLenses for this PR, instead of the skill's list (one reviewer per lens):\n${list}${off.length ? `\nTurned off: ${off.join(', ')}.` : ''}${skipped ? '\nLeft out of the panel: edge cases, which the Builder ran before the PR. A solo review still takes that angle.' : ''}`;
}

/**
 * What the Planner is told when the repo turned AWS guidance on: the paths that count and the line to write in the spec.
 * Nothing when it is off.
 */
export function awsPlanPrompt(aws: AwsGuidanceConfig | undefined): string {
  if (!aws?.paths?.length) return '';
  return `\n\nAWS guidance is on for this repo (factory.json awsGuidance.paths): ${aws.paths.join(', ')}. If the card changes anything under those paths, follow the plan skill's "AWS guidance" part and record it in the spec; if it changes none, write \`- AWS guidance consulted: n/a\` under \`## Assumptions\`.`;
}

const norm = (s: string) => s.toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
/**
 * The earlier round that settled a finding: same place and same claim, marked fixed, rejected with a reason, or
 * logged as deferred work. A finding with no `where` is never matched: the text alone is too weak a key.
 */
export function settledIn(
  rounds: Round[],
  f: { text: string; where?: string },
): { round: number; verdict: string } | null {
  if (!f.where) return null;
  for (const r of rounds)
    for (const old of r.findings)
      if (old.where && norm(old.where) === norm(f.where) && norm(old.text) === norm(f.text) && old.verdict !== 'posted')
        return { round: r.round, verdict: old.verdict };
  return null;
}

const count = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;

/**
 * The review in one plain line for the owner's merge box, from the findings rather than the Reviewer's own summary
 * (which names lenses and line counts). `clean` is a review that left nothing to fix.
 */
export function plainReview(clean: boolean, reviewers: 'solo' | string[], findings: { bucket: string }[]): string {
  const n = (b: string) => findings.filter((f) => f.bucket === b).length;
  const who =
    reviewers === 'solo' || reviewers.length === 1
      ? 'One reviewer'
      : `${String(reviewers.length)} reviewers in parallel`;
  if (!clean) {
    const fix = n('blocker'),
      ask = n('question');
    return `${who} found ${[fix && count(fix, 'problem') + ' to fix', ask && count(ask, 'question') + ' for you'].filter(Boolean).join(' and ') || 'something to settle'}.`;
  }
  const extra = [
    n('nit') && `${count(n('nit'), 'small suggestion')} left on the PR`,
    n('deferred') && `${count(n('deferred'), 'item')} noted for later`,
    n('pre-existing') && `${count(n('pre-existing'), 'older problem')} noted, not from this change`,
  ].filter(Boolean);
  return `${who} found no blockers${extra.length ? `; ${extra.join(', ')}` : ''}.`;
}

/**
 * Each lens that ran and what it raised, for the board's Review step (ADR 0009): `solo` for a solo review. A finding
 * from a lens the list does not name (or with none) still counts, under its own name or `other`.
 */
export function lensCounts(
  reviewers: 'solo' | string[],
  findings: { bucket: string; lens?: string }[],
): { name: string; findings: number; blockers: number }[] {
  const out = (reviewers === 'solo' ? ['solo'] : reviewers).map((name) => ({ name, findings: 0, blockers: 0 }));
  for (const f of findings) {
    const name = reviewers === 'solo' ? 'solo' : f.lens?.trim() || 'other';
    let row = out.find((x) => x.name === name);
    if (!row) out.push((row = { name, findings: 0, blockers: 0 }));
    row.findings++;
    if (f.bucket === 'blocker') row.blockers++;
  }
  return out;
}

/**
 * The repo's standards for every lens (#236): its truth docs from factory.json `context` (archive left out) and the
 * files of the repo lenses that run. Reviewers otherwise see only the diff and their lens file, so a rule the repo
 * wrote down (an effect cleans up, a boto3 client sets retries) never reaches them. Nothing when there are none.
 */
export function standardsPrompt(truth: string[], lenses: Lens[]): string {
  const docs = [...new Set([...truth, ...lenses.flatMap((l) => l.files.filter((f) => f.repo).map((f) => f.file))])];
  if (!docs.length) return '';
  return `\n\nThe repo's standards, for every lens (pass this list to each reviewer): ${docs.map((d) => `\`${d}\``).join(', ')}. Read the parts that bear on the diff. A finding that breaks a written rule cites it (file and heading); one the docs settle otherwise is not a finding.`;
}
