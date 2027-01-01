// The pipeline: one function per stage (plan, build, review, verify, handoff), and drive(), which runs a card through them.
import { clearError, closeFeature, reportError } from './sync.js';
import fs from 'node:fs';
import path from 'node:path';
import { errText, type Answer, type Card, type Stage } from './types.js';
import { auto, broadcast, card, emit, live, save, state } from './state.js';
import { HERE, ROOT, cfg, reloadHandoff, sh } from './config.js';
import { addSubIssue, commentOnce, epics, gh, issues, repo } from './github.js';
import { evidenceDir, readEvidence } from './crew.js';
import {
  ARTIFACT_LINE,
  REPORT_LINE,
  evidenceSection,
  publishCommand,
  publishersOf,
  staticPage,
  type Evidence,
} from './publish.js';
import { publishRun, s3Target } from './s3publish.js';
import { baselineConfig, baselineShots, collectBaselines, screensLine } from './baselines.js';
import { runAgent } from './runner.js';
import { stop } from './stops.js';
import { move } from './transitions.js';
import {
  carryOver,
  evidenceRecord,
  faultsBlock,
  orphanShots,
  otherShots,
  weakProofAsk,
  type CaseIn,
} from './evidence.js';
import { checkText } from './format.js';
import { missingFromSpec, readItems } from './deferred.js';
import {
  closeRound,
  reviewLogOf,
  numbered,
  openRound,
  recordRunResult,
  recordStage,
  reviewersOf,
  specPath,
  toFix,
} from './history.js';

import { tick } from './loop.js';
import { contextBlock, defaultSources } from './context.js';
import { copyDesign, DESIGN_DIR, pullDesign } from './media.js';
import { codesFor } from './slices.js';
import { parseSpec } from './spec.js';
import { designBlock, designDefects, mockupFlag } from './designrefs.js';
import { backToPlanning, epicOf } from './design.js';
import { sliceCodes, splitQuestion } from './slicing.js';
import { decidable } from './policy.js';
import { record, type Who } from './activity.js';
import { applies, checksOf, describe, forChange } from './checks.js';
import { builderNote, gateItems, gateOf, notInGate, passLine, passedOn, verifierNote } from './gate.js';
import { gateLogFor, runGate } from './gaterun.js';
import { conflictItem, rulesOf, settledLine } from './conflicts.js';
import { holdLine, sharedWith } from './hold.js';
import { mergeBase } from './mergebase.js';
import { describeStack, isStack, startStack, type DevServer, type Running } from './devstack.js';
import { agentEnv } from './limits.js';
import { runWorkflow } from './workflows.js';
import { ciStart, describeResults, listensToReady, workflowsFor, type WorkflowResult } from './handoffs.js';
import { migrateSpec } from './migrate.js';
import { kindFromPath, productPaths, validateFiles } from './validate.js';
import { readFrontmatter } from './format.js';
import {
  MAX_RESPECS,
  changesCode,
  isTestFile,
  respecNote,
  rulesPrompt,
  rulesSection,
  sizeLimits,
  sizeProblem,
  sizePrompt,
  unaddressed,
  untestedAsk,
  untestedRows,
  withCloses,
  withRules,
  type RuleNote,
} from './buildgate.js';
import { checkRows, checksSection, cleanPrBody, footerOf, prBody, putSection, touchedRules } from './prbody.js';
import type { GhCheck } from './snapshot.js';
import {
  awsGuidanceApplies,
  awsPlanPrompt,
  edgeCasesCovered,
  lensPrompt,
  lensesFor,
  lensCounts,
  plainReview,
  settledIn,
  standardsPrompt,
} from './lenses.js';
import { laneNote, laneOf } from './lanes.js';
import {
  ACCEPT,
  choices,
  failing as failingOf,
  fixIssue,
  journeyPrompt,
  journeyQuestions,
  liveNote,
  unproved,
  type JourneyCase,
  type StoryProof,
} from './journey.js';
const plural = (n: number, one: string) => `${String(n)} ${one}${n === 1 ? '' : 's'}`;

// ---------- the pipeline ----------
export const ctx = (c: Card) =>
  `Repo ${cfg.repo}. Issue #${c.number}. Change \`${c.change}\`. Spec \`${specPath(c)}\`. Base branch ${cfg.base}.`;
export { specPath };
/** A story's size limits: its epic page's `sliceLines` and `maxTasks` (read in the card's worktree, else the main checkout) over factory.json's. */
export function limitsFor(c: Card) {
  const slug = epicOf(c.number)?.slug;
  const page = slug
    ? [c.worktree, ROOT].map((d) => path.join(d, 'docs/epics', `${slug}.md`)).find((f) => fs.existsSync(f))
    : undefined;
  return sizeLimits(cfg, page ? readFrontmatter(fs.readFileSync(page, 'utf8')).data : null);
}

export let gitChain: Promise<unknown> = Promise.resolve(); // worktree changes in the main checkout, one at a time
export function inMainCheckout<T>(fn: () => Promise<T>): Promise<T> {
  const next = gitChain.catch(() => {}).then(fn);
  gitChain = next;
  return next;
}
export function ensureWorktree(c: Card) {
  return inMainCheckout(async () => {
    if (fs.existsSync(c.worktree)) return;
    await sh('git', ['fetch', 'origin', cfg.base]);
    const exists = await sh('git', ['branch', '--list', c.branch]);
    await sh('git', [
      'worktree',
      'add',
      ...(exists ? [c.worktree, c.branch] : ['-b', c.branch, c.worktree, `origin/${cfg.base}`]),
    ]);
    for (const s of checksOf(cfg.setup)) if (!s.paths.length) await sh('sh', ['-c', s.run], c.worktree);
    await designFrames(c);
  });
}

/**
 * The rendered mockups and design boards the card's agents look at (ADR 0008): out of git, so the main checkout's
 * `.factory/design/` is copied in, brought down from the bucket first with `media.store: "s3"`. A failure is logged
 * and the card goes on: the design docs still carry the text to build from.
 */
async function designFrames(c: Card) {
  if (cfg.media?.store === 's3' && cfg.evidence?.s3) {
    const r = await pullDesign(cfg.evidence.s3, path.join(ROOT, DESIGN_DIR));
    if (!r.ok) emit(c.number, { kind: 'progress', text: `design frames not brought down from the bucket: ${r.why}` });
  }
  try {
    copyDesign(ROOT, c.worktree);
  } catch (e) {
    emit(c.number, { kind: 'progress', text: `design frames not copied into the worktree: ${errText(e)}` });
  }
}

/** A journey card's worktree: the base branch as it stands now, detached, fetched again before each run. */
export function ensureBaseWorktree(c: Card) {
  return inMainCheckout(async () => {
    await sh('git', ['fetch', 'origin', cfg.base]);
    if (fs.existsSync(c.worktree)) {
      await sh('git', ['checkout', '--detach', `origin/${cfg.base}`], c.worktree);
      return;
    }
    await sh('git', ['worktree', 'add', '--detach', c.worktree, `origin/${cfg.base}`]);
    for (const s of checksOf(cfg.setup)) if (!s.paths.length) await sh('sh', ['-c', s.run], c.worktree);
  });
}
const dropWorktree = (c: Card) =>
  inMainCheckout(() => sh('git', ['worktree', 'remove', '--force', c.worktree]).catch(() => ''));

/** The dev stack's environment: what agents get, without the tokens a dev server never needs. */
const stackEnv = () =>
  Object.fromEntries(
    Object.entries(agentEnv('verifier')).filter(([k]) => !/TOKEN|API_KEY/.test(k) && k !== 'FACTORY_AGENT'),
  );

/** The files the card's branch changes against the base branch. */
export async function changedFiles(c: Card): Promise<string[]> {
  const out = await sh('git', ['diff', '--name-only', `origin/${cfg.base}...HEAD`], c.worktree).catch(() => '');
  return out.split('\n').filter(Boolean);
}

/** The spec's unit and component QA rows that no test file the branch changes names (src/buildgate.ts). */
async function untestedFor(c: Card) {
  const file = path.join(c.worktree, specPath(c));
  if (!fs.existsSync(file)) return [];
  const files = await changedFiles(c);
  if (!changesCode(files)) return [];
  const tests = files
    .filter(isTestFile)
    .map((p) => path.join(c.worktree, p))
    .filter((f) => fs.existsSync(f))
    .map((f) => ({ path: f, text: fs.readFileSync(f, 'utf8') }));
  return untestedRows(parseSpec(fs.readFileSync(file, 'utf8')).qa, tests);
}
/**
 * The Builder is asked once, in its own session, for the QA tests it did not write, before review spends a round on
 * them. Rows still untested after that go on to review and are said in the activity. False when the session ended.
 */
async function qaTestsWritten(c: Card): Promise<boolean> {
  const missing = await untestedFor(c);
  if (!missing.length) return true;
  emit(c.number, { kind: 'progress', text: `asked the builder for ${plural(missing.length, 'missing QA test')}` });
  const again = await runAgent(c, 'builder', `${ctx(c)} PR #${String(c.pr ?? '')}. ${untestedAsk(missing)}`, {
    resume: c.sessions.builder,
  });
  if (!again) return false;
  if (again.pr) c.pr = again.pr;
  const still = await untestedFor(c);
  if (still.length)
    record(
      'builder',
      `Left ${plural(still.length, 'QA row')} without a named test: ${still.map((r) => r.id).join(', ')}.`,
      {
        card: c.number,
      },
    );
  return true;
}

