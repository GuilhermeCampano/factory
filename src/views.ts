// What the page reads: the board, a card and its spec's tasks and QA matrix.
import fs from 'node:fs';
import path from 'node:path';
import { CREW, type Card, type Item, type Stage } from './types.js';
import { ROOT, cfg } from './config.js';
import { agents, busy, evidenceDir, readEvidence, waiting } from './crew.js';
import { auto, lastLine, live, state, today } from './state.js';
import { epics, features, issues } from './github.js';
import { inboxCards, loadError, loaded } from './loop.js';
import { lastTable, triaging } from './triage.js';
import { triageOf, untriaged } from './rating.js';
import { nextAllowed } from './snapshot.js';
import { parseSpec, type QaCase, type Task } from './spec.js';
import { driving, publishCommandFor, specPath } from './pipeline.js';
import { liveRefusal } from './journey.js';
import { resumeCommand } from './stops.js';
import { inFlight, waitLine } from './concurrency.js';
import { mergeReady } from './cifix.js';
import { turnDeploys } from './deployer.js';
import { turnWatch, watchConfig } from './watcher.js';
import { releaseRows } from './watch.js';
import { takeOvers } from './takeover.js';
import { gateOf } from './gate.js';
import { describe, checksOf } from './checks.js';

// ---------- what the page reads ----------
export const COLUMNS = ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];
/** With Gate A on (ADR 0009) both gates are stations of their own: Gate A after Build, Gate B before Merge. */
export const GATE_COLUMNS = ['Inbox', 'Plan', 'Build', 'Gate A', 'Review', 'Verify', 'Gate B', 'Merge', 'Done'];
export const columnsNow = () => (gateOf(cfg.gate) ? GATE_COLUMNS : COLUMNS);
/**
 * The station a card shows in. With the gates on, a card in `gate` is in Gate A, and a handed-over card is in Gate B
 * until CI passed on its latest commit and it merges cleanly: only then is it in Merge, yours to merge.
 */
export function columnOf(c: Card): string {
  if (!gateOf(cfg.gate)) return COLUMN[c.stage] || 'Plan';
  if (c.stage === 'gate') return 'Gate A';
  if (c.stage === 'handoff') return 'Gate B';
  if (c.stage === 'merge') return mergeReady(c.ci, c.conflicting ? 'CONFLICTING' : undefined) ? 'Merge' : 'Gate B';
  return COLUMN[c.stage] || 'Plan';
}
export const COLUMN: Record<Stage, string> = {
  plan: 'Plan',
  build: 'Build',
  gate: 'Review', // the board's own Gate A station comes with its UI
  review: 'Review',
  verify: 'Verify',
  handoff: 'Merge',
  merge: 'Merge',
  done: 'Done',
  split: 'Done',
  journey: 'Verify',
};

// The spec on the card's branch; once merged and its worktree is gone, the copy kept in the repo.
export function readSpec(c: Card): string {
  const f = [path.join(c.worktree, specPath(c)), path.join(ROOT, specPath(c))].find((x) => fs.existsSync(x));
  return f ? fs.readFileSync(f, 'utf8') : '';
}

// The card's spec, read once per request by the one spec reader (src/spec.ts).
export const readTasks = (c: Card): { tasks: Task[]; qa: QaCase[] } => {
  const { tasks, qa } = parseSpec(readSpec(c));
  return { tasks, qa };
};

