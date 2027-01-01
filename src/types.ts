// The records the factory reads and keeps, shared by every module.
import type { GateConfig, GateRun } from './gate.js';
import type { ConflictRule } from './conflicts.js';
import type { EffortLevel, PermissionMode, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Finding } from './speclog.js';
import type { CheckEntry } from './checks.js';
import type { DevServer } from './devstack.js';
import type { HandoffWorkflow, WorkflowResult } from './handoffs.js';
import type { Deploy, DeployConfig } from './deploy.js';
import type { Watch } from './watch.js';
import type { LocalCi } from './localci.js';
import type { LocalCiRun } from './localcirun.js';
import type { PrBodyNotes } from './prbody.js';
import type { Lane, Lanes } from './lanes.js';
export interface LineStop {
  at: number;
  watchId: string;
  deployId: string;
  target: string;
  targetName: string;
  env: string;
  sha: string;
  text: string;
  issue: number | null;
}

// ---------- types ----------
/** factory.json, with the defaults filled in. */
/** A command of the owner's, such as a Terraform plan: it may ask for a code, so it runs in their terminal. */
export interface OwnerCommand {
  name: string;
  run: string;
  about?: string;
  /** The yes/no question asked before it runs; unset runs it at once. */
  confirm?: string;
}
export interface Config {
  repo: string;
  base: string;
  /** Runs in each new worktree: a command, or a list of checks, some scoped to paths (src/checks.ts). */
  setup: string | CheckEntry[];
  /** Commands that must all pass; an entry with `paths` runs only when the change touches them (src/checks.ts). */
  verify: CheckEntry[];
  /** A command the Verifier starts, or a stack the factory runs for it (src/devstack.ts). */
  devServer: DevServer;
  /** Check names that must pass on a handed-over PR (default: every check). */
  requiredChecks?: string[];
  /** OPS-06: a GitHub Project the board is mirrored to, one way (src/projects.ts). */
  project?: unknown;
  /** OPS-04: the release watcher's windows and sources (src/watch.ts). */
  watch?: unknown;
  /** What runs on the branch before the PR is handed over (src/workflows.ts). */
  handoff?: { workflows?: HandoffWorkflow[]; ci?: string };
  /** Commands the owner runs from the terminal board's : list, in that terminal (src/tui.ts); never by an agent. */
  commands?: OwnerCommand[];
  /** Local CI (src/localci.ts): the factory runs this command for each handed-over PR's head instead of waiting on Actions. */
  localCi?: LocalCi;
  /** Gate A (src/gate.ts, ADR 0009): checks the factory runs itself between Build and Review. Unset: Build goes straight to Review. */
  gate?: GateConfig;
  /** Rules that settle conflicts in some files when the base is merged in (src/conflicts.ts); any other conflict is the Builder's. */
  conflicts?: ConflictRule[];
  /** Hold a card before Build while a card in flight changes a file its code map names (src/hold.ts). Default off. */
  holdSharedFiles?: boolean;
  /** A card's branch: placeholders {type} {code} {slug} {n} {change} (src/naming.ts). Default `feature/{change}`. */
  branch?: string;
  inboxLabel: string;
  /** Bugs at this priority or higher (`P1`) go ahead of stories in the Inbox, other bugs after them (src/rating.ts
   * `pickGroup`). Empty or unset: the Inbox is P0 to P3 whatever the type. */
  bugsAhead?: '' | 'P0' | 'P1' | 'P2' | 'P3';
  permissionMode: PermissionMode;
  maxFixRounds: number;
  dailyBudgetUsd: number | null;
  /** The most one card may spend, all its agents and fix rounds together. Null: no cap. */
  cardBudgetUsd: number | null;
  highImpact: string;
  port: number;
  /** Environment variable names agents get on top of the factory's allowlist (src/limits.ts), e.g. a test database URL. */
  agentEnv: string[];
  /** GitHub logins whose comments may answer a stop. Default: the repo's owner. */
  owners: string[];
  /** Each agent's model and effort, where they differ from agents/<name>.md, and how many cards it works on at once
   * (`limit`, default 1). The board's Settings → Crew. */
  crew?: Partial<Record<AgentName, { model?: string; effort?: EffortLevel; limit?: number }>>;
  /** Phone pushes (OPS-01, src/notify.ts): an ntfy topic URL (FACTORY_NTFY_URL wins) and the board's URL for a phone. */
  notify?: { ntfy?: string; boardUrl?: string };
  /** Deploy targets (OPS-02, src/deploy.ts): checked when read; every deploy waits for the owner's click. */
  deploy?: DeployConfig;
  /** A live run (EVD-05): the journey against real providers, started only by the owner, within `maxUsd`. */
  live?: { devServer: DevServer; maxUsd: number; env?: string[] };
  /** Where evidence goes besides evidence.json (src/publish.ts): `board` (default), `pr`. */
  evidence?: {
    publish?: string[];
    artifact?: string;
    faults?: string[];
    /** Committed screenshot baselines to show before / after when a PR changes them (src/baselines.ts). */
    baselines?: { paths: string[]; exclude?: string[]; max?: number };
    /** The `s3` publisher's bucket and link (ADR 0007). */
    s3?: { bucket: string; baseUrl: string; prefix?: string; profile?: string; region?: string };
  };
  /** Images in git and where design frames live (ADR 0008, src/media.ts). */
  media?: { maxKb?: number; allow?: string[]; store?: 'none' | 's3' };
  /** The Reviewer's lenses: shipped ones to leave out, by id, and the repo's own (src/lenses.ts). */
  review?: { off?: string[]; add?: { name: string; file: string }[] };
  /** Paths whose changes skip Review and Verify (`light`) or Verify only (`noVerify`); unset: the factory's (src/lanes.ts). */
  lanes?: Lanes;
  /** The API, data and infrastructure paths whose changes are checked against AWS guidance; unset or empty: off (src/lenses.ts). */
  awsGuidance?: { paths?: string[] };
  /** Standing rules every build follows and its PR reports on (Saolora's visual check, its localisation rule). */
  persistentFacts?: string[];
  /** The most tasks a spec may have before the Builder sends it back for slicing (default 12). */
  maxTasks?: number;
  /** About how many changed lines outside tests one PR may hold before the Planner slices it (default 400). An epic's page can raise it. */
  sliceLines?: number;
  /** The most cards in flight (plan to merge, waiting ones too) before Auto takes another from the Inbox. Null: no cap. */
  maxInFlight?: number | null;
  /** What the Planner reads as the repo's truth, highest precedence first (src/context.ts). Unset: the defaults. */
  context?: { path: string; for?: string; archive?: boolean }[];
  /** Where the product docs live, from the repo root (defaults under docs/product/). */
  prd?: string;
  design?: string;
  experience?: string;
  architecture?: string;
}
/** An open issue as `gh issue list --json` gives it. */
export interface GhIssue {
  number: number;
  title: string;
  url: string;
  labels: { name: string }[];
  body: string | null;
  author?: { login: string } | null;
}
/** An issue as the board sees it: its code split off its title, its priority and dependencies read. */
export interface Item {
  number: number;
  title: string;
  code: string;
  url: string;
  body?: string;
  labels: string[];
  priority: string;
  waitsFor?: number[];
  dependsOn?: number[];
  /** Opened by an owner, or given `inboxLabel` by one: only these can reach the Inbox and an agent. */
  trusted?: boolean;
  /** An owner changed the story's plan mid-flight: the `Spec changed:` line, while the issue has `factory:change`. */
  specChanged?: string;
}
export interface Story {
  number: number;
  code: string;
  title: string;
  closed: boolean;
}
/** A feature: stories that only make sense together, one journey a person takes across them (an issue labelled `feature`). */
export interface Feature {
  number: number;
  title: string;
  url: string;
  /** The journey the stories make together, from the issue's `Journey:` line. */
  journey: string;
  /** Its stories, from the issue's `Stories: #n, #m` line, in that order. */
  stories: number[];
}
export interface Epic {
  number: number;
  title: string;
  code: string;
  url: string;
  body: string;
  stories: Story[];
}
export interface Question {
  type?: string;
  /** A `design` question: the epic's planning step that should have settled it. */
  step?: 'ux' | 'architecture';
  text: string;
  options?: string[];
  recommended?: number;
}
export interface Waiting {
  title: string;
  kind: 'questions' | 'approve' | 'budget' | 'split' | 'design' | 'change' | 'journey' | 'pr-closed';
  /** A `design` stop: the epic it went back to, and the command that resumes the epic's planning there. */
  epic?: { number: number; slug: string; step: string };
  from: AgentName | undefined;
  questions: Question[];
  at: string;
  /** The questions as the stop's comment lists them. */
  lines?: string[];
  /** Comments from people not in `owners` that were seen and ignored (createdAt + login), so each is logged once. */
  ignored?: string[];
}
export type Stage =
  'plan' | 'build' | 'gate' | 'review' | 'verify' | 'handoff' | 'merge' | 'done' | 'split' | 'journey';