/** The paths the spec's code map names: what the change will touch, before it is built. */
export function codeMapPaths(c: Card): string[] {
  const f = path.join(c.worktree, specPath(c));
  const map = fs.existsSync(f) ? (parseSpec(fs.readFileSync(f, 'utf8')).sections['Code map'] ?? '') : '';
  return [...map.matchAll(/`([^`\s]+)`/g)].map((m) => m[1] ?? '').filter(Boolean);
}

/** Scoped setup commands for these files that have not run in the worktree yet (an API install once the API changes). */
export async function scopedSetup(c: Card, files: string[], { all = false } = {}) {
  for (const s of checksOf(cfg.setup)) {
    if (!s.paths.length || (!all && !applies(s, files)) || (c.setupRan ?? []).includes(s.run)) continue;
    emit(c.number, {
      kind: 'progress',
      text: `setup for ${all ? 'the dev stack' : s.paths.join(', ')}: ${s.run}`,
    });
    await sh('sh', ['-c', s.run], c.worktree);
    c.setupRan = [...(c.setupRan ?? []), s.run];
    save();
  }
}

/**
 * Every setup command the dev stack needs, before it starts: all of them that have not run in the worktree yet, scoped
 * or not. The stack starts every service whatever the change touches, so a web-only story still runs the API, and
 * the API's install (scoped to its paths) must have run (Saolora: "Failed to spawn: uvicorn").
 */
async function stackSetup(c: Card) {
  await scopedSetup(c, [], { all: true });
}

/** The verify commands for an agent working on what the branch changes now: only those its paths call for. */
async function checksForChange(c: Card, { forVerifier = false } = {}): Promise<string> {
  const files = await changedFiles(c);
  await scopedSetup(c, files);
  if (!forVerifier) return `${forChange(checksOf(cfg.verify), files)}${builderNote(gateOf(cfg.gate))}`;
  // The Verifier runs only what Gate A did not already pass on this head, and is told so (ADR 0009).
  const head = await gateHead(c);
  const gate = gateOf(cfg.gate);
  const left = notInGate(checksOf(cfg.verify), gate, c.gate, head);
  return `${left.length ? forChange(left, files) : 'none left: Gate A ran them all'}${verifierNote(gate, c.gate, head)}`;
}

/**
 * The card's worktree fast-forwards to what was pushed to its branch (by the owner, from another checkout). Commits
 * only the worktree has stay; a branch that went its own way is left as it is and said on the card.
 */
export async function followBranch(c: Card): Promise<void> {
  try {
    await sh('git', ['fetch', 'origin', c.branch], c.worktree);
    await sh('git', ['merge', '--ff-only', `origin/${c.branch}`], c.worktree);
  } catch (e) {
    emit(c.number, { kind: 'progress', text: `the worktree could not follow origin/${c.branch}: ${errText(e)}` });
  }
}

// The owner's answer to a review, verify or stuck stop goes to the builder as a fix, with one more round allowed.
export function ownerFix(c: Card) {
  const a = c.answer ?? '';
  c.answer = null;
  c.reverifyFrom = undefined; // the owner's fix can touch anything: Verify runs in full
  c.fixRounds = Math.min(c.fixRounds, cfg.maxFixRounds - 1);
  // The round the owner answered (a reviewer's questions, a stuck fix) stays open; else the answer starts one.
  const open = c.openRound?.findings ?? [];
  if (!c.openRound) openRound(c, ['owner'], [{ id: 'O1', bucket: 'blocker', text: oneLine(a), verdict: '' }]);
  return fix(c, [...toFix(open), `The owner decided: ${a}`]);
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The head Gate A judges: HEAD, or the head the gate last ran on when every commit since only writes the factory's own
 * records (the spec's Review log, deferred items), which no check reads differently.
 */
async function gateHead(c: Card): Promise<string> {
  const head = (await sh('git', ['rev-parse', 'HEAD'], c.worktree).catch(() => '')).trim();
  const ran = c.gate?.sha;
  if (!ran || ran === head) return head;
  const since = await sh('git', ['diff', '--name-only', `${ran}..HEAD`], c.worktree).catch(() => null);
  if (since == null) return head;
  const own = (f: string) => f === specPath(c) || f.startsWith('docs/deferred/');
  return since.split('\n').filter(Boolean).every(own) ? ran : head;
}

const AHEAD: Stage[] = ['gate', 'review', 'verify', 'handoff', 'merge'];
/** The files each card already building or further on changes, or will: its diff and its spec's code map. */
async function inFlightFiles(c: Card) {
  const out: { number: number; files: string[] }[] = [];
  for (const k of Object.values(state.cards)) {
    if (k.number === c.number || k.closedAt || !(AHEAD.includes(k.stage) || (k.stage === 'build' && k.buildStarted)))
      continue;
    const files = fs.existsSync(k.worktree) ? [...(await changedFiles(k)), ...codeMapPaths(k)] : [];
    out.push({ number: k.number, files });
  }
  return out;
}
/**
 * Waits while a card in flight changes a file this card's code map names (ADR 0009), checking again every
 * FACTORY_HOLD_POLL_MS (30 s). False when the card was paused or stopped meanwhile: the stage ends without building.
 */
async function holdWhileShared(c: Card): Promise<boolean> {
  const mine = codeMapPaths(c);
  if (!mine.length) return true;
  const poll = Number(process.env.FACTORY_HOLD_POLL_MS) || 30_000;
  let said = '';
  for (;;) {
    const held = sharedWith(mine, await inFlightFiles(c), rulesOf(cfg.conflicts));
    if (!held.length) break;
    const line = holdLine(held);
    c.heldBy = held.map((h) => h.number);
    if (line !== said) {
      record('factory', line, { card: c.number });
      emit(c.number, { kind: 'progress', text: line });
      said = line;
    }
    save();
    broadcast({ type: 'board' });
    await new Promise((r) => setTimeout(r, poll));
    if (c.paused || c.waiting || c.stage !== 'build' || c.closedAt) return false;
  }
  if (c.heldBy?.length)
    record('factory', 'Nothing in flight shares its files any more: building it.', { card: c.number });
  c.heldBy = undefined;
  return true;
}

/** Where a Builder round goes next: Gate A when factory.json has `gate`, else straight to Review (as before ADR 0009). */
const afterBuild = (): Stage => (gateOf(cfg.gate) ? 'gate' : 'review');

export async function fix(c: Card, items: string[], { count = true } = {}): Promise<void> {
  if (count && c.fixRounds >= cfg.maxFixRounds)
    return stop(c, `stuck after ${c.fixRounds} fix rounds`, [
      {
        text: `Still failing:\n${items.join('\n')}\n\nReply with what the builder should do, or fix it on the branch yourself and reply "fixed".`,
        options: [],
      },
    ]);
  // A conflict the factory could not merge is not the code's fault, so it does not count (#234).
  if (count) c.fixRounds++;
  const checks = await checksForChange(c);
  const r = await runAgent(
    c,
    'builder',
    `${ctx(c)} PR #${c.pr}. Job: fix.\n\n${items.map((x) => `- ${x}`).join('\n')}\n\nVerify commands:\n${checks}${designFor(c, 'builder')}`,
    { resume: c.sessions.builder },
  );
  if (!r) return;
  if (r.status === 'fixed' || r.status === 'built') {
    await closeRound(c, r.summary, r.rejected);
    record('builder', `Fixed what was sent back (round ${String(c.fixRounds)}).`, { card: c.number });
    move(c, afterBuild());
  } else await stop(c, `fix ${r.status}`, r.questions || []);
}

/** What `factory validate` finds wrong with the card's spec, one `file:line: rule: message` per line; '' if it is right. */
export function specProblems(c: Card, own: Set<string> = new Set()): string {
  const f = path.join(c.worktree, specPath(c));
  if (!fs.existsSync(f)) return `${specPath(c)}: the spec is missing: write it and commit it`;
  const text = fs.readFileSync(f, 'utf8');
  const problems = checkText(text, { kind: 'spec' }).problems;
  // An open deferred item whose file the code map names must be listed: taken in, or left with a reason.
  const mapLine = text.split('\n').findIndex((l) => l.trim() === '## Code map') + 1 || 1;
  for (const i of missingFromSpec(
    text,
    readItems(c.worktree).filter((i) => !own.has(i.file)),
  ))
    problems.push({
      line: mapLine,
      rule: 'format/deferred-items',
      message: `${i.id} (${i.where}) is open and the code map names its file: list it under ## Deferred items, taken in or left with why`,
    });
  return problems.map((p) => `${specPath(c)}:${p.line}: ${p.rule}: ${p.message}`).join('\n');
}

/**
 * A spec from before v1 on a card that was in flight when the factory moved to v1 (a resumed card): carried up to
 * factory/spec@1 in its worktree and committed, so the hand-off's bookkeeping and the repo's `factory validate` read it.
 */
export async function carryOldSpec(c: Card): Promise<boolean> {
  const rel = specPath(c);
  const f = path.join(c.worktree, rel);
  if (!fs.existsSync(f)) return false;
  const text = fs.readFileSync(f, 'utf8');
  if (readFrontmatter(text).data) return false;
  const base = await sh('git', ['merge-base', `origin/${cfg.base}`, 'HEAD'], c.worktree).catch(() => '');
  const baseline = base.trim().slice(0, 7) || '0000000';
  const next = migrateSpec(text, {
    file: rel,
    baseline,
    status: 'verifying',
    today: new Date().toISOString().slice(0, 10),
  });
  if (next == null) return false;
  fs.writeFileSync(f, next);
  await sh('git', ['add', '--', rel], c.worktree);
  await sh(
    'git',
    ['commit', '--no-verify', '-q', '-m', 'docs(spec): carry the spec up to factory/spec@1', '--', rel],
    c.worktree,
  );
  emit(c.number, { kind: 'progress', text: `carried ${rel} up to factory/spec@1` });
  return true;
}

