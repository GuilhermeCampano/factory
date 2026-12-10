// A journey run (EVD-04): once every story of a feature is merged, the Verifier walks the whole journey on the base
// branch, including the cases each story's own run could not prove, and the factory publishes one evidence page.
// A failing case is a stop: the owner opens a fix card for it or accepts it. Once the fix cards merge, the journey
// runs again. Pure: the pipeline and the loop call it, and the tests import it without a repo.

export interface JourneyCase {
  id: string;
  kind?: string;
  text: string;
  check?: string;
  result?: string;
  proof?: string;
}
/** One story of the feature as the journey run sees it: its spec and what its own verify run left unproved. */
export interface StoryProof {
  number: number;
  code: string;
  title: string;
  spec: string;
  unproved: JourneyCase[];
}
export interface FeatureInfo {
  number: number;
  title: string;
  journey: string;
  stories: number[];
}

/** The options of each failing case's question, in order: the first is recommended. */
export const OPTIONS = ['open a fix card for it', 'accept it as it is'] as const;
export const FIX = 0;
export const ACCEPT = 1;

/** Whether every story of the feature is merged. `closed` says it of one story. A feature with no stories never is. */
export const allMerged = (f: { stories: number[] }, closed: (n: number) => boolean) =>
  f.stories.length > 0 && f.stories.every(closed);

/** The cases a story's own run did not prove: manual ones, and any that did not pass. */
export const unproved = (cases: JourneyCase[] = []) => cases.filter((x) => x.result !== 'pass');

/** The cases of a journey run that failed (manual ones are the owner's to check and never fail it). */
export const failing = (cases: JourneyCase[] = []) => cases.filter((x) => x.result === 'fail');

const line = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The Verifier's message for a journey run. */
export function journeyPrompt(o: {
  repo: string;
  base: string;
  feature: FeatureInfo;
  stories: StoryProof[];
  checks: string;
  folder: string;
  run: number;
}): string {
  const stories = o.stories.map((s) => {
    const left = s.unproved.length
      ? `\n  Left unproved by its own run:\n${s.unproved.map((x) => `  - ${x.id} (${x.result ?? 'not run'}): ${line(x.text)}`).join('\n')}`
      : '';
    return `- #${String(s.number)} ${s.code ? `${s.code} ` : ''}${s.title}: spec \`${s.spec}\`${left}`;
  });
  return [
    `Repo ${o.repo}. Feature #${String(o.feature.number)} ${o.feature.title}. Job: journey (run ${String(o.run)}).`,
    `Every story of the feature is merged. Your working directory is the base branch ${o.base} as it stands now, not a PR.`,
    `Journey: ${o.feature.journey || '(the feature issue has no Journey line: take it from the stories, in order)'}`,
    `Stories, in the journey's order:\n${stories.join('\n')}`,
    `Verify commands:\n${o.checks}`,
    `Evidence folder: ${o.folder}`,
  ].join('\n\n');
}

/** The note under the questions: what each answer does. */
export const JOURNEY_NOTE =
  'A fix card is a new issue in the Inbox; once every fix card is merged, the journey runs again. Reply `rerun` to run the journey again now instead.';

/** One question per failing case: open a fix card (recommended) or accept it. The last one carries the note. */
export function journeyQuestions(cases: JourneyCase[]) {
  return cases.map((x, k) => ({
    text: `${x.id}${x.kind ? ` (${x.kind})` : ''}: ${line(x.text)}${x.proof ? `\n\nWhat the run saw: ${line(x.proof)}` : ''}${k === cases.length - 1 ? `\n\n${JOURNEY_NOTE}` : ''}`,
    options: [...OPTIONS],
    recommended: FIX,
  }));
}

/**
 * The owner's answer to a failed journey: `rerun`, or the option picked for each of `n` failing cases. `all
 * recommended` or `approve` picks the first option everywhere; `1a 2b` picks per case, and a bare `a` or `b` answers
 * a single case. A case the answer leaves out takes the recommended option. Null when the answer names no choice.
 */
export function choices(text: string, n: number): 'rerun' | number[] | null {
  if (/^\s*(rerun|retry|run (it )?again)\b/i.test(text)) return 'rerun';
  if (/^\s*(all recommended|approve)\b/i.test(text)) return Array<number>(n).fill(FIX);
  const picks = Array<number>(n).fill(FIX);
  let any = false;
  for (const m of text.matchAll(/\b(\d+)\s*([ab])\b/gi)) {
    const k = Number(m[1]) - 1;
    if (k < 0 || k >= n) continue;
    picks[k] = (m[2] ?? 'a').toLowerCase() === 'b' ? ACCEPT : FIX;
    any = true;
  }
  if (!any && n === 1) {
    const bare = /^\s*\(?([ab])\)?(\s|$|[.,])/i.exec(text);
    if (bare) return [(bare[1] ?? 'a').toLowerCase() === 'b' ? ACCEPT : FIX];
  }
  return any ? picks : null;
}

/** The issue a fix card opens: what failed on the journey, and where the proof is. */
export function fixIssue(f: { number: number; title: string }, x: JourneyCase, run: number) {
  const what = line(x.text);
  const title = `Fix: ${what.length > 70 ? `${what.slice(0, 67).trimEnd()}...` : what}`;
  const body = [
    `The journey run of feature #${String(f.number)} (${f.title}, run ${String(run)}) failed case ${x.id}${x.kind ? `, a ${x.kind} case` : ''}.`,
    `## What failed\n${what}`,
    ...(x.proof ? [`## What the run saw\n${x.proof.trim()}`] : []),
    `## Acceptance criteria\n- Given the journey of feature #${String(f.number)}, when ${x.id} runs again, then it passes`,
    `Feature: #${String(f.number)}`,
  ];
  return { title, body: body.join('\n\n') };
}

/** What a live run tells the Verifier on top of the journey: real providers, one pass, the cap. */
export const liveNote = (maxUsd: number) =>
  `Live run: the dev stack below runs on real providers, so every request can cost money. Run each journey case once, in order: no repeats, no load, no test suites (they ran already). Answer as soon as the journey is done. This session stops at $${maxUsd.toFixed(2)}.`;

/**
 * Why a live run may not start now, or null when it may. Only the owner starts one, for a feature's journey that has
 * run and is settled (in Done), with `live` in factory.json, once per journey run.
 */
export function liveRefusal(o: {
  journey?: { runs: number; liveFor?: number } | undefined;
  stage: string;
  configured: boolean;
  busy: boolean;
}): string | null {
  if (!o.journey) return 'Only a feature’s journey card has a live run.';
  if (!o.configured) return 'No live run is set up: add `live` (devServer and maxUsd) to factory.json.';
  if (o.busy) return 'An agent is working on this card: wait for it to finish.';
  if (o.stage !== 'done' || o.journey.runs < 1) return 'The journey runs first: a live run follows a settled journey.';
  if (o.journey.liveFor === o.journey.runs)
    return 'This journey run already had its live run. It gets another once the journey runs again.';
  return null;
}
