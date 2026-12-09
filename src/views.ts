// What the page reads: the board, a card and its spec's tasks and QA matrix.
import fs from 'node:fs';
import path from 'node:path';
import { CREW, type Card, type Item, type Stage } from './types.js';
import { ROOT, cfg } from './config.js';
import { agents, busy, readEvidence, waiting } from './crew.js';
import { auto, live, state, today } from './state.js';
import { epics, issues } from './github.js';
import { inboxCards } from './loop.js';
import { nextAllowed } from './snapshot.js';
import { readFrontmatter } from './format.js';
import { specPath } from './pipeline.js';

// ---------- what the page reads ----------
export const COLUMNS = ['Inbox', 'Plan', 'Build', 'Review', 'Verify', 'Merge', 'Done'];
export const COLUMN: Record<Stage, string> = {
  plan: 'Plan',
  build: 'Build',
  review: 'Review',
  verify: 'Verify',
  handoff: 'Merge',
  merge: 'Merge',
  done: 'Done',
};

// The planner's spec: "## Tasks" and "## QA matrix" are checklists; "## Why" is the summary.
// The spec on the card's branch; once merged and its worktree is gone, the copy kept in the repo.
export function readSpec(c: Card): string {
  const f = [path.join(c.worktree, specPath(c)), path.join(ROOT, specPath(c))].find((x) => fs.existsSync(x));
  return f ? fs.readFileSync(f, 'utf8') : '';
}

export interface Task {
  text: string;
  done: boolean;
}
export interface QaCase {
  id: string;
  text: string;
  check: string;
  done: boolean;
}
export function readTasks(c: Card): { tasks: Task[]; qa: QaCase[] } {
  const out: { tasks: Task[]; qa: QaCase[] } = { tasks: [], qa: [] };
  let section = '';
  for (const line of readSpec(c).split('\n')) {
    if (/^#+\s/.test(line)) section = /^#+\s*QA matrix/i.test(line) ? 'qa' : /^#+\s*Tasks/i.test(line) ? 'tasks' : '';
    const m = section && line.match(/^\s*- \[([ xX])\]\s+(.*)$/);
    if (!m) continue;
    const done = m[1] !== ' ';
    if (section === 'tasks') {
      out.tasks.push({ text: m[2] ?? '', done });
      continue;
    }
    const q = (m[2] ?? '').match(/^([A-Z]\d+)\s+(.*?)(?:\s*\(check:\s*([^)]+)\))?$/);
    out.qa.push({ id: q?.[1] ?? '', text: q ? (q[2] ?? '') : (m[2] ?? ''), check: q?.[3] || '', done });
  }
  return out;
}

export function readProposal(c: Card): string {
  const why = readSpec(c).match(/^##\s*Why\s*\n+([\s\S]*?)(?:\n##\s|$)/m);
  return why ? (why[1]?.trim().split('\n\n')[0] ?? '') : '';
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
    waitsFor: c ? [] : i.waitsFor || [],
    column: c ? COLUMN[c.stage] || 'Plan' : 'Inbox',
    stage: c?.stage || null,
    agent: run?.agent || c?.queuedFor || null,
    working: !!run,
    queued: !run && !!c?.queuedFor,
    last: run?.last || '',
    waiting: c?.waiting || null,
    paused: !!c?.paused,
    error: c?.error || null,
    progress: t && t.tasks.length ? { done: t.tasks.filter((x) => x.done).length, total: t.tasks.length } : null,
    pr: c?.pr || null,
    ci: c?.ci || null,
    checks: c?.checks || [],
    impact: c?.impact || null,
    cost: c?.cost || 0,
    fixRounds: c?.fixRounds || 0,
    doneAt: c?.doneAt || 0,
    reviews: c?.timeline.filter((x) => x.agent === 'reviewer').length || 0,
  };
}

export function boardView() {
  const cards = [...inboxCards(), ...issues.filter((i) => state.cards[i.number])].map(summary);
  const oldDone = cards
    .filter((c) => c.column === 'Done')
    .sort((a, b) => b.doneAt - a.doneAt)
    .slice(10);
  return {
    repo: cfg.repo,
    auto,
    spentToday: state.spend[today()] || 0,
    budget: cfg.dailyBudgetUsd,
    // GitHub asked the loop to slow down: when it reads again (null: it reads every tick).
    githubWaitsUntil: nextAllowed > Date.now() ? nextAllowed : null,
    columns: COLUMNS,
    crew: CREW.map((name) => {
      const n = busy[name];
      return {
        name,
        model: agents[name].model,
        effort: agents[name].effort,
        card: n ?? null,
        title: n != null ? state.cards[n]?.title : null,
        doing: n != null ? live.get(n)?.last || '' : '',
        queue: waiting[name].length,
      };
    }),
    cards: cards.filter((c) => !oldDone.includes(c)),
    epics: epics.map((d) => ({
      ...d,
      body: undefined,
      stories: d.stories.map((x) => {
        const card = cards.find((k) => k.number === x.number);
        return {
          ...x,
          column: card?.column || (x.closed ? 'Closed' : 'Inbox'),
          waitsFor: card?.waitsFor || [],
          dependsOn: issues.find((i) => i.number === x.number)?.dependsOn || [],
        };
      }),
    })),
  };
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
  const about = {
    body: i.body || '',
    epic: epic ? { number: epic.number, title: epic.title, code: epic.code } : null,
    waitsForTitles: Object.fromEntries(
      (i.waitsFor || []).map((d) => [d, issues.find((x) => x.number === d)?.title || '']),
    ),
  };
  if (!c) return { ...summary(i), ...about, tasks: [], qa: [], timeline: [] };
  const session = c.lastAgent && c.sessions[c.lastAgent];
  return {
    ...summary(i),
    ...readTasks(c),
    change: c.change,
    spec: specPath(c),
    branch: c.branch,
    proposal: readProposal(c) || c.summary || '',
    timeline: c.timeline,
    evidence: c.evidence || '',
    evidencePage: !!readEvidence(n),
    review: c.review || '',
    verified: c.verified || '',
    lastAgent: c.lastAgent || null,
    ...about,
    specText: readSpec(c),
    specMeta: readFrontmatter(readSpec(c)).data,
    diff: c.diff || null,
    resume: session ? `cd "${c.worktree}" && claude --resume ${session}` : null,
  };
}