/**
 * What `factory validate` would find wrong on the branch before it is handed over: the spec, and every other factory
 * artifact the branch adds or changes (a deferred-work item, an epic). One `file:line: rule: message` per problem.
 * The repo's CI runs the same check, so a PR marked ready never fails it.
 */
export async function handoffProblems(c: Card): Promise<string[]> {
  const changed = await changedFiles(c);
  // Items the branch adds are this card's own review findings, logged after its plan: the spec need not list them.
  const spec = specProblems(c, new Set(changed));
  const product = productPaths(c.worktree);
  const others = changed.filter(
    (f) => f !== specPath(c) && kindFromPath(f, product) && fs.existsSync(path.join(c.worktree, f)),
  );
  const found = validateFiles(c.worktree, others).flatMap((r) =>
    r.problems.map((p) => `${r.file}:${p.line}: ${p.rule}: ${p.message}`),
  );
  return [...(spec ? spec.split('\n') : []), ...found];
}

// Rendered frames are not in git (ADR 0008), so the Planner is told where they are and names the ones a task needs.
const designLine =
  `Rendered mockups and design boards (images git does not hold) are in \`${DESIGN_DIR}/<epic slug>/\`: open the ones ` +
  'the epic, DESIGN or EXPERIENCE link for this story, and name each one a task builds from in the spec, by that path.';

/** The repo's truth sources, from `context` in factory.json or the product docs' defaults. */
function sources() {
  const product = { prd: cfg.prd, design: cfg.design, experience: cfg.experience, architecture: cfg.architecture };
  return (
    cfg.context ??
    defaultSources(Object.fromEntries(Object.entries(product).filter(([, v]) => v)) as Record<string, string>)
  );
}
/** The truth docs (not the archive) that exist in the card's worktree, for the reviewers (#236). */
const truthDocs = (c: Card) =>
  sources()
    .filter((s) => !s.archive && fs.existsSync(path.join(c.worktree, s.path)))
    .map((s) => s.path);

// The repo's truth for the Planner, from `context` in factory.json, as it stands in the card's worktree.
function sourcesFor(c: Card): string {
  const list = sources();
  const block = contextBlock(list, (p) => fs.existsSync(path.join(c.worktree, p)));
  const frames = fs.existsSync(path.join(c.worktree, DESIGN_DIR)) ? designLine : '';
  return [block, frames]
    .filter(Boolean)
    .map((b) => `\n\n${b}`)
    .join('');
}

/** The spec's Design references for the Builder or the Verifier, with where rendered frames live (#238). */
function designFor(c: Card, role: 'builder' | 'verifier'): string {
  const f = path.join(c.worktree, specPath(c));
  const section = fs.existsSync(f) ? parseSpec(fs.readFileSync(f, 'utf8')).sections['Design references'] : undefined;
  const block = designBlock(section, role);
  if (!block) return '';
  const frames = fs.existsSync(path.join(c.worktree, DESIGN_DIR))
    ? `\nA path under \`${DESIGN_DIR}/\` is a rendered frame (not in git); a \`#board-<name>\` is a section of the app's design-system page.`
    : '';
  return `${block}${frames}`;
}

// With the `artifact` publisher and no page yet: the command the owner runs to publish it (ADR 0005).
export function publishCommandFor(c: Card): string | null {
  const artifact = cfg.evidence?.artifact;
  if (!artifact || c.evidenceUrl || !publishersOf(cfg.evidence?.publish).includes('artifact')) return null;
  if (!fs.existsSync(path.join(evidenceDir(c.number), 'index.html'))) return null;
  const page = path.relative(ROOT, path.join(evidenceDir(c.number), 'index.html'));
  return publishCommand(c.number, c.title, artifact, page);
}
const publishLine = (c: Card) => {
  const cmd = publishCommandFor(c);
  return cmd
    ? `\n\nPublish the evidence page from your own Claude Code, in the repo, then paste its link on the card's Evidence tab:\n\n\`\`\`sh\n${cmd}\n\`\`\``
    : '';
};
// The evidence page as one file that opens without the board: the record and its screenshots inside it.
function writeStaticPage(c: Card, record: Record<string, unknown>, dir = evidenceDir(c.number)) {
  try {
    const type: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
    };
    const shots: Record<string, string> = {};
    const cases = (record.cases ?? []) as { shots?: string[] }[];
    const others = otherShots(fs.readdirSync(dir), cases);
    for (const f of [...cases.flatMap((k) => k.shots ?? []), ...others, ...baselineShots(record.baselines)]) {
      const t = type[(f.split('.').pop() ?? '').toLowerCase()];
      const file = path.join(dir, f);
      if (t && f === path.basename(f) && fs.existsSync(file))
        shots[f] = `data:${t};base64,${fs.readFileSync(file).toString('base64')}`;
    }
    const template = fs.readFileSync(path.join(HERE, 'public', 'evidence.html'), 'utf8');
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      staticPage(template, others.length ? { ...record, otherShots: others } : record, shots),
    );
  } catch (e) {
    emit(c.number, { kind: 'progress', text: `could not write the static evidence page: ${errText(e)}` });
  }
}
/**
 * The record with Before / after (factory.json `evidence.baselines`, src/baselines.ts): the baselines the branch
 * changes, read from git in the card's worktree and copied into its evidence folder. A git failure leaves the
 * section out and says so; it never holds the card.
 */
async function withBaselines(c: Card, record: Record<string, unknown>): Promise<Record<string, unknown>> {
  const conf = baselineConfig(cfg.evidence?.baselines);
  const rest = { ...record };
  delete rest.baselines;
  if (!conf) return rest;
  try {
    const b = await collectBaselines(c.worktree, `origin/${cfg.base}`, evidenceDir(c.number), conf);
    return b ? { ...rest, baselines: b } : rest;
  } catch (e) {
    emit(c.number, { kind: 'progress', text: `could not read the changed screenshot baselines: ${errText(e)}` });
    return rest;
  }
}
/**
 * After the hand-off workflows (a baseline refresh commits new images): Before / after read again from the new head,
 * and the record, the page and the upload written again when the pairs changed.
 */
async function refreshBaselines(c: Card) {
  if (!baselineConfig(cfg.evidence?.baselines)) return;
  const e = readEvidence(c.number);
  if (!e) return;
  const next = await withBaselines(c, e);
  if (JSON.stringify(next.baselines ?? null) === JSON.stringify(e.baselines ?? null)) return;
  fs.writeFileSync(path.join(evidenceDir(c.number), 'evidence.json'), JSON.stringify(next, null, 2));
  writeStaticPage(c, next);
  await publishReport(c, next);
}
// With the `s3` publisher: uploads this run's evidence and keeps the report's link for the PR. A failed upload clears
// an earlier run's link, so the PR never points at older evidence than the board shows; the card goes on either way.
async function publishReport(c: Card, proof: Record<string, unknown>) {
  if (!publishersOf(cfg.evidence?.publish).includes('s3')) return;
  const target = s3Target(cfg.evidence?.s3);
  const r =
    typeof target === 'string'
      ? ({ ok: false, why: target } as const)
      : await publishRun(target, c.number, evidenceDir(c.number), proof);
  if (r.ok) {
    c.evidenceReport = r.url;
    record('factory', `Uploaded the evidence report (${plural(r.files, 'file')}): ${r.url}`, { card: c.number });
  } else {
    delete c.evidenceReport;
    record('factory', `Could not upload the evidence report: ${r.why}`, { card: c.number, kind: 'error' });
    emit(c.number, { kind: 'progress', text: `could not upload the evidence report: ${r.why}` });
  }
  save();
}
// The Builder refused the spec: back to the Planner with why, or to the owner once it has happened MAX_RESPECS times.
async function sendBack(c: Card, why: string, findings: { text: string; where?: string }[] = []) {
  c.respecs = (c.respecs ?? 0) + 1;
  if (c.respecs > MAX_RESPECS)
    return stop(c, 'spec sent back again', [
      {
        text: `The Builder has sent this spec back ${String(MAX_RESPECS)} times. Last time:\n\n${respecNote(why, findings)}\n\nReply with what to build, or edit the spec and reply "build".`,
        options: [],
      },
    ]);
  c.respec = respecNote(why, findings);
  record('builder', `Sent the spec back to the Planner: ${why.split('\n')[0] ?? ''}`, { card: c.number });
  move(c, 'plan');
}
// The PR's `## Repo rules` section, from the Builder's answer; a rule it did not account for is flagged for review.
async function reportRules(c: Card, said: RuleNote[] = []) {
  const rules = cfg.persistentFacts ?? [];
  if (!rules.length || !c.pr) return;
  const missing = unaddressed(rules, said);
  if (missing.length)
    record('builder', `Did not say how the change follows ${plural(missing.length, 'repo rule')}.`, {
      card: c.number,
    });
  try {
    const pr = String(c.pr);
    const body = await gh('pr', 'view', pr, ...repo, '--json', 'body', '-q', '.body');
    await gh('pr', 'edit', pr, ...repo, '--body', withRules(body, rulesSection(rules, said)));
  } catch (e) {
    emit(c.number, { kind: 'progress', text: `could not add the repo rules to the PR: ${errText(e)}` });
  }
}
/** The hand-off comment's Before / after line, when the PR changes screenshot baselines. */
const screensAt = (c: Card) => {
  const line = screensLine(readEvidence(c.number)?.baselines);
  return line ? ` ${line}` : '';
};
/** What the PR description shows of the evidence report: its link, or where the proof is. */
function reportLine(c: Card): string {
  if (c.evidenceReport) return `${REPORT_LINE} ${c.evidenceReport}`;
  if (c.evidenceUrl) return `${ARTIFACT_LINE} ${c.evidenceUrl}`;
  return `Proof for every case: the evidence page on the factory board (\`/evidence?n=${String(c.number)}\`).`;
}
/**
 * Writes the PR description in the layout from the Builder's notes (`c.prBody`) and what the factory knows: the
 * evidence record, the rules, the hand-off runs. The Checks section is filled from the statuses by `refreshChecks`
 * once CI has run on the head.
 */
