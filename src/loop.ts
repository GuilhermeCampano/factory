// The loop: the Inbox order, and the tick that reads GitHub, releases answered stops and starts cards.
import { errText, type Item, type Waiting } from './types.js';
import { STAGES, drive, driving, inMainCheckout } from './pipeline.js';
import { answerStop } from './stops.js';
import { auto, broadcast, emit, overBudget, save, state } from './state.js';
import { busy } from './crew.js';
import { cfg, sh } from './config.js';
import { gh, isEpic, issues, refreshIssues, repo } from './github.js';

// ---------- the loop ----------
export function inboxCards() {
  const rank = (i: Item) => {
    const k = state.order.indexOf(i.number);
    return k < 0 ? 1e6 : k;
  };
  return issues
    .filter((i) => !state.cards[i.number] && !isEpic(i) && (!cfg.inboxLabel || i.labels.includes(cfg.inboxLabel)))
    .sort((a, b) => rank(a) - rank(b) || (a.priority || 'P9').localeCompare(b.priority || 'P9') || a.number - b.number);
}

/** A comment as `gh issue view --json comments` gives it. */
export interface GhComment {
  body: string;
  createdAt: string;
  author?: { login: string } | null;
}
export const isOwner = (login: string | undefined) =>
  !!login && cfg.owners.some((o) => o.toLowerCase() === login.toLowerCase());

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

export let ticking = false;
export async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await refreshIssues();
    for (const c of Object.values(state.cards)) {
      // An owner reply posted on GitHub releases a stop. Anyone else's reply is logged once and ignored.
      if (c.waiting) {
        const { comments } = JSON.parse(await gh('issue', 'view', String(c.number), ...repo, '--json', 'comments')) as {
          comments: GhComment[];
        };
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
      if (c.pr && c.stage !== 'done') {
        const pr = JSON.parse(
          await gh(
            'pr',
            'view',
            String(c.pr),
            ...repo,
            '--json',
            'state,statusCheckRollup,additions,deletions,changedFiles',
          ),
        ) as {
          state: string;
          additions?: number;
          deletions?: number;
          changedFiles?: number;
          statusCheckRollup?: {
            name?: string;
            context?: string;
            conclusion?: string;
            state?: string;
            detailsUrl?: string;
            targetUrl?: string;
          }[];
        };
        c.diff = { added: pr.additions || 0, removed: pr.deletions || 0, files: pr.changedFiles || 0 };
        c.checks = (pr.statusCheckRollup || []).map((k) => ({
          name: k.name || k.context || 'check',
          status: (k.conclusion || k.state || '').toLowerCase() || 'pending',
          url: k.detailsUrl || k.targetUrl || '',
        }));
        const statuses = (c.checks ?? []).map((k) => k.status.toUpperCase());
        c.ci = statuses.some((k) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT'].includes(k))
          ? 'failing'
          : statuses.every((k) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(k))
            ? 'passing'
            : 'pending';
        if (pr.state === 'MERGED') {
          c.stage = 'done';
          c.doneAt = Date.now();
          await inMainCheckout(() => sh('git', ['worktree', 'remove', '--force', c.worktree]).catch(() => ''));
          emit(c.number, { kind: 'stop', text: `merged · PR #${c.pr}` });
        }
        save();
      }
    }
    broadcast({ type: 'board' });
    if (!auto) return;
    // Carry on every card that is mid-way; the agent queues keep it to one card per agent.
    for (const c of Object.values(state.cards))
      if (STAGES[c.stage] && !c.waiting && !c.paused && !driving.has(c.number)) void drive(c.number);
    // Take a new card when the planner is free and no card waits for it.
    const plannerFree =
      busy.planner === undefined &&
      !Object.values(state.cards).some((c) => c.stage === 'plan' && driving.has(c.number));
    if (plannerFree && !overBudget()) {
      const next = inboxCards().find((i) => !i.waitsFor?.length);
      if (next) void drive(next.number);
    }
  } catch (e) {
    console.error('tick:', errText(e));
  } finally {
    ticking = false;
  }
}
