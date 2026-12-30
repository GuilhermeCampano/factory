// The loop: the Inbox order, and the tick that reads GitHub, releases answered stops and starts cards.
import { record } from './activity.js';
import { errText, type Item, type Waiting } from './types.js';
import { STAGES, afterStage, drive, driving, refreshChecks } from './pipeline.js';
import { ciKey, ciProblems, ciState, latestChecks, mergeReady } from './cifix.js';
import { needsRun } from './localci.js';
import { queueLocalCi } from './localcirun.js';
import { answerGateB, handleRed } from './cired.js';
import { handoffPush } from './notify.js';
import { push } from './push.js';
import { answerStop } from './stops.js';
import { move } from './transitions.js';
import { auto, broadcast, card, emit, overBudget, save, state } from './state.js';
import { agents, busy } from './crew.js';
import { agentFree, roomForCard } from './concurrency.js';
import { cfg } from './config.js';
import { epics, features, isEpic, isFeature, isOwner, issues, refreshIssues } from './github.js';
import { allMerged } from './journey.js';
import { triage, triaging } from './triage.js';
import { changeStop, pendingChange } from './change.js';
import { pickGroup, untriaged } from './rating.js';
import { tidy, tidyAll } from './cleanup.js';
import { closeDoneEpics, closeSplitParents, issueClosed, prClosed } from './sync.js';
import { RateLimited, holdUntil, nextAllowed, readSnapshot, type GhComment, type Snapshot } from './snapshot.js';

// ---------- the loop ----------
export function inboxCards() {
  const rank = (i: Item) => {
    const k = state.order.indexOf(i.number);
    return k < 0 ? 1e6 : k;
  };
  const group = (i: Item) => pickGroup(i.labels, i.priority, cfg.bugsAhead ?? '');
  return issues
    .filter(
      (i) =>
        !state.cards[i.number] &&
        !isEpic(i) &&
        !isFeature(i) &&
        i.trusted &&
        (!cfg.inboxLabel || i.labels.includes(cfg.inboxLabel)),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        group(a) - group(b) ||
        (a.priority || 'P9').localeCompare(b.priority || 'P9') ||
        a.number - b.number,
    );
}

/** The newest owner reply since the stop, and the other people's replies not logged yet (marked as seen on `w`). */
export function ownerReply(w: Waiting, comments: GhComment[]) {
  const since = comments.filter((m) => m.createdAt > w.at && !m.body.startsWith('Factory ·'));
  const seen = new Set(w.ignored);
  const ignored = since.filter(
    (m) => !isOwner(m.author?.login) && !seen.has(`${m.createdAt} ${m.author?.login ?? ''}`),
  );
  w.ignored = [...seen, ...ignored.map((m) => `${m.createdAt} ${m.author?.login ?? ''}`)];
  return { answer: since.findLast((m) => isOwner(m.author?.login)), ignored };
}

/** Why the last read of GitHub failed (gh signed out, no network), for the board; null once a read works. */
export let loadError: { text: string; at: number; auth: boolean } | null = null;
/** Whether a read of GitHub has worked since the factory started: before that, no issues means "not read yet". */
export let loaded = false;
const AUTH = /auth login|not logged|authenticat|token|\b401\b|credentials/i;

/**
 * Reads GitHub once (snapshot.ts) and refreshes the board's issues. Undefined while GitHub asks the loop to wait, or
 * when the read failed: the board then says why, the crew starts nothing new, and the next tick tries again.
 */
// Work that follows each good read of GitHub, set by main.ts (the Projects mirror): kept here so the loop needn't
// import the board's views.
const afterTick: (() => void)[] = [];
export const onTick = (f: () => void) => afterTick.push(f);

export async function read(): Promise<Snapshot | undefined> {
  if (Date.now() < nextAllowed) return undefined;
  const cards = Object.values(state.cards);
  try {
    const snap = await readSnapshot(
      cards.filter((c) => c.waiting).map((c) => c.number),
      [...new Set(cards.filter((c) => c.pr && c.stage !== 'done').map((c) => c.pr as number))],
    );
    refreshIssues(snap);
    loaded = true;
    if (loadError) {
      loadError = null;
      broadcast({ type: 'board' });
    }
    for (const f of afterTick) f();
    return snap;
  } catch (e) {
    if (!(e instanceof RateLimited)) {
      const text = ((e as { stderr?: string }).stderr || errText(e)).trim();
      loadError = { text: text.slice(0, 2000), at: Date.now(), auth: AUTH.test(text) };
      console.error('tick: reading GitHub failed:', text.split('\n')[0]);
      broadcast({ type: 'board' });
      return undefined;
    }
    holdUntil(e.until);
    console.error('tick:', e.message);
    broadcast({ type: 'board' });
    return undefined;
  }
}