async function writePr(c: Card, o: { said?: RuleNote[]; ran?: WorkflowResult[] } = {}) {
  if (!c.pr || !c.prBody) return;
  try {
    const pr = String(c.pr);
    const current = await gh('pr', 'view', pr, ...repo, '--json', 'body', '-q', '.body');
    const e = readEvidence(c.number) as (Evidence & { openFindings?: { text: string; where?: string }[] }) | null;
    const said = o.said ?? c.ruleNotes;
    const ran = [laneNote(c.lane), o.ran?.length ? `### Hand-off workflows\n\n${describeResults(o.ran)}` : '']
      .filter(Boolean)
      .join('\n\n');
    const body = prBody({
      issue: c.number,
      notes: c.prBody,
      cases: e?.cases,
      reportLine: e ? reportLine(c) : '',
      screens: screensLine(e?.baselines),
      openFindings: e?.openFindings,
      checks: checksSection({ rows: [], local: !!cfg.localCi, verified: c.prBody.verified, extra: ran }),
      rules: touchedRules(cfg.persistentFacts ?? [], said),
      lines: c.diff ? c.diff.added + c.diff.removed : 0,
      footer: footerOf(current),
    });
    await gh('pr', 'edit', pr, ...repo, '--body', body);
    c.checksShown = undefined;
  } catch (err) {
    emit(c.number, { kind: 'progress', text: `could not write the PR description: ${errText(err)}` });
  }
}
/**
 * Fills the PR's Checks table from the head's statuses, once CI has finished on it and its results changed since the
 * table was last written.
 */
export async function refreshChecks(c: Card, pr: { head?: string; checks: GhCheck[] }) {
  if (!c.pr || !c.prBody || !pr.head || c.ci === 'pending') return;
  const rows = checkRows(pr.checks, !!cfg.localCi);
  if (!rows.length || rows.some((r) => r.result === 'pending')) return;
  const key = `${pr.head}:${rows.map((r) => `${r.name}=${r.result}`).join(',')}`;
  if (c.checksShown === key) return;
  try {
    const n = String(c.pr);
    const body = await gh('pr', 'view', n, ...repo, '--json', 'body', '-q', '.body');
    const ran = /\n### Hand-off workflows[\s\S]*?(?=\n## |\n🤖 |$)/.exec(body)?.[0] ?? '';
    const section = checksSection({
      rows,
      sha: pr.head,
      local: !!cfg.localCi,
      verified: c.prBody.verified,
      extra: [laneNote(c.lane), ran.trim()].filter(Boolean).join('\n\n'),
    });
    await gh('pr', 'edit', n, ...repo, '--body', putSection(body, 'Checks', section));
    c.checksShown = key;
  } catch (err) {
    emit(c.number, { kind: 'progress', text: `could not update the PR's checks: ${errText(err)}` });
  }
}
/**
 * The dev stack for a Verifier session. A stack in factory.json is the factory's to run: started on ports of its own,
 * ready before the Verifier starts, and stopped by the caller afterwards whatever happens. A plain command is still the
 * Verifier's to start. Null after a stop when the stack would not start.
 */
interface DevOptions {
  server?: DevServer;
  env?: Record<string, string>;
  /** A live run reports a stack that would not start instead of stopping the card (it is not in a stage). */
  report?: (why: string) => void;
  capUsd?: number;
}
async function devFor(
  c: Card,
  { server = cfg.devServer, env = stackEnv(), report }: DevOptions = {},
): Promise<{ stack: Running | null; dev: string } | null> {
  if (!isStack(server))
    return {
      stack: null,
      dev: `Dev server: ${typeof server === 'string' && server ? server : 'none'}`,
    };
  emit(c.number, { kind: 'progress', text: 'starting the dev stack' });
  try {
    await stackSetup(c);
    const stack = await startStack(server, c.worktree, env);
    return { stack, dev: describeStack(stack) };
  } catch (e) {
    record('factory', 'The dev stack did not start.', { card: c.number, kind: 'error' });
    if (report) {
      report(errText(e));
      return null;
    }
    c.stackFailed = true;
    await stop(c, 'dev stack did not start', [
      {
        text: `${errText(e)}\n\nFix the stack (factory.json \`devServer\`, or the code it runs) and reply "retry", or reply with what the Verifier should do instead.`,
        options: [],
      },
    ]);
    return null;
  }
}
/** The files in a card's evidence folder with their times, for the screenshots a run took. */
function shotFiles(n: number): { name: string; mtimeMs: number }[] {
  const dir = evidenceDir(n);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map((name) => ({ name, mtimeMs: fs.statSync(path.join(dir, name)).mtimeMs }));
}
/** A screenshot this run took that still belongs to no case, after the Verifier was asked once, fails the run. */
function withOrphansFailed(r: Answer, orphans: string[]): Answer {
  if (!orphans.length) return r;
  const line = `screenshot ${orphans.join(', ')} belongs to no case`;
  return { ...r, status: 'fail', items: [...(r.items ?? []), `plan: ${line}`], found: [...(r.found ?? []), line] };
}
/**
 * After a CI-only fix (#235): the last passing run's cases and the files changed since its head, so the Verifier runs
 * again only the cases those files can touch. Null for a full run: no earlier proof, or a fix that was not CI's alone.
 */
async function reverifyScope(c: Card): Promise<{ from: string; earlier: CaseIn[]; prompt: string } | null> {
  const from = c.reverifyFrom;
  const file = path.join(evidenceDir(c.number), 'evidence.json');
  if (!from || !fs.existsSync(file)) return null;
  const earlier = ((JSON.parse(fs.readFileSync(file, 'utf8')) as { cases?: CaseIn[] }).cases ?? []).filter(
    (k) => typeof k.id === 'string',
  );
  if (!earlier.length) return null;
  const files = (await sh('git', ['diff', '--name-only', `${from}..HEAD`], c.worktree).catch(() => ''))
    .split('\n')
    .filter(Boolean);
  const word = (v: unknown) => (typeof v === 'string' ? v : '');
  const line = (k: CaseIn) => `- ${word(k.id)} (${word(k.check)}): ${word(k.text)}`;
  const prompt = [
    `\n\nThis Verify follows a fix made only for CI. Every case below passed on ${from.slice(0, 7)}. Since then these files changed:`,
    files.length ? files.map((f) => `- ${f}`).join('\n') : '- none',
    'Run again only the cases those files can affect (a test file named in a case, the code it covers, a screen it shows), plus every H case, and answer with only those cases. Every other case carries over as proven on that commit; the factory keeps it.',
    `Cases of the last passing run:\n${earlier.map(line).join('\n')}`,
  ].join('\n\n');
  return { from, earlier, prompt };
}
/** A Verifier session with the dev stack up, asked once more if its answer has no cases. */
async function verifierRun(c: Card, prompt: string, o: DevOptions = {}): Promise<Answer | null | undefined> {
  const started = await devFor(c, o);
  if (!started) return undefined;
  const since = Date.now(); // a screenshot written from here on is this run's
  try {
    const r = await runAgent(c, 'verifier', `${prompt}\n\n${started.dev}${faultsBlock(cfg.evidence?.faults)}`, {
      capUsd: o.capUsd,
    });
    if (r && !r.cases?.length)
      return (
        (await runAgent(
          c,
          'verifier',
          'Your answer had no `cases`. Send the same answer again with every case you ran in `cases`, and what the run used in `ran`.',
          { resume: c.sessions.verifier, capUsd: o.capUsd },
        )) || r
      );
    // A passing case without the proof its check needs (a screenshot, the exchange on the wire) is weak: the
    // Verifier is asked once to add it, or fail the case.
    const orphans = () => (r ? orphanShots(shotFiles(c.number), since, (r.cases ?? []) as { shots?: unknown }[]) : []);
    const ask = r ? weakProofAsk(r.cases as Parameters<typeof weakProofAsk>[0], orphans()) : '';
    if (r && ask) {
      emit(c.number, { kind: 'progress', text: 'asked the verifier for the proof some cases lack' });
      const again = (await runAgent(c, 'verifier', ask, { resume: c.sessions.verifier, capUsd: o.capUsd })) || r;
      return withOrphansFailed(
        again,
        orphanShots(shotFiles(c.number), since, (again.cases ?? []) as { shots?: unknown }[]),
      );
    }
    return r;
  } finally {
    if (started.stack) {
      await started.stack.stop();
      emit(c.number, { kind: 'progress', text: 'stopped the dev stack' });
    }
  }
}
/** A story of a journey: its code, its spec and what its own verify run left unproved. */
function storyProof(n: number): StoryProof {
  const card = state.cards[n];
  const story = epics.flatMap((e) => e.stories).find((x) => x.number === n);
  const it = issues.find((i) => i.number === n);
  const proof = readEvidence(n) as { cases?: JourneyCase[] } | null;
  return {
    number: n,
    code: story?.code || it?.code || card?.code || '',
    title: story?.title || it?.title || card?.title || '',
    spec: card ? specPath(card) : 'none from this factory',
    unproved: unproved(proof?.cases ?? []),
  };
}
/** A journey's evidence record: no single spec, so it names the journey and its stories (docs/format/evidence.md). */
function journeyRecord(c: Card, r: Answer, live = false): Record<string, unknown> {
  const j = c.journey;
  const { spec, ...rest } = evidenceRecord(c, r, '');
  return {
    ...rest,
    kind: 'journey',
    ...(live ? { live: true } : {}),
    journey: j?.journey ?? '',
    stories: j?.stories ?? [],
    pr: null,
    round: Math.max((j?.runs ?? 1) - 1, 0),
    ...(spec ? { spec } : {}),
  };
}
/**
 * A live run (EVD-05): the feature's journey once against real providers, with factory.json `live`'s dev stack and its
 * cap on the session. Started only from the board by the owner (POST /api/live), never by Auto; the card stays in Done.
 */
