// Lanes: a change that touches only paths no Verifier run (or no review either) can say anything about takes a
// shorter way through the pipeline. `light` paths (docs, the factory pin) skip Review and Verify; `noVerify` paths
// (tests, CI, agent config) keep Review and skip Verify. A change that touches anything else takes every stage. The
// lane is judged on the files the branch changes, each time the card reaches Review, so a fix that leaves the lane's
// paths takes the whole way again. Hand-off (`factory validate`, the hand-off workflows) and CI run for every lane.
// factory.json `lanes` replaces either list; an empty list turns that lane off. Pure: the pipeline gives it the files.
import { matches } from './checks.js';

export type Lane = 'full' | 'noVerify' | 'light';
export interface Lanes {
  light?: string[];
  noVerify?: string[];
}

/** What the factory brings when factory.json names no lanes. Agent prompts (CLAUDE.md, .claude/) change what the
 * crew does, so they are reviewed; nothing in them runs in the app, so no Verifier run proves them. */
export const DEFAULT_LANES: Required<Lanes> = {
  light: ['docs/**', 'README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'LICENSE', '.factory-version'],
  noVerify: [
    '**/test/**',
    '**/tests/**',
    '**/__tests__/**',
    '**/e2e/**',
    '**/*.test.*',
    '**/*.spec.*',
    '.github/**',
    'factory.json',
    'CLAUDE.md',
    'AGENTS.md',
    '.claude/**',
  ],
};

/** The lanes in force: each list from factory.json when it names one, else the factory's. */
export const lanesOf = (l: Lanes | undefined): Required<Lanes> => ({
  light: l?.light ?? DEFAULT_LANES.light,
  noVerify: l?.noVerify ?? DEFAULT_LANES.noVerify,
});

const within = (f: string, globs: string[]) => globs.some((g) => matches(f, g));

/**
 * The lane for a change. `own` are the card's own files (its spec, the deferred-work log), which every card commits and
 * which say nothing about what the change is. A change with no other file takes every stage.
 */
export function laneOf(files: string[], lanes: Lanes | undefined, own: string[] = []): Lane {
  const l = lanesOf(lanes);
  const rest = files.filter((f) => !within(f, own));
  if (!rest.length) return 'full';
  if (rest.every((f) => within(f, l.light))) return 'light';
  if (rest.every((f) => within(f, l.light) || within(f, l.noVerify))) return 'noVerify';
  return 'full';
}

/** What the merge box and the PR's Checks say about the stages a lane skipped; empty for the full way. */
export function laneNote(lane: Lane | undefined): string {
  if (lane === 'light')
    return 'Not reviewed or verified: the change touches only `lanes.light` paths (docs and the like). `factory validate` and CI still ran.';
  if (lane === 'noVerify')
    return 'Not verified: the change touches only `lanes.noVerify` paths (tests, CI, agent config), which the Verifier has no screen or endpoint to prove. Reviewed, and CI still ran.';
  return '';
}