function proofOf(n: number) {
  const shots = shotsOf(n);
  return shots.length ? { count: shots.length, latest: shots[0]?.f ?? '' } : null;
}
const SHOT = /\.(png|jpe?g|webp)$/i;
/** The screenshots an agent took for the card, newest first: Playwright writes them to its evidence folder. */
export function shotsOf(n: number): { f: string; at: number }[] {
  const dir = evidenceDir(n);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => SHOT.test(f));
  } catch {
    return [];
  }
  return names
    .map((f) => ({ f, at: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at || a.f.localeCompare(b.f));
}

/** The line a card shows of its log: who, what, and when. */
function lineOf(n: number) {
  const e = lastLine(n);
  if (!e?.agent) return null;
  const text = (e.about || e.text).split('\n')[0]?.trim() ?? '';
  return text ? { agent: e.agent, kind: e.kind, text, at: e.at ?? 0 } : null;
}

export function summary(i: Item) {
  const c = state.cards[i.number];
  const run = live.get(i.number);
  const t = c && ['build', 'review', 'verify'].includes(c.stage) ? readTasks(c) : null;
  return {
    number: i.number,
    title: i.title,
    code: i.code || '',
    url: i.url,
    priority: i.priority,
    size: triageOf(i.labels).size,
    type: triageOf(i.labels).type,
    waitsFor: c ? [] : i.waitsFor || [],
    column: c ? columnOf(c) : 'Inbox',
    stage: c?.stage || null,
    agent: run?.agent || c?.queuedFor || null,
    working: !!run,
    queued: !run && !!c?.queuedFor,
    last: run?.last || '',
    // Proof on the card: the newest log line and screenshot, for a card the crew has started.
    line: c ? lineOf(i.number) : null,
    proof: c ? proofOf(i.number) : null,
    waiting: c?.waiting || null,
    paused: !!c?.paused,
    error: c?.error || null,
    progress: t && t.tasks.length ? { done: t.tasks.filter((x) => x.done).length, total: t.tasks.length } : null,
    pr: c?.pr || null,
    sliceIssues: c?.sliceIssues || [],
    ci: c?.ci || null,
    conflicting: !!c?.conflicting,
    // Gate A's latest run (ADR 0009): each check's result and, on a failure, the lines the Builder was sent.
    gate: c?.gate ?? null,
    // Cards in flight it waits for before Build, because they change the same files.
    heldBy: c?.heldBy ?? [],
    // The last review's lenses and what each raised.
    lenses: c?.lenses ?? [],
    // On the owner's desk to merge only once CI passed on the latest commit and the branch merges cleanly.
    ready: c?.stage === 'merge' && mergeReady(c.ci, c.conflicting ? 'CONFLICTING' : undefined),
    checks: c?.checks || [],
    impact: c?.impact || null,
    cost: c?.cost || 0,
    fixRounds: c?.fixRounds || 0,
    doneAt: c?.doneAt || 0,
    // The newest environment it reached that is a target's last one (production), or else its newest one.
    shipped: c?.shipped?.length ? ([...c.shipped].reverse().find((x) => x.last) ?? c.shipped.at(-1)) : null,
    reviews: c?.timeline.filter((x) => x.agent === 'reviewer').length || 0,
    // A feature's journey card: what the board tags it with.
    journey: c?.journey ? { stories: c.journey.stories, runs: c.journey.runs } : null,
  };
}

/** A card whose issue was closed before it merged (src/sync.ts), with no PR left to settle: it leaves the board, and
 * its epic counts the story as closed. Reopening the issue brings it back. */
export function closedAway(c: Card | undefined): boolean {
  return !!c?.closedAt && c.stage !== 'done' && c.stage !== 'split' && !c.pr;
}

const watchView = () => {
  const c = watchConfig();
  return { on: c.on && !Object.keys(c.errors).length, sources: c.sources.map((s) => s.name) };
};

export function boardView() {
  const cards = [
    ...inboxCards(),
    ...issues.filter((i) => state.cards[i.number] && !closedAway(state.cards[i.number])),
  ].map(summary);
  const oldDone = cards
    .filter((c) => c.column === 'Done')
    .sort((a, b) => b.doneAt - a.doneAt)
    .slice(10);
  return {
    repo: cfg.repo,
    auto,
    spentToday: state.spend[today()] || 0,
    budget: cfg.dailyBudgetUsd,
    // Cards between plan and merge, the cap on them, and the line the Inbox shows while Auto waits for a slot.
    inFlight: inFlight(Object.values(state.cards)),
    maxInFlight: cfg.maxInFlight ?? null,
    flightWait: !auto
      ? null
      : state.lineStop
        ? `Auto is paused: watch stopped the line after ${state.lineStop.targetName} ${state.lineStop.env}. Roll it back or keep it on the Deploy page.`
        : waitLine(Object.values(state.cards), cfg.maxInFlight ?? null),
    // GitHub asked the loop to slow down: when it reads again (null: it reads every tick).
    githubWaitsUntil: nextAllowed > Date.now() ? nextAllowed : null,
    // Why GitHub couldn't be read (null when it could), and whether it ever was since the start.
    loadError,
    loaded,
    // OPS-08: failed deploys the owner hasn't set aside, each with what users kept. They count on Your turn.
    // OPS-12: a watch finding that stopped the line comes first.
    deployStops: [...turnWatch(), ...turnDeploys()],
    // OPS-04: the releases the watcher reads now or read in the past day, for the strip above the board.
    releases: releaseRows(state.watches ?? [], state.deploys ?? [], Date.now()),
    // Whether the watch is on and what it reads, so a board with no release to watch can still say so.
    watch: watchView(),
    // Triage: whether the Planner is rating the Inbox, how many cards still lack a priority, size or type, and its last table.
    triage: {
      running: triaging,
      untriaged: inboxCards().filter(untriaged).length,
      last: lastTable,
    },
    columns: columnsNow(),
    // The gates (ADR 0009): what each runs, for the board's station heads and its "How the pipeline works" panel.
    gates: gatesView(),
    crew: CREW.map((name) => {
      const ns = busy[name];
      const n = ns[0];
      return {
        name,
        model: agents[name].model,
        effort: agents[name].effort,
        limit: agents[name].limit,
        // The first card it works on, and all of them when its limit is above 1.
        cards: ns,
        card: n ?? null,
        title: n != null ? state.cards[n]?.title : null,
        doing: n != null ? live.get(n)?.last || '' : '',
        queue: waiting[name].length,
      };
    }),
    cards: cards.filter((c) => !oldDone.includes(c)),
    epics: epics.map((d) => {
      const stories = d.stories.map((x) => {
        const card = cards.find((k) => k.number === x.number);
        return {
          ...x,
          column: card?.column || (x.closed ? 'Closed' : 'Inbox'),
          // Split by the Planner into smaller stories: done here, but not merged.
          split: card?.stage === 'split',
          waitsFor: card?.waitsFor || [],
          dependsOn: issues.find((i) => i.number === x.number)?.dependsOn || [],
        };
      });
      // Its stories' questions that went back to its planning, each with the command that settles it.
      const design = Object.values(state.cards).flatMap((c) => {
        const w = c.waiting;
        return w?.kind === 'design' && w.epic?.number === d.number
          ? [
              {
                number: c.number,
                code: c.code || '',
                title: c.title,
                step: w.epic.step,
                command: resumeCommand(w.epic),
                questions: w.questions.filter((q) => q.type === 'design').map((q) => q.text),
              },
            ]
          : [];
      });
      // Once every story is merged the page offers the retro, or links it once it is written.
      const slug = d.body.match(/docs\/(?:epics|ideas)\/([\w.-]+)\.md/)?.[1] ?? '';
      const retro =
        slug && fs.existsSync(path.join(ROOT, `docs/epics/${slug}/retro.md`)) ? `docs/epics/${slug}/retro.md` : null;
      return { ...d, body: undefined, stories, features: featuresOf(stories), design, slug, retro };
    }),
  };
}

/** The features whose stories are in this epic, each with how many of its stories are merged. */
function featuresOf(stories: { number: number; closed: boolean; column: string; split: boolean }[]) {
  return features
    .filter((f) => f.stories.some((n) => stories.some((x) => x.number === n)))
    .map((f) => {
      const mine = f.stories.map((n) => stories.find((x) => x.number === n));
      return { ...f, merged: mine.filter((x) => x && !x.split && (x.column === 'Done' || x.closed)).length };
    });
}

export function cardView(n: number) {
  const i: Item = issues.find((x) => x.number === n) || {
    number: n,
    title: '',
    code: '',
    url: '',
    labels: [],
    priority: '',
  };
  const c = state.cards[n];
  const epic = epics.find((d) => d.stories.some((x) => x.number === n));
  const feature = features.find((f) => f.stories.includes(n));
  const about = {
    body: i.body || '',
    epic: epic ? { number: epic.number, title: epic.title, code: epic.code } : null,
    feature: feature ? { number: feature.number, title: feature.title } : null,
    waitsForTitles: Object.fromEntries(
      (i.waitsFor || []).map((d) => [d, issues.find((x) => x.number === d)?.title || '']),
    ),
  };
  if (!c) return { ...summary(i), ...about, tasks: [], qa: [], timeline: [] };
  const spec = parseSpec(readSpec(c));
  return {
    ...summary(i),
    tasks: spec.tasks,
    qa: spec.qa,
    change: c.change,
    spec: specPath(c),
    branch: c.branch,
    proposal: spec.why || c.summary || '',
    shots: shotsOf(n),
    timeline: c.timeline,
    evidence: c.evidence || '',
    evidencePage: !!readEvidence(n),
    // EVD-03: the command that publishes the page to the evidence artifact, until the owner gives its link back.
    publishCommand: publishCommandFor(c),
    evidenceUrl: c.evidenceUrl ?? null,
    evidenceReport: c.evidenceReport ?? null,
    journey: c.journey ?? null,
    // EVD-05: whether the owner can start a live run now, and why not; the cap; the last one.
    live: c.journey
      ? {
          configured: !!cfg.live,
          maxUsd: cfg.live?.maxUsd ?? null,
          refusal: liveRefusal({
            journey: c.journey,
            stage: c.stage,
            configured: !!cfg.live,
            busy: live.has(n) || driving.has(n),
          }),
          last: c.journey.live ?? null,
        }
      : null,
    review: c.review || '',
    verified: c.verified || '',
    lastAgent: c.lastAgent || null,
    ...about,
    // What the owner approves: the spec's sections and its impact (the board shows a few of them).
    plan: { sections: spec.sections, impact: spec.impact, impactReason: spec.impactReason },
    diff: c.diff || null,
    // Each agent's session, to take over in Claude Code; blocked while that agent works on the card.
    takeOver: takeOvers(c, (a) => busy[a].includes(n), fs.existsSync(c.worktree)),
  };
}

/** What the board says about the gates: Gate A's checks and limits, and how Gate B runs (null with no gate). */
export function gatesView() {
  const g = gateOf(cfg.gate);
  if (!g) return null;
  return {
    a: {
      checks: describe(g.checks).split('\n'),
      maxLines: g.maxLines,
      retries: g.retries,
      maxRounds: g.maxRounds,
      mergeBase: g.mergeBase,
      conflictRules: (cfg.conflicts ?? []).length,
    },
    b: {
      local: !!cfg.localCi,
      run: cfg.localCi?.run ?? null,
      required: cfg.requiredChecks ?? [],
    },
    holdSharedFiles: !!cfg.holdSharedFiles,
    verify: describe(checksOf(cfg.verify)).split('\n').filter(Boolean),
  };
}