export async function liveRun(c: Card): Promise<void> {
  const j = c.journey;
  const live = cfg.live;
  if (!j || !live || driving.has(c.number)) return;
  driving.add(c.number);
  const dir = path.join(evidenceDir(c.number), 'live');
  const spentBefore = c.cost;
  const end = async (status: string, summary: string, table = '') => {
    j.live = { at: new Date().toISOString(), status, cost: c.cost - spentBefore, summary };
    save();
    await commentOnce(
      c.number,
      `live:${j.live.at}`,
      `Factory · live run · ${status}\n\n${summary} The session cost $${j.live.cost.toFixed(2)} of its $${live.maxUsd.toFixed(2)} cap; the providers' own bills are on top.${table ? `\n\n${table}` : ''}`,
    );
  };
  try {
    j.liveFor = j.runs;
    save();
    await ensureBaseWorktree(c);
    const env = { ...stackEnv() };
    for (const k of live.env ?? []) if (process.env[k] !== undefined) env[k] = process.env[k] ?? '';
    let failed = '';
    const prompt = `${journeyPrompt({
      repo: cfg.repo,
      base: cfg.base,
      feature: { number: c.number, title: c.title, journey: j.journey, stories: j.stories },
      stories: j.stories.map(storyProof),
      checks: 'none: a live run proves the journey in the browser only',
      folder: dir,
      run: j.runs,
    })}\n\n${liveNote(live.maxUsd)}`;
    fs.mkdirSync(dir, { recursive: true });
    const r = await verifierRun(c, prompt, {
      server: live.devServer,
      env,
      capUsd: live.maxUsd,
      report: (why) => (failed = why),
    });
    if (failed) return await end('did not start', `The live stack did not start: ${failed.split('\n')[0] ?? ''}`);
    if (!r) return await end('stopped', 'The live run stopped before it answered, at its cap or on a pause.');
    const proof = journeyRecord(c, r, true);
    fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(proof, null, 2));
    writeStaticPage(c, proof, dir);
    record('verifier', `Ran the journey live: ${String(proof.score)}.`, { card: c.number });
    await end(r.status === 'pass' ? 'passed' : 'failed', r.summary, r.evidence || '');
  } catch (e) {
    c.error = errText(e).slice(0, 2000);
    save();
  } finally {
    driving.delete(c.number);
    await dropWorktree(c);
    broadcast({ type: 'board' });
  }
}
/** The owner's choice for each failing case: fix cards opened (once each, saved as they are made) or accepted. */
async function settleJourney(c: Card, pick: number[]) {
  const j = c.journey;
  if (!j?.failing) return;
  const fixes = (j.fixes ??= {});
  const accepted: string[] = [];
  const madeCodes: string[] = [];
  for (const [k, x] of j.failing.entries()) {
    if (pick[k] === ACCEPT) {
      accepted.push(x.id);
      continue;
    }
    if (fixes[x.id]) continue;
    const { title, body } = fixIssue({ number: c.number, title: c.title }, x, j.runs);
    // A fix card belongs to the feature's epic: its next story code, and a sub-issue of it.
    const epic = epics.find((e) => e.stories.some((s) => j.stories.includes(s.number)));
    const taken = [...issues.map((i) => i.code), ...epics.flatMap((e) => e.stories.map((s) => s.code)), ...madeCodes];
    const [code = ''] = sliceCodes(epic?.stories.find((s) => s.code)?.code ?? '', taken, 1);
    if (code) madeCodes.push(code);
    const url = await gh(
      'issue',
      'create',
      ...repo,
      '--title',
      code ? `${code}: ${title}` : title,
      '--body',
      body,
      '--label',
      'type:bug',
      ...(cfg.inboxLabel ? ['--label', cfg.inboxLabel] : []),
    );
    const n = Number(/(\d+)\s*$/.exec(url.trim())?.[1]);
    if (!n) throw new Error(`gh issue create gave no issue number: ${url}`);
    fixes[x.id] = n;
    save();
    if (epic) await addSubIssue(epic.number, n).catch(() => {});
  }
  j.accepted = [...new Set([...(j.accepted ?? []), ...accepted])];
  const made = j.failing.filter((x) => fixes[x.id] && !accepted.includes(x.id));
  const lines = [
    ...made.map((x) => `- ${x.id}: fix card #${String(fixes[x.id])}`),
    ...accepted.map((id) => `- ${id}: accepted as it is`),
  ];
  await commentOnce(
    c.number,
    `journey-settled:${String(j.runs)}`,
    `Factory · journey settled · run ${String(j.runs)}\n\n${lines.join('\n')}${made.length ? '\n\nThe journey runs again once every fix card is merged.' : ''}`,
  );
  record('you', `Settled the journey: ${plural(made.length, 'fix card')}, ${String(accepted.length)} accepted.`, {
    card: c.number,
    kind: 'decision',
  });
  j.failing = undefined;
  move(c, 'done');
  c.doneAt = Date.now();
  await dropWorktree(c);
  // With fix cards open the feature stays open: the journey runs again once they merge.
  if (!made.length) await closeFeature(c);
}
export const STAGES: Partial<Record<Stage, (c: Card) => Promise<void>>> = {
  async plan(c) {
    await ensureWorktree(c);
    // The Builder sent the spec back (too big, or wrong): the Planner fixes it in its own session.
    const prompt = c.respec
      ? `${ctx(c)} Job: respec. The Builder sent the spec back without building it:\n\n${c.respec}`
      : c.answer
        ? `${ctx(c)} Job: replan. The owner answered:\n\n${c.answer}`
        : `${ctx(c)} Job: plan. High-impact areas: ${cfg.highImpact}.${sourcesFor(c)}${awsPlanPrompt(cfg.awsGuidance)}${sizePrompt(limitsFor(c))}`;
    let r = await runAgent(c, 'planner', prompt, {
      resume: c.answer || c.respec ? c.sessions.planner : undefined,
    });
    c.answer = null;
    if (r) c.respec = undefined;
    if (!r) return;
    // Stop policy: a low-impact plan whose only open points are ambiguities goes on with the recommended answers (the
    // spec already assumes them), posted as decisions taken. A contradiction, risk, scope or design question stops.
    const taken = r.status === 'questions' ? decidable(r.impact, r.questions ?? []) : null;
    if (taken) {
      await commentOnce(
        c.number,
        `decisions:${String(c.timeline.length)}`,
        `Factory · decisions taken\n\nLow impact, and only ambiguities were open, so the Planner's recommended answers stand. They are under the spec's Assumptions; to change one, pause the card on the board and edit the spec on its branch.\n\n${taken.join('\n')}`,
      );
      record('planner', `Took ${plural(taken.length, 'recommended answer')} on a low-impact plan.`, {
        card: c.number,
        kind: 'decision',
      });
      r = { ...r, status: 'ready' };
    }
    // No invalid spec reaches Build: the Planner gets one go at fixing what `factory validate` finds.
    const invalid = specProblems(c);
    if (r.status === 'ready' && invalid) {
      r = await runAgent(
        c,
        'planner',
        `Your spec \`${specPath(c)}\` fails \`factory validate\` (the format is factory/spec@1):\n\n${invalid}\n\nFix those lines, commit the spec, and answer again.`,
        { resume: c.sessions.planner },
      );
      if (!r) return;
      const still = r.status === 'ready' ? specProblems(c) : '';
      if (still)
        return stop(c, 'spec invalid', [
          {
            text: `The Planner's spec still fails validation after one fix:\n\n${still}\n\nReply with what the Planner should change, or fix the spec on the branch yourself and reply "fixed".`,
            options: [],
          },
        ]);
    }
    c.impact = r.impact;
    c.summary = r.summary;
    // A story too big for one pull request: the owner approves the slices, and each becomes an issue of its own.
    if (r.status === 'split' && (r.slices?.length ?? 0) >= 2) {
      c.slices = r.slices;
      c.sliceCodes = codesFor(c);
      return stop(
        c,
        'approve the split',
        [
          {
            text: splitQuestion(r.summary, c.slices ?? [], c.sliceCodes),
            options: ['split it into these issues', 'plan it as one story'],
            recommended: 0,
          },
        ],
        'split',
      );
    }
    // A missing UX or architecture decision goes back to the epic's planning, not to this card's stop.
    if (r.status === 'questions' && (await backToPlanning(c, r.questions || []))) return;
    if (r.status !== 'ready') return stop(c, r.status === 'blocked' ? 'blocked' : 'plan questions', r.questions || []);
    if (r.impact === 'high' && !c.approved) {
      return stop(
        c,
        'approve the plan',
        [
          {
            text: `${r.summary}\n\nHigh impact: ${r.impactReason || ''}`,
            options: ['approve', 'replan with my notes'],
            recommended: 0,
          },
        ],
        'approve',
      );
    }
    // Said here, not on the stage change: an approval moves the card itself, and may land before this step returns.
    record('planner', `Wrote the spec${c.impact ? `, ${c.impact} impact` : ''}.`, { card: c.number });
    const planned = path.join(c.worktree, specPath(c));
    if (fs.existsSync(planned)) {
      const spec = parseSpec(fs.readFileSync(planned, 'utf8'));
      const flag = mockupFlag(spec.qa, spec.sections['Design references']);
      if (flag) record('factory', flag, { card: c.number, kind: 'decision' });
    }
    move(c, 'build');
  },
  async build(c) {
    // A spec too big to build whole goes back for slicing before any session starts (src/buildgate.ts).
    if (!c.answer && !c.rebuild) {
      const file = path.join(c.worktree, specPath(c));
      const tasks = fs.existsSync(file) ? parseSpec(fs.readFileSync(file, 'utf8')).tasks.length : 0;
      const tooBig = sizeProblem(tasks, limitsFor(c));
      if (tooBig) return sendBack(c, tooBig);
    }
    // A card sharing files with one already building waits for it to merge (factory.json `holdSharedFiles`).
    if (!c.answer && !c.rebuild && !c.buildStarted && cfg.holdSharedFiles && !(await holdWhileShared(c))) return;
    c.buildStarted = true;
    // Scoped setup the plan calls for (the code map names the paths), before the Builder needs it.
    await scopedSetup(c, codeMapPaths(c));
    const verify = `${describe(checksOf(cfg.verify))}${builderNote(gateOf(cfg.gate))}${rulesPrompt(cfg.persistentFacts ?? [])}${sizePrompt(limitsFor(c))}`;
    const r = c.answer
      ? await runAgent(c, 'builder', `${ctx(c)} Job: answer. The owner answered:\n\n${c.answer}`, {
          resume: c.sessions.builder,
        })
      : c.rebuild
        ? await runAgent(
            c,
            'builder',
            `${ctx(c)} Job: rebuild. The plan changed after you built: PR #${String(c.pr ?? '')} follows the old spec.\n\nVerify commands:\n${verify}${designFor(c, 'builder')}`,
          )
        : await runAgent(
            c,
            'builder',
            `${ctx(c)} Job: build.\n\nVerify commands:\n${verify}${designFor(c, 'builder')}`,
          );
    c.answer = null;
    if (!r) return;
    c.rebuild = false;
    if (r.pr) c.pr = r.pr;
    // The spec is wrong or too big: the Planner's to fix, never patched around.
    if (r.status === 'respec') return sendBack(c, r.summary, r.findings);
    if (r.status !== 'built' && r.status !== 'fixed') return stop(c, `build ${r.status}`, r.questions || []);
    // The Builder's own review before the PR: what it patched, deferred or posted, as a round in the spec's Review log.
    // One that found nothing is a round too (once): it tells the Reviewer the edge cases were traced (src/lenses.ts).
    const ownReview = (rs: 'solo' | string[]) => rs !== 'solo' && rs.some((n) => n.startsWith('builder: '));
    const firstOwn = ownReview(reviewersOf(r)) && !reviewLogOf(c).some((x) => ownReview(x.reviewers));
    if (r.findings?.length || firstOwn) {
      openRound(c, reviewersOf(r), numbered(r.findings ?? []));
      await closeRound(
        c,
        r.findings?.length ? 'the Builder patched its own findings before opening the PR' : 'nothing',
      );
    }
    if (!(await qaTestsWritten(c))) return;
    // A Builder that sent `prBody` gets the whole description in the layout (docs/format/pr-body.md) now, and the
    // factory fills the rest at hand-off; an older answer keeps the Builder's own body and the Repo rules section.
    const notes = cleanPrBody(r.prBody);
    for (const p of notes.problems) record('builder', `The PR notes: ${p}.`, { card: c.number });
    if (notes.notes) {
      c.prBody = notes.notes;
      if (r.rules) c.ruleNotes = r.rules;
      await writePr(c);
    } else if (!c.prBody) await reportRules(c, r.rules);
    move(c, afterBuild());
  },
  // Gate A (ADR 0009): the deterministic checks, run by the factory with no agent. A pass is one line; a failure sends
  // the Builder only the failing lines, and the whole log stays in a file.
  async gate(c) {
    const gate = gateOf(cfg.gate);
    // "rerun": only the checks that failed run again on the same head, no Builder (a flake, a service that was down).
    let only: string[] | undefined;
    if (c.answer) {
      // The owner answered a gate stop: "fixed" or "retry" runs the gate again on the branch as it is now; "rerun" runs
      // only the failed checks again; other words go to the Builder as a fix, with one more gate round after it.
      const a = c.answer;
      await followBranch(c);
      // After a machine stop (a full disk) the Builder never had its rounds, so it keeps them; after a code stop, one more.
      const machine = (c.gate?.checks ?? []).some((k) => k.result === 'fail' && k.machine);
      if (!machine) c.gateRounds = gate?.maxRounds ?? 0;
      if (/^\s*rerun\b/i.test(a)) only = (c.gate?.checks ?? []).filter((k) => k.result === 'fail').map((k) => k.run);
      else if (!/^\s*(fixed|retry)\b/i.test(a)) return ownerFix(c);
      c.answer = null;
    }
    // The gate was taken out of factory.json while the card waited: on to Review, as without one.
    if (!gate) return move(c, 'review');
    const head = await gateHead(c);
    // A head that already passed never runs again (a restart, a review fix that changed nothing).
    if (passedOn(c.gate, head)) {
      c.gateRounds = 0;
      return move(c, 'review');
    }
    // Step a: the base moved on? Merge it in first, so the checks judge what will be merged. Conflicts a
    // `conflicts` rule settles are settled by it; any other conflict is the Builder's (a gate round).
    if (gate.mergeBase) {
      const m = await mergeBase(c);
      if (m.ok && m.settled.length)
        record('factory', `Gate A: ${settledLine(cfg.base, m.settled)}`, { card: c.number });
      else if (m.ok && m.merged) emit(c.number, { kind: 'progress', text: `Gate A: merged ${cfg.base} in` });
      if (!m.ok && m.left.length) {
        c.gateRounds = (c.gateRounds ?? 0) + 1;
        record(
          'factory',
          `Gate A: ${cfg.base} conflicts with the branch in ${plural(m.left.length, 'file')} no rule settles.`,
          {
            card: c.number,
            kind: 'error',
          },
        );
        if (c.gateRounds > gate.maxRounds)
          return stop(c, `Gate A failed ${plural(c.gateRounds, 'time')} in a row`, [
            {
              text: `${conflictItem(cfg.base, m.left)}\n\nReply "fixed" once you resolved it on the branch.`,
              options: [],
            },
          ]);
        return fix(c, [conflictItem(cfg.base, m.left)], { count: false });
      }
      if (!m.ok)
        emit(c.number, { kind: 'progress', text: `Gate A could not merge ${cfg.base}: ${m.why ?? 'unknown'}` });
    }
    const files = await changedFiles(c);
    await scopedSetup(c, files);
    const run = await runGate(c, gate, files, only);
    if (run.state === 'pass') {
      c.gateRounds = 0;
      record('factory', passLine(run), { card: c.number });
      return move(c, 'review');
    }
    const failing = run.checks.filter((k) => k.result === 'fail');
    const what = [
      failing.length ? plural(failing.length, 'failing check') : '',
      run.strays?.length ? plural(run.strays.length, 'uncommitted file') : '',
    ]
      .filter(Boolean)
      .join(' and ');
    // A full disk or a stopped Docker is the machine's, not the code's: the owner fixes it, the Builder gets no round.
    const machine = failing.find((k) => k.machine)?.machine;
    if (machine) {
      record('factory', `Gate A could not judge ${run.sha.slice(0, 7)}: ${machine}. Not a fix round.`, {
        card: c.number,
        kind: 'error',
      });
      return stop(c, `Gate A could not run: ${machine}`, [
        {
          text: `Gate A failed on ${run.sha.slice(0, 7)} because ${machine}, not because of the code (the log is \`${gateLogFor(c.number, run.sha)}\`). Fix it on this machine, then reply "rerun" to run only the failed checks again.`,
          options: [],
        },
      ]);
    }
    c.gateRounds = (c.gateRounds ?? 0) + 1;
    const items = gateItems(run, gateLogFor(c.number, run.sha));
    if (c.gateRounds > gate.maxRounds)
      return stop(c, `Gate A failed ${plural(c.gateRounds, 'time')} in a row`, [
        {
          text: `Gate A still fails on ${run.sha.slice(0, 7)} after ${plural(gate.maxRounds, 'fix round')}:\n\n${items.join('\n\n')}\n\nReply "rerun" to run only the failed checks again (a flake, a service that was down), with what the Builder should do, or fix it on the branch yourself and reply "fixed".`,
          options: [],
        },
      ]);
    record(
      'factory',
      `Gate A failed on ${run.sha.slice(0, 7)} (${what}): sent the Builder ${plural(run.sent ?? 0, 'line')} of ${plural(run.logLines ?? 0, 'line')} of log.`,
      { card: c.number, kind: 'error' },
    );
    // Not a fix round: the gate has its own count (`gate.maxRounds`), so review and verify keep theirs.
    await fix(c, items, { count: false });
  },
  async review(c) {
    if (c.answer) return ownerFix(c);
    // A change only to light paths (docs, the pin) skips Review and Verify; one only to those and noVerify paths
    // (tests, CI, agent config) is reviewed and skips Verify (src/lanes.ts). Judged again each time, so a fix that
    // leaves those paths takes the whole way.
    const files = await changedFiles(c);
    const lane = laneOf(files, cfg.lanes, [specPath(c), 'docs/deferred/**']);
    c.lane = lane === 'full' ? undefined : lane;
    if (lane === 'light') {
      c.reviewFrom = undefined;
      c.reviewFixes = undefined;
      c.review = laneNote(lane);
      c.verified = laneNote(lane);
      record('factory', 'Skipped Review and Verify: the change touches only `lanes.light` paths.', { card: c.number });
      move(c, 'handoff');
      return;
    }
    // After a fix only the new commits need a review: the rest passed an earlier round. A fix for a review's blockers
    // names them, so the Reviewer checks each is fixed and the fix adds nothing wrong, not the whole PR again.
    const only = !c.reviewFrom
      ? ''
      : c.reviewFixes?.length
        ? `\n\nReview only the commits since ${c.reviewFrom} (\`git diff ${c.reviewFrom}..HEAD\`): they fix the blockers the last review sent back. Check that each one is fixed, and that the fix adds no new problem; the rest of the PR passed that review, so don't review it again.\n\nThe blockers:\n${c.reviewFixes.map((t) => `- ${t}`).join('\n')}`
        : `\n\nReview only the commits since ${c.reviewFrom} (\`git diff ${c.reviewFrom}..HEAD\`): they fix what CI or a conflict sent back; the rest passed an earlier review.`;
    const evidence =
      lane === 'noVerify'
        ? ''
        : `\n\nEvidence page, once the Verifier has run: http://localhost:${String(cfg.port)}/evidence?n=${String(c.number)}`;
    const aws = awsGuidanceApplies(cfg.awsGuidance, files);
    const earlier = reviewLogOf(c);
    // The Builder's own review already traced the edge cases: only a high-impact card has them traced twice.
    const covered = edgeCasesCovered(c.impact, earlier);
    const standards = standardsPrompt(truthDocs(c), lensesFor(cfg.review, aws, files, covered));
    const r = await runAgent(
      c,
      'reviewer',
      `${ctx(c)} PR #${c.pr}. Impact: ${c.impact || 'not set'}.${only}${lensPrompt(cfg.review, aws, files, covered)}${standards}${rulesPrompt(cfg.persistentFacts ?? [])}${evidence}`,
    );
    if (!r) return;
    c.reviewFrom = undefined;
    c.reviewFixes = undefined;
    // A finding an earlier round settled (fixed, rejected with a reason, logged) is not raised again (src/lenses.ts).
    const settled = (r.findings || []).filter((f) => settledIn(earlier, f));
    if (settled.length)
      record(
        'reviewer',
        `Left out ${plural(settled.length, 'finding')} an earlier round settled: ${settled.map((f) => f.where ?? '').join(', ')}.`,
        { card: c.number },
      );
    const findings = numbered((r.findings || []).filter((f) => !settled.includes(f)));
    openRound(c, reviewersOf(r), findings);
    const nothingLeft = r.status === 'blockers' && settled.length > 0 && !toFix(findings).length;
    // The merge box says it plainly; the Reviewer's own summary stays in its session and the spec's Review log.
    c.review = plainReview(r.status === 'clean' || nothingLeft, reviewersOf(r), findings);
    c.lenses = lensCounts(reviewersOf(r), findings);
    if (r.status === 'clean' || nothingLeft) {
      await closeRound(c, 'nothing');
      if (lane === 'noVerify') {
        c.verified = laneNote(lane);
        record('factory', 'Skipped Verify: the change touches only `lanes.noVerify` and `lanes.light` paths.', {
          card: c.number,
        });
        move(c, 'handoff');
      } else move(c, 'verify');
    } else if (r.status === 'blockers') {
      const items = toFix(findings).length ? toFix(findings) : r.items || [];
      record('reviewer', `Sent it back with ${plural(items.length, 'blocker')} to fix.`, { card: c.number });
      c.reverifyFrom = undefined; // a fix for the review, not only for CI: Verify runs in full
      // The next review checks only the fix, unless the card is high impact: then the whole panel runs again.
      const head = c.impact === 'high' ? '' : await sh('git', ['rev-parse', 'HEAD'], c.worktree).catch(() => '');
      c.reviewFrom = head.trim() || undefined;
      c.reviewFixes = c.reviewFrom ? items : undefined;
      await fix(c, items);
    } else await stop(c, 'review questions', r.questions || []);
  },
  async verify(c) {
    // "retry" after the dev stack failed starts it again; any other answer is the owner's instruction to the Builder.
    if (c.answer && c.stackFailed && /^\s*retry\b/i.test(c.answer)) c.answer = null;
    c.stackFailed = false;
    if (c.answer) return ownerFix(c);
    const checks = await checksForChange(c, { forVerifier: true });
    const again = await reverifyScope(c);
    const asked = await verifierRun(
      c,
      `${ctx(c)} PR #${c.pr}.\n\nVerify commands:\n${checks}\n\nEvidence folder: ${evidenceDir(c.number)}${designFor(c, 'verifier')}${again?.prompt ?? ''}`,
    );
    if (!asked) return;
    c.reverifyFrom = undefined;
    // A screen that differs from its mockup, recorded as a defect, fails the run even when the Verifier said pass.
    const defects = designDefects(asked.cases as Parameters<typeof designDefects>[0]);
    const judged = defects.length
      ? { ...asked, status: 'fail' as const, items: [...(asked.items ?? []), ...defects] }
      : asked;
    const r = again
      ? { ...judged, cases: carryOver(again.earlier, (judged.cases ?? []) as CaseIn[], again.from) }
      : judged;
    c.verified = r.summary;
    fs.mkdirSync(evidenceDir(c.number), { recursive: true });
    const proof = await withBaselines(c, evidenceRecord(c, r, specPath(c), new Date(), await changedFiles(c)));
    fs.writeFileSync(path.join(evidenceDir(c.number), 'evidence.json'), JSON.stringify(proof, null, 2));
    writeStaticPage(c, proof);
    await publishReport(c, proof);
    if (r.status !== 'pass') {
      const failing = numbered(
        (r.items || []).map((text) => ({ bucket: 'blocker', text })),
        'V',
      );
      openRound(c, ['verifier'], failing);
      record('verifier', `Sent it back with ${plural(failing.length, 'failing case')}.`, { card: c.number });
      return fix(c, toFix(failing));
    }
    c.evidence = r.evidence;
    c.verifiedHead = (await sh('git', ['rev-parse', 'HEAD'], c.worktree).catch(() => '')).trim() || undefined;
    move(c, 'handoff');
  },
  async journey(c) {
    const j = c.journey;
    if (!j) throw new Error(`card #${String(c.number)} is in the journey stage but is not a feature's journey`);
    if (c.answer && c.stackFailed && /^\s*retry\b/i.test(c.answer)) c.answer = null;
    c.stackFailed = false;
    // The owner answered a failed run: a fix card or an acceptance per case, or `rerun`.
    if (c.answer && j.failing?.length) {
      const pick = choices(c.answer, j.failing.length);
      c.answer = null;
      if (pick === null)
        return stop(
          c,
          'journey failed: answer like 1a 2b, all recommended or rerun',
          journeyQuestions(j.failing),
          'journey',
        );
      if (pick !== 'rerun') return settleJourney(c, pick);
      j.failing = undefined;
    }
    c.answer = null;
    await ensureBaseWorktree(c);
    j.runs += 1;
    save();
    const feature = { number: c.number, title: c.title, journey: j.journey, stories: j.stories };
    const prompt = journeyPrompt({
      repo: cfg.repo,
      base: cfg.base,
      feature,
      stories: j.stories.map(storyProof),
      checks: describe(checksOf(cfg.verify)),
      folder: evidenceDir(c.number),
      run: j.runs,
    });
    const r = await verifierRun(c, prompt);
    if (!r) return;
    c.verified = r.summary;
    fs.mkdirSync(evidenceDir(c.number), { recursive: true });
    const proof = journeyRecord(c, r);
    fs.writeFileSync(path.join(evidenceDir(c.number), 'evidence.json'), JSON.stringify(proof, null, 2));
    writeStaticPage(c, proof);
    await publishReport(c, proof);
    const failed = failingOf((r.cases ?? []) as JourneyCase[]);
    if (r.status === 'pass' || !failed.length) {
      c.evidence = r.evidence;
      const section = evidenceSection(
        proof as unknown as Evidence,
        r.evidence || '',
        publishersOf(cfg.evidence?.publish),
        `\`/evidence?n=${String(c.number)}\``,
        c.evidenceUrl,
        c.evidenceReport,
      );
      await commentOnce(
        c.number,
        `journey:${String(j.runs)}`,
        `Factory · journey proved · run ${String(j.runs)}\n\nEvery story is merged and the whole journey works on ${cfg.base}.\n\n${section}${publishLine(c)}`,
      );
      record('verifier', `Proved the journey across ${plural(j.stories.length, 'story')}.`, { card: c.number });
      move(c, 'done');
      c.doneAt = Date.now();
      await dropWorktree(c);
      await closeFeature(c);
      return;
    }
    j.failing = failed.map((x) => ({
      id: x.id,
      ...(x.kind ? { kind: x.kind } : {}),
      text: x.text,
      ...(x.proof ? { proof: x.proof } : {}),
    }));
    record('verifier', `The journey failed ${plural(failed.length, 'case')}.`, { card: c.number, kind: 'error' });
    return stop(c, 'journey failed', journeyQuestions(j.failing), 'journey');
  },
  async handoff(c) {
    // An answer to a stop here: the owner may have pushed a fix from another checkout, so the worktree follows the
    // branch before anything is checked again. Words other than "fixed", "retry" or "skip" are instructions for the
    // Builder, as an answer to a review or verify stop is; "fixed" means check the branch again.
    if (c.answer) {
      await followBranch(c);
      if (!/^\s*(fixed|retry|skip)\b/i.test(c.answer)) return ownerFix(c);
      if (/^\s*fixed\b/i.test(c.answer)) c.answer = null;
    }
    // A resumed card may carry a spec from before v1; then nothing is handed over that `factory validate` rejects.
    await carryOldSpec(c);
    const invalid = await handoffProblems(c);
    if (invalid.length) {
      const findings = numbered(
        invalid.map((text) => ({ bucket: 'blocker', text: `factory validate: ${text}` })),
        'F',
      );
      openRound(c, ['factory validate'], findings);
      record(
        'factory',
        `Sent it back: ${plural(invalid.length, 'problem')} \`factory validate\` finds on the branch.`,
        {
          card: c.number,
        },
      );
      return fix(c, toFix(findings));
    }
    await recordRunResult(c);
    // Hand-off workflows (factory.json `handoff.workflows`) run on the branch first; one that fails stops the card.
    // "retry" runs the ones not passed yet again; "skip" hands over without them.
    const skip = /^\s*skip\b/i.test(c.answer ?? '');
    c.answer = null;
    const done = (c.handoffRuns ??= []);
    if (!skip)
      for (const w of workflowsFor(cfg.handoff?.workflows ?? [], await changedFiles(c))) {
        if (done.some((d) => d.workflow === w.workflow && d.conclusion === 'success')) continue;
        const r = await runWorkflow(c, w);
        c.handoffRuns = [...done.filter((d) => d.workflow !== w.workflow), r];
        save();
        if (r.conclusion !== 'success') {
          record('factory', `The hand-off workflow ${w.workflow} ended ${r.conclusion}.`, {
            card: c.number,
            kind: 'error',
          });
          return stop(c, `hand-off workflow failed: ${w.workflow}`, [
            {
              text: `${w.workflow} ended ${r.conclusion}${r.url ? `: ${r.url}` : ''}.\n\nFix it and reply "retry", or reply "skip" to hand the PR over without it.`,
              options: [],
            },
          ]);
        }
      }
    const ran = c.handoffRuns ?? [];
    if (ran.some((w) => w.files.length)) await refreshBaselines(c);
    const pr = String(c.pr);
    const start = await howCiStarts(c, ran);
    if (start === 'missing' && !skip) {
      record('factory', 'A hand-off workflow committed, and nothing would start CI on that commit.', {
        card: c.number,
        kind: 'error',
      });
      return stop(c, 'CI would not run on the hand-off commit', [
        {
          text: `A hand-off workflow committed to ${c.branch} with GITHUB_TOKEN, and GitHub starts no CI for that commit, so the required checks would never run on the PR's head.\n\nName the CI workflow in factory.json \`handoff.ci\` (it needs \`workflow_dispatch\`), or add \`ready_for_review\` to its \`pull_request\` types, then reply "retry". Or push a commit to the branch yourself and reply "skip".`,
          options: [],
        },
      ]);
    }
    const publish = publishLine(c);
    if (c.prBody) await writePr(c, { ran });
    else {
      // An older answer, with no notes for the description: the Builder's own body, `Closes #<n>` added when it left
      // it out (without it, merging leaves the issue open), then the Evidence section.
      const body = withCloses(
        (await gh('pr', 'view', pr, ...repo, '--json', 'body', '-q', '.body')).replace(/\n## Evidence[\s\S]*$/, ''),
        c.number,
      );
      // The publishers factory.json `evidence.publish` names (src/publish.ts): the board page, the PR's score summary.
      const section = evidenceSection(
        readEvidence(c.number) as Evidence | null,
        c.evidence || '',
        publishersOf(cfg.evidence?.publish),
        `\`/evidence?n=${c.number}\``,
        c.evidenceUrl,
        c.evidenceReport,
      );
      await gh(
        'pr',
        'edit',
        pr,
        ...repo,
        '--body',
        `${body}\n\n${section}${ran.length ? `\n\n### Hand-off workflows\n\n${describeResults(ran)}` : ''}`,
      );
    }
    await gh('pr', 'ready', pr, ...repo);
    if (start === 'dispatch') await dispatchCi(c);
    await commentOnce(
      c.number,
      `ready:${pr}:${String(c.fixRounds)}`,
      `Factory · ready for you · PR #${pr}\n\nReviewed and verified (${c.fixRounds} fix rounds, $${c.cost.toFixed(2)}). Read the walkthrough on the PR and merge when CI is green.${screensAt(c)}${c.evidenceReport ? `\n\nEvidence report: ${c.evidenceReport}` : ''}${ran.length ? `\n\nHand-off workflows:\n${describeResults(ran)}` : ''}${publish}`,
    );
    emit(c.number, { kind: 'stop', text: `ready to merge · PR #${pr}` });
    move(c, 'merge');
  },
};

/**
 * How CI will run on the PR's head after the hand-off workflows (src/handoffs.ts `ciStart`). A workflow that commits
 * pushes with GITHUB_TOKEN, and GitHub starts no `pull_request` run for that push. A draft whose CI listens to
 * `ready_for_review` gets its run when it is marked ready; otherwise `handoff.ci` is started on the branch.
 */
async function howCiStarts(c: Card, ran: WorkflowResult[]) {
  reloadHandoff();
  const ci = cfg.handoff?.ci;
  const committed = ran.some((r) => r.files.length);
  // Local CI runs on every handed-over head by itself (src/localci.ts): nothing to start on GitHub.
  if (!committed || cfg.localCi) return 'none';
  const draft =
    (
      await gh('pr', 'view', String(c.pr), ...repo, '--json', 'isDraft', '-q', '.isDraft').catch(() => 'false')
    ).trim() === 'true';
  return ciStart({ committed, draft, ci, readyListens: ciListensToReady(c, ci) });
}

/** Whether the CI workflow (`handoff.ci`, or any workflow when unset) in the card's worktree listens to ready_for_review. */
function ciListensToReady(c: Card, ci: string | undefined) {
  const dir = path.join(c.worktree, '.github', 'workflows');
  let files: string[];
  try {
    files = ci ? [ci] : fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  } catch {
    return false;
  }
  return files.some((f) => {
    try {
      return listensToReady(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch {
      return false;
    }
  });
}

async function dispatchCi(c: Card) {
  const workflow = cfg.handoff?.ci ?? '';
  await gh(
    'api',
    '--method',
    'POST',
    `repos/${cfg.repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`,
    '-f',
    `ref=${c.branch}`,
  );
  emit(c.number, {
    kind: 'progress',
    text: `started ${workflow} on ${c.branch}: the hand-off workflow's commit starts no CI`,
  });
}

/** What finishing a station means, in the words the Activity page uses. */
function stageActivity(c: Card, was: Stage) {
  const pr = c.pr ? ` PR #${String(c.pr)}` : '';
  const say: [Who, string] | null =
    was === 'build'
      ? ['builder', c.pr ? `Built it and opened PR #${String(c.pr)}.` : 'Built it.']
      : was === 'review' && c.stage === 'verify'
        ? ['reviewer', 'Found no blockers.']
        : was === 'verify' && c.stage === 'handoff'
          ? ['verifier', 'Proved every case.']
          : was === 'handoff'
            ? ['factory', `Marked${pr} ready for you to merge.`]
            : null;
  if (say) record(say[0], say[1], { card: c.number });
}

export const driving = new Set<number>();

/**
 * A handed-over card whose PR fails a required check or conflicts with the base: a fix round for the Builder, then a
 * review of only the commits since `head`, then verify and hand-off again.
 */
export async function ciFix(c: Card, items: string[], head: string, { count = true } = {}) {
  if (driving.has(c.number) || live.has(c.number)) return;
  driving.add(c.number);
  try {
    const findings = numbered(
      items.map((text) => ({ bucket: 'blocker', text })),
      'C',
    );
    openRound(c, ['ci'], findings);
    c.reviewFrom = head || undefined;
    c.reviewFixes = undefined;
    // Only a CI fix narrows the next Verify; a review or Verifier finding in between brings back the full run.
    c.reverifyFrom = c.verifiedHead;
    c.handoffRuns = []; // the branch changes: the hand-off workflows run again
    // Back in Review first, so a stop in the fix round is answered there like any other review fix.
    move(c, 'review');
    record('factory', `Sent it back to the Builder: ${plural(items.length, 'CI problem')} on PR #${String(c.pr)}.`, {
      card: c.number,
    });
    await fix(c, toFix(findings), { count });
    save();
  } catch (e) {
    c.error = errText(e).slice(0, 2000);
    c.paused = true;
    save();
    void reportError(c);
  } finally {
    driving.delete(c.number);
    broadcast({ type: 'board' });
  }
  if ((c.stage === 'review' || c.stage === 'gate') && !c.waiting && !c.paused) void drive(c.number);
}
/** Called after a card moves on from a stage: the loop takes the next card once the planner is free (src/loop.ts). */
export const afterStage: ((c: Card, was: Stage) => void)[] = [];
export async function drive(n: number) {
  if (driving.has(n) || live.has(n)) return;
  // A closed issue runs no agent: reopening it clears the mark (src/sync.ts), and Run carries on from there.
  if (state.cards[n]?.closedAt) return;
  driving.add(n);
  const c = card(n);
  c.paused = false;
  c.error = null;
  clearError(c);
  try {
    // A stage can stop the card (waiting) or the owner can pause it while the stage runs: check after each one.
    const held = () => !!c.waiting || !!c.paused;
    for (let step = STAGES[c.stage]; step && !held(); step = STAGES[c.stage]) {
      const was = c.stage;
      await step(c);
      if (c.stage !== was) {
        await recordStage(c);
        stageActivity(c, was);
      }
      save();
      broadcast({ type: 'board' });
      if (c.stage !== was) for (const f of afterStage) f(c, was);
    }
  } catch (e) {
    c.error = errText(e).slice(0, 2000);
    void reportError(c);
    emit(n, { kind: 'error', text: c.error });
    record(c.lastAgent ?? 'factory', `Stopped on an error: ${c.error.split('\n')[0] ?? ''}`, {
      card: n,
      kind: 'error',
    });
    c.paused = true;
    save();
  } finally {
    driving.delete(n);
    broadcast({ type: 'board' });
    if (auto) setTimeout(() => void tick(), 1000);
  }
}