/**
 * Takes a new card from the Inbox when the planner has a free slot that no card waits for, and fewer cards are in
 * flight than `maxInFlight` (src/concurrency.ts). Cards already in flight always carry on; only new ones wait. Runs at
 * the end of each tick and as soon as a card leaves the plan stage, so a freed planner doesn't idle until the next tick.
 * Reads only what the last tick read from GitHub.
 */
export function takeNext() {
  if (!auto || overBudget() || state.lineStop) return; // OPS-12: a watch finding stopped the line
  const cards = Object.values(state.cards);
  const planning = cards.filter((c) => c.stage === 'plan' && driving.has(c.number)).length;
  if (!agentFree(Math.max(busy.planner.length, planning), agents.planner.limit) || triaging) return;
  // New untriaged cards are rated first, in one Planner session, so the Inbox is ranked before Auto picks from it.
  const fresh = inboxCards().filter((i) => untriaged(i) && !(state.triaged ?? []).includes(i.number));
  if (fresh.length) {
    // Once rated, look again at once: Auto takes the top card without waiting for the next tick.
    void triage(fresh).then(() => tick());
    return;
  }
  if (!roomForCard(cards, cfg.maxInFlight ?? null)) return;
  const next = inboxCards().find((i) => !i.waitsFor?.length);
  if (next) {
    record('factory', 'Auto took it from the Inbox.', { card: next.number });
    void drive(next.number);
  }
}
afterStage.push((_c, was) => {
  if (was === 'plan') takeNext();
});
/**
 * Journey runs that are due (src/journey.ts): a journey card for each feature whose stories are all merged, and the
 * journey again once every fix card it opened is merged. `open` holds the issues open on GitHub now.
 */