/** A feature's journey run (src/journey.ts): the card is the feature issue, and it never builds anything. */
export interface Journey {
  feature: number;
  journey: string;
  stories: number[];
  /** How many times the journey has run. */
  runs: number;
  /** The failing cases of the last run, while the owner decides what to do with them. */
  failing?: { id: string; kind?: string; text: string; proof?: string }[];
  /** The fix cards opened, by case id: once every one is merged, the journey runs again. */
  fixes?: Record<string, number>;
  /** The fix cards the last rerun already waited for, so a set of fixes reruns the journey once. */
  reranFor?: number[];
  /** Case ids the owner accepted as they are. */
  accepted?: string[];
  /** The journey run a live run was made for, so each journey run gets at most one live run (EVD-05). */
  liveFor?: number;
  /** The last live run: when it ended, how, and what its session cost. */
  live?: { at: string; status: string; cost: number; summary: string };
}
/** One slice of a split the Planner proposes: a story of its own, in the order they build. */
export interface Slice {
  title: string;
  value: string;
  criteria: string[];
  /** The slices it needs first, by their place in the list (0 is the first). */
  after?: number[];
}
export interface Check {
  name: string;
  status: string;
  url: string;
}
/** One record per card the factory took, saved in .factory/state.json. */
export interface Card {
  number: number;
  title: string;
  code: string;
  url: string;
  change: string;
  spec?: string;
  branch: string;
  worktree: string;
  stage: Stage;
  sessions: Partial<Record<AgentName, string>>;
  /** One entry per agent session: its stage, when it ran, and what it cost (tokens: input, output and cache). */
  timeline: {
    stage: Stage;
    agent: AgentName;
    start: number;
    end: number;
    cost?: number;
    tokens?: number;
    /** The model and effort the session ran on, for the cost estimate of a settings change. */
    model?: string;
    effort?: string;
  }[];
  /** A review or fix round under way: written to the spec's Review log when the Builder's fix ends (src/history.ts). */
  openRound?: OpenRound;
  /** The latest running total each agent session reported (the SDK's total is cumulative), so each dollar counts once. */
  costSeen?: Record<string, number>;
  fixRounds: number;
  cost: number;
  queuedFor?: AgentName | null;
  lastAgent?: AgentName;
  /** The agent working on the card right now, saved so a restart resumes its session instead of starting over. */
  running?: AgentName | null;
  waiting?: Waiting | null;
  answer?: string | null;
  approved?: boolean;
  /** The Planner's split, while it waits for the owner, and the issues made from it (in the slices' order). */
  slices?: Slice[];
  sliceIssues?: number[];
  sliceCodes?: string[];
  paused?: boolean;
  /** When its issue was closed on GitHub while the card was in flight (not merged): the card is paused until it reopens. */
  closedAt?: number;
  /** When the card stopped on an error, so its GitHub comment is posted once per error. */
  errorAt?: number;
  /** A rollback took it out of its target's last environment (the `rolled-back` label). */
  rolledBack?: boolean;
  /** The last plan change (`Spec changed:` line) this card stopped for, so it stops once per change. */
  changeSeen?: string;
  /** The plan changed after the branch had a PR: the next build brings that work to the new spec. */
  rebuild?: boolean;
  /** The Builder sent the spec back (too big, or wrong): what the Planner is told, and how often it happened. */
  respec?: string;
  respecs?: number;
  /** After a CI fix: the head before it, so the Reviewer reviews only the commits since. */
  reviewFrom?: string;
  /** With `reviewFrom` after a review's blockers: the blockers those commits fix, so the next review checks them alone. */
  reviewFixes?: string[];
  /** The head the last passing Verify proved, so a CI-only fix re-verifies only what changed since (#235). */
  verifiedHead?: string;
  /** Set by a CI fix: the next Verify re-runs only the cases the commits since this head could touch. */
  reverifyFrom?: string;
  /** The evidence page's link in the evidence artifact, once the owner published it (EVD-03). */
  evidenceUrl?: string;
  /** The newest uploaded run of the evidence report, with the `s3` publisher (ADR 0007). */
  evidenceReport?: string;
  /** Where the card shipped (OPS-03): one entry per environment a deploy reached, the target's last one marked `last`. */
  shipped?: Shipped[];
  /** Set on a feature's journey card only. */
  journey?: Journey;
  /** The PR head and problems last sent back to the Builder (src/cifix.ts), so one failing head starts one round. */
  ciSent?: string;
  /** The head whose CI was already run once more (Actions re-run), so a refused or flaky run retries only once (#234). */
  ciRetried?: string;
  /** The head whose local CI failed because of the machine (a full disk, Docker down): stopped for the owner, whose
   * answer runs the failed checks again (src/cired.ts answerGateB). */
  ciMachine?: string;
  /** The hand-off workflows run for this card, the last run of each. */
  handoffRuns?: WorkflowResult[];
  /** The dev stack failed to start: a "retry" answer starts it again instead of going to the Builder. */
  stackFailed?: boolean;
  /** Scoped setup commands already run in this card's worktree. */
  setupRan?: string[];
  error?: string | null;
  impact?: string;
  summary?: string;
  pr?: number;
  review?: string;
  /** The last review's lenses and what each raised (src/lenses.ts lensCounts), for the board's Review step. */
  lenses?: { name: string; findings: number; blockers: number }[];
  verified?: string;
  /** The lane its change took when it last reached Review (src/lanes.ts); unset for the full way. */
  lane?: Exclude<Lane, 'full'>;
  evidence?: string;
  diff?: { added: number; removed: number; files: number };
  checks?: Check[];
  /** The Builder's checked notes for the PR description, and the checks the body's table last showed (head and results). */
  prBody?: PrBodyNotes;
  /** How the Builder said the change follows each repo rule, kept to rewrite the PR description at hand-off. */
  ruleNotes?: { rule: string; how: string }[];
  checksShown?: string;
  ci?: 'failing' | 'passing' | 'pending';
  /** The PR conflicts with the base branch (GitHub's mergeable state). */
  conflicting?: boolean;
  /** Gate A's latest run on this card (src/gate.ts): its head, each check's result and the lines the Builder was sent. */
  gate?: GateRun;
  /** How many times in a row Gate A sent the card back; back to 0 when it passes. */
  gateRounds?: number;
  /** The Builder started on this card (so cards that share its files wait for it: `holdSharedFiles`). */
  buildStarted?: boolean;
  /** The cards in flight it waits for before Build, because they change the same files. */
  heldBy?: number[];
  doneAt?: number;
  /** The merged PR's head, so its local branch can be deleted after a squash merge (src/cleanup.ts). */
  mergedHead?: string;
  /** A finished card's worktree and branch: removed (`cleared`), or the last thing said about keeping them. */
  leftovers?: { cleared?: boolean; note?: string };
}
export interface State {
  /** The file's schema version; see MIGRATIONS in state.ts. */
  version?: number;
  cards: Record<number, Card>;
  order: number[];
  spend: Record<string, number>;
  auto?: boolean;
  /** The next deferred-work id the factory gives out (DW-<n>), so two branches never get the same one. */
  deferredNext?: number;
  /** The phone pushes already sent (src/push.ts), newest last. */
  pushed?: string[];
  /** Deploys, newest first (src/deployer.ts), and what each environment runs: "target/env" -> its last good deploy. */
  deploys?: Deploy[];
  /** OPS-06: the Project item of each card, and the values last written to it. */
  mirror?: { items: Record<string, string>; done: Record<string, string> };
  envs?: Record<string, { sha: string; at: number; deployId: string }>;
  /** OPS-04: each good deploy's watch runs, one per window (src/watcher.ts), newest first. */
  watches?: Watch[];
  /** OPS-12: a watch finding past `watch.stopAt` stopped the line: Auto takes no new card until the owner decides. */
  lineStop?: LineStop | null;
  /** Inbox issues triage has rated (or tried to): Auto triages only issues not in this list. */
  triaged?: number[];
  /** Local CI runs by head SHA (src/localcirun.ts), so a head runs once. */
  localCi?: Record<string, LocalCiRun>;
}
export interface Shipped {
  target: string;
  targetName: string;
  env: string;
  /** The target's last environment (production): the card is live for its users. */
  last: boolean;
  sha: string;
  at: number;
  deployId: string;
  runUrl?: string;
}
export interface OpenRound {
  reviewers: 'solo' | string[];
  findings: Finding[];
}
/** The structured answer every agent gives at the end of a stage (see ANSWER). */
export interface Answer {
  status: string;
  summary: string;
  impact?: 'high' | 'medium' | 'low';
  impactReason?: string;
  pr?: number;
  evidence?: string;
  items?: string[];
  cases?: unknown[];
  found?: string[];
  ran?: string[];
  excerpts?: unknown[];
  /** The Verifier's diagrams (EVD-06) and the review findings still open, which stop the cases they name passing. */
  diagrams?: unknown[];
  /** Why there is no diagram (one line); the Verifier gives it when it skips one. */
  noDiagram?: string;
  openFindings?: { text: string; where?: string; cases?: string[] }[];
  /** The Reviewer's lenses (`solo`, or their names) and its findings, sorted into buckets. */
  reviewers?: string[];
  findings?: { bucket: string; text: string; where?: string; settle?: string; lens?: string }[];
  /** The Builder: how the change follows each repo rule (factory.json `persistentFacts`). */
  rules?: { rule: string; how: string }[];
  /** The Builder's notes for the PR description, as it gave them (src/prbody.ts `cleanPrBody` checks them). */
  prBody?: unknown;
  /** The Builder's fix: the items it did not fix, by id, and why. */
  rejected?: { id: string; why: string }[];
  questions?: Question[];
  slices?: Slice[];
  /** The Planner's triage: one row per issue. */
  triage?: { number: number; priority: string; size: string; type: string; why: string }[];
}
/** One line of a card's log, .factory/log/<n>.jsonl. */
export interface LogEvent {
  at?: number;
  kind: 'start' | 'user' | 'text' | 'tool' | 'progress' | 'result' | 'stop' | 'error';
  text: string;
  agent?: AgentName;
  about?: string;
  detail?: string;
  sub?: boolean;
}
export interface AgentDef {
  model: string;
  effort: EffortLevel;
  /** How many cards it works on at once (src/concurrency.ts). */
  limit: number;
  /** What agents/<name>.md sets; `model`, `effort` and `limit` are these with factory.json's `crew` choices on top. */
  defaults: { model: string; effort: EffortLevel; limit: number };
  tools: string[];
  skills: string[];
  mcp: string[];
  prompt: string;
  /** `access: read-only`: no editing tools, no commits or pushes, no changes to the PR or issue (src/limits.ts). */
  readOnly: boolean;
}
export interface Inbox extends AsyncIterable<SDKUserMessage> {
  push(text: string): void;
  end(): void;
}
/** A running agent session on a card. */
export interface Run {
  agent: AgentName;
  input: Inbox;
  started: number;
  keep: boolean;
  last: string;
  q?: Query;
  /** Dollars and tokens this session spent so far. */
  cost: number;
  tokens: number;
  /** Stopped by a budget: the card's cap or the day's. */
  budget?: 'card' | 'day' | 'live';
}
/** A failed `gh` or `git` call carries what the command said on stderr. */
export const errText = (e: unknown): string =>
  e instanceof Error ? (e as Error & { stderr?: string }).stderr || e.message : String(e);

export const CREW = ['planner', 'builder', 'reviewer', 'verifier'] as const;
export type AgentName = (typeof CREW)[number];
export const isAgent = (x: unknown): x is AgentName => CREW.includes(x as AgentName);
