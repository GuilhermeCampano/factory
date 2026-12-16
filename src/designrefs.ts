// Design conformance (#238): the spec names the mockup frames or design boards each screen follows, under
// `## Design references`; the Builder and the Verifier both get them, and Verify compares each screenshot with its
// frame. A screen with no reference is the owner's to confirm, never assumed. Pure: the pipeline gives it the spec.
import type { QaCase } from './spec.js';

/** The spec's `## Design references` lines, as written: `- <screen> (<width>) → <ref>`, or `- none: <why>`. */
export const designRefs = (section: string | undefined): string[] =>
  (section ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim())
    .filter(Boolean);

/** Whether the spec says there is no mockup: no references at all, or only a `none` line. */
export const noMockup = (refs: string[]) => !refs.length || refs.every((r) => /^none\b/i.test(r));

/** Whether a story changes how a screen looks: any row the Verifier proves with a screenshot. */
export const showsScreens = (qa: QaCase[]) => qa.some((q) => q.check.trim() === 'screenshot');

/** The flag at Plan: a story with screens and no mockup, said once, so the layout is confirmed rather than assumed. */
export function mockupFlag(qa: QaCase[], section: string | undefined): string {
  if (!showsScreens(qa) || !noMockup(designRefs(section))) return '';
  return 'No mockup named for its screens: the owner confirms the layout (an `owner` QA row), it is not assumed.';
}

/** The prompt block for the Builder or the Verifier: the frames to follow, or nothing when the spec names none. */
export function designBlock(section: string | undefined, role: 'builder' | 'verifier'): string {
  const refs = designRefs(section).filter((r) => !/^none\b/i.test(r));
  if (!refs.length) return '';
  const job =
    role === 'builder'
      ? 'Build each screen to match its frame: layout, spacing, type, colour and states. Where the spec says otherwise, the spec wins; name the difference in the PR description.'
      : "For each `screenshot` case, open the frame its screen follows and put your screenshot next to it. Record every visible difference in the case's `design.differences`: `intended` with the spec line that asks for it, or `defect`. A defect fails the case.";
  return `\n\nDesign references (the approved mockups for this story):\n${refs.map((r) => `- ${r}`).join('\n')}\n\n${job}`;
}

interface DesignCase {
  id?: unknown;
  design?: { ref?: unknown; differences?: { text?: unknown; verdict?: unknown }[] };
}
/** The design defects the Verifier recorded, one line each for the Builder: they fail the run even if it said pass. */
export function designDefects(cases: DesignCase[] = []): string[] {
  return cases.flatMap((c) =>
    (c.design?.differences ?? [])
      .filter((d) => d.verdict === 'defect' && typeof d.text === 'string')
      .map(
        (d) =>
          `${typeof c.id === 'string' ? c.id : 'a case'}: the screen differs from its mockup${typeof c.design?.ref === 'string' ? ` (${c.design.ref})` : ''}: ${String(d.text)}`,
      ),
  );
}
