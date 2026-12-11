// One GraphQL query per tick reads everything the loop needs: the open issues (with their labels, who labelled
// them and their sub-issues), the comments of each stopped card and the state and checks of each open PR. The
// number of calls stays flat as cards grow (only more than 100 open issues adds a page). A rate-limit answer, or a
// budget about to run out, makes the loop wait without touching any state.
import type { GhIssue } from './types.js';
import { cfg } from './config.js';
import { gh } from './github.js';

export interface GhComment {
  body: string;
  createdAt: string;
  author?: { login: string } | null;
}
export interface GhCheck {
  name?: string;
  context?: string;
  conclusion?: string | null;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
  /** When a check run started (null while queued); a status context has `createdAt` instead. */
  startedAt?: string | null;
  createdAt?: string;
}
export interface GhPr {
  state: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** MERGEABLE, CONFLICTING or UNKNOWN (GitHub is still working it out). */
  mergeable?: string;
  /** The head commit the checks are for. */
  head?: string;
  checks: GhCheck[];
}
export interface SnapshotIssue extends GhIssue {
  /** Who added each label, oldest first (the latest 20 label events). */
  labelled: { label: string; actor: string }[];
  subIssues: { number: number; title: string; state: string }[];
}
export interface Snapshot {
  issues: SnapshotIssue[];
  comments: Map<number, GhComment[]>;
  prs: Map<number, GhPr>;
  rateLimit: { remaining: number; resetAt: string } | null;
  /** The open issues did not fit in the pages read: an issue missing from them may still be open. */
  truncated?: boolean;
}

/** Thrown when GitHub says to slow down; `until` is when to try again. */
export class RateLimited extends Error {
  constructor(public until: number) {
    super(`GitHub rate limit: waiting until ${new Date(until).toISOString()}`);
    this.name = 'RateLimited';
  }
}

const ISSUE = `number title url body author { login }
  labels(first: 50) { nodes { name } }
  timelineItems(itemTypes: [LABELED_EVENT], last: 20) { nodes { ... on LabeledEvent { label { name } actor { login } } } }
  subIssues(first: 100) { nodes { number title state } }`;
const PR = `state additions deletions changedFiles mergeable
  commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: 100) { nodes {
    ... on CheckRun { name conclusion detailsUrl startedAt }
    ... on StatusContext { context state targetUrl createdAt }
  } } } } } }`;

/** The query for one page of issues, plus the comments of `stopped` cards and the `prs` (first page only). */
export function query(stopped: number[], prs: number[], first: boolean): string {
  const extra = first
    ? [
        ...stopped.map(
          (n) =>
            `c${String(n)}: issue(number: ${String(n)}) { comments(last: 100) { nodes { body createdAt author { login } } } }`,
        ),
        ...prs.map((n) => `p${String(n)}: pullRequest(number: ${String(n)}) { ${PR} }`),
      ]
    : [];
  return `query($owner: String!, $name: String!, $after: String) {
  rateLimit { remaining resetAt }
  repository(owner: $owner, name: $name) {
    issues(states: OPEN, first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${ISSUE} } }
    ${extra.join('\n    ')}
  }
}`;
}

interface Page {
  data: {
    rateLimit?: { remaining: number; resetAt: string } | null;
    repository: Record<string, unknown> & {
      issues: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: {
          number: number;
          title: string;
          url: string;
          body: string | null;
          author?: { login: string } | null;
          labels: { nodes: { name: string }[] };
          timelineItems: { nodes: ({ label?: { name: string }; actor?: { login: string } | null } | null)[] };
          subIssues?: { nodes: { number: number; title: string; state: string }[] } | null;
        }[];
      };
    };
  };
}

const LIMITED = /rate limit|submitted too quickly|abuse detection|\bHTTP (403|429)\b/i;
/** Below this many points left, wait for the reset instead of spending the last of them. */
export const RESERVE = 50;

export async function readSnapshot(stopped: number[], prs: number[]): Promise<Snapshot> {
  const [owner = '', name = ''] = cfg.repo.split('/');
  const snap: Snapshot = { issues: [], comments: new Map(), prs: new Map(), rateLimit: null };
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const args = ['api', 'graphql', '-f', `query=${query(stopped, prs, page === 0)}`, '-F', `owner=${owner}`];
    args.push('-F', `name=${name}`);
    if (after) args.push('-F', `after=${after}`);
    let text: string;
    try {
      text = await gh(...args);
    } catch (e) {
      const msg = (e as { stderr?: string }).stderr || (e as Error).message;
      if (LIMITED.test(msg)) {
        strikes++;
        throw new RateLimited(Date.now() + Math.min(15 * 60_000, 60_000 * 2 ** (strikes - 1)));
      }
      throw e;
    }
    const { data } = JSON.parse(text) as Page;
    const repo = data.repository;
    if (data.rateLimit) snap.rateLimit = data.rateLimit;
    for (const i of repo.issues.nodes)
      snap.issues.push({
        number: i.number,
        title: i.title,
        url: i.url,
        body: i.body,
        author: i.author ?? null,
        labels: i.labels.nodes,
        labelled: i.timelineItems.nodes.flatMap((e) =>
          e?.label ? [{ label: e.label.name, actor: e.actor?.login ?? '' }] : [],
        ),
        subIssues: i.subIssues?.nodes ?? [],
      });
    if (page === 0) {
      for (const n of stopped) {
        const c = repo[`c${String(n)}`] as { comments: { nodes: GhComment[] } } | null | undefined;
        if (c) snap.comments.set(n, c.comments.nodes);
      }
      for (const n of prs) {
        const p = repo[`p${String(n)}`] as
          | (Omit<GhPr, 'checks'> & {
              commits: {
                nodes: { commit: { oid?: string; statusCheckRollup: { contexts: { nodes: GhCheck[] } } | null } }[];
              };
            })
          | null
          | undefined;
        if (!p) continue;
        const { commits, ...rest } = p;
        const last = commits.nodes[0]?.commit;
        snap.prs.set(n, { ...rest, head: last?.oid, checks: last?.statusCheckRollup?.contexts.nodes ?? [] });
      }
    }
    if (!repo.issues.pageInfo.hasNextPage) break;
    after = repo.issues.pageInfo.endCursor;
    if (page === 9) snap.truncated = true;
  }
  strikes = 0;
  // Nearly out of points: use this answer, but make the next tick wait for the reset.
  if (snap.rateLimit && snap.rateLimit.remaining < RESERVE) {
    const reset = Date.parse(snap.rateLimit.resetAt);
    if (reset > Date.now()) nextAllowed = reset;
  }
  return snap;
}

// Rate-limit answers in a row: each doubles the wait, from 1 minute up to 15.
let strikes = 0;
/** When the loop may read GitHub again (0: now). */
export let nextAllowed = 0;
export const holdUntil = (t: number) => {
  nextAllowed = t;
};