export function journeysDue(open: Set<number>) {
  const merged = (n: number) =>
    !open.has(n) &&
    (epics.some((e) => e.stories.some((x) => x.number === n && x.closed)) || state.cards[n]?.stage === 'done');
  for (const f of features) {
    const c = state.cards[f.number];
    if (!c) {
      if (!allMerged(f, merged)) continue;
      const j = card(f.number);
      j.title = f.title;
      j.stage = 'journey'; // where a journey card starts, as an Inbox card starts in plan
      j.journey = { feature: f.number, journey: f.journey, stories: f.stories, runs: 0 };
      record('factory', `Every story of ${f.title} is merged: the journey runs next.`, { card: f.number });
      save();
      continue;
    }
    const j = c.journey;
    const fixes = Object.values(j?.fixes ?? {});
    if (!j || c.stage !== 'done' || !fixes.length || fixes.some((n) => open.has(n))) continue;
    if (fixes.every((n) => (j.reranFor ?? []).includes(n))) continue;
    j.reranFor = fixes;
    move(c, 'journey');
    record('factory', 'Every fix card from the journey is merged: the journey runs again.', { card: c.number });
    save();
  }
}
export let ticking = false;
// A tick asked for while one runs (Auto turned on, a webhook) reads GitHub again once that one ends: the running one may
// have read before the change, and dropping the ask left it unseen until the next interval.
let again = false;
export async function tick(): Promise<void> {
  if (ticking) {
    again = true;
    return;
  }
  ticking = true;
  try {
    const snap = await read();
    if (!snap) return;
    for (const c of Object.values(state.cards)) {
      // The epic's plan changed under a card in flight: it stops, naming the change, before it builds any further.
      const change = pendingChange(
        c,
        issues.find((i) => i.number === c.number),
      );
      if (change) {
        await changeStop(c, change);
        continue;
      }
      // An owner reply posted on GitHub releases a stop. Anyone else's reply is logged once and ignored.
      const comments = snap.comments.get(c.number);
      if (c.waiting && comments) {
        const reply = ownerReply(c.waiting, comments);
        for (const m of reply.ignored)
          emit(c.number, {
            kind: 'progress',
            text: `ignored a reply from @${m.author?.login ?? 'unknown'}: not an owner`,
          });
        if (reply.ignored.length) save();
        if (reply.answer) await answerStop(c, reply.answer.body, { post: false });
      }
      // A draft or ready PR: follow its quality gates (lint, unit, e2e, ...) from Build onward, and move the card to Done once merged.
      const pr = c.pr && c.stage !== 'done' ? snap.prs.get(c.pr) : undefined;
      if (pr) {
        c.diff = { added: pr.additions, removed: pr.deletions, files: pr.changedFiles };
        // The newest run of each check: an older run that a newer one replaced (cancelled or not) is history.
        c.checks = latestChecks(pr.checks).map((k) => ({
          name: k.name || k.context || 'check',
          status: (k.conclusion || k.state || '').toLowerCase() || 'pending',
          url: k.detailsUrl || k.targetUrl || '',
        }));
        // Passing only on proof: the latest commit's checks all green, the required ones among them (src/cifix.ts).
        // With local CI on, only commit statuses count: Actions marks a job it refused (billing) as skipped.
        const local = !!cfg.localCi;
        c.ci = ciState(pr.checks, cfg.requiredChecks, local);
        if (
          needsRun({
            on: local,
            open: pr.state === 'OPEN',
            stage: c.stage,
            head: pr.head,
            checks: pr.checks,
            required: cfg.requiredChecks,
            ran: state.localCi ?? {},
          })
        )
          queueLocalCi({ card: c.number, pr: c.pr ?? 0, sha: pr.head ?? '', branch: c.branch });
        if (c.stage === 'merge' && pr.state === 'OPEN') await refreshChecks(c, pr);
        c.conflicting = pr.mergeable === 'CONFLICTING';
        // The phone hears "ready to merge" once CI is green on the handed-over PR, not at hand-off (sent once a round).
        if (c.stage === 'merge' && pr.state === 'OPEN' && mergeReady(c.ci, pr.mergeable))
          void push(handoffPush(c, c.pr ?? 0, `https://github.com/${cfg.repo}/pull/${String(c.pr)}`, c.fixRounds));
        // Handed over but red or conflicting: retried, merged or sent back to the Builder, once per head (src/cired.ts).
        // Only while Auto is on, as for any other agent work the owner didn't start.
        // The owner answered a Gate B machine stop (a full disk, Docker down): the failed checks run again.
        if (local && pr.state === 'OPEN' && !c.waiting) answerGateB(c, pr);
        const problems = ciProblems(pr, cfg.requiredChecks, cfg.base, local);
        if (
          auto &&
          pr.state === 'OPEN' &&
          c.stage === 'merge' &&
          problems.length &&
          !c.waiting &&
          !c.paused &&
          c.ciSent !== ciKey(pr, problems)
        )
          await handleRed(c, pr, problems, local);
        // Closed without merging: the card stops until the owner says what to do (src/sync.ts).
        if (await prClosed(c, pr)) {
          save();
          continue;
        }
        if (pr.state === 'MERGED') {
          move(c, 'done');
          record('you', `Merged PR #${String(c.pr)}.`, { card: c.number, kind: 'decision' });
          c.doneAt = Date.now();
          if (pr.head) c.mergedHead = pr.head;
          await tidy(c, 'merged');
          emit(c.number, { kind: 'stop', text: `merged · PR #${String(c.pr)}` });
        }
        save();
      }
    }
    const open = new Set(snap.issues.map((i) => i.number));
    // A card whose issue was closed without its PR merging pauses (src/sync.ts); reopening it clears the mark.
    if (!snap.truncated)
      for (const c of Object.values(state.cards))
        await issueClosed(c, open, snap.prs.get(c.pr ?? 0)?.state === 'MERGED');
    if (!snap.truncated) await closeSplitParents(Object.values(state.cards), open);
    // Finished cards whose worktree or branch is still here (closed, or a removal that failed): src/cleanup.ts.
    if (!snap.truncated) await tidyAll(Object.values(state.cards), (n) => driving.has(n));
    journeysDue(open);
    await closeDoneEpics(epics, features);
    broadcast({ type: 'board' });
    for (const f of afterTick) f();
    if (!auto) return;
    // Carry on every card that is mid-way; the agent queues keep it to one card per agent.
    for (const c of Object.values(state.cards))
      if (STAGES[c.stage] && !c.waiting && !c.paused && !driving.has(c.number)) void drive(c.number);
    takeNext();
  } catch (e) {
    console.error('tick:', errText(e));
  } finally {
    ticking = false;
    if (again) {
      again = false;
      void tick();
    }
  }
}
