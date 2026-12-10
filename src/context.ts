// What the Planner reads as the repo's truth, from `context` in factory.json, and how two sources that disagree are
// settled. The order and the rules are config, so a repo changes them without touching a prompt. Pure: the plan step
// passes what exists in the worktree.

/** One source, as factory.json writes it: a path from the repo root (a folder ends in `/`). */
export interface Source {
  path: string;
  /** What it is the truth for, in a few words: "behaviour and copy", "the data model". */
  for?: string;
  /** Read for history only: it explains past decisions but never settles a question against a truth source. */
  archive?: boolean;
}

/** Without `context`: the agent instructions, then the product docs where factory.json puts them. */
export function defaultSources(product: Record<string, string>): Source[] {
  return [
    { path: 'CLAUDE.md', for: "the project's own rules" },
    { path: 'AGENTS.md', for: "the project's own rules" },
    { path: product.prd ?? 'docs/product/PRD.md', for: 'requirements' },
    { path: product.experience ?? 'docs/product/EXPERIENCE.md', for: 'behaviour and copy' },
    { path: product.design ?? 'docs/product/DESIGN.md', for: 'the look' },
    { path: product.architecture ?? 'docs/product/architecture.md', for: 'structural decisions' },
  ];
}

/** The plan prompt's paragraph: what to read, in order of precedence, and what to do when two disagree. Sources that
 *  don't exist in the worktree are left out; with none left, there is nothing to say. */
export function contextBlock(sources: Source[], exists: (path: string) => boolean): string {
  const truth = sources.filter((s) => !s.archive && exists(s.path));
  const archive = sources.filter((s) => s.archive && exists(s.path));
  if (!truth.length && !archive.length) return '';
  const line = (s: Source, i?: number) =>
    `${i == null ? '-' : `${String(i + 1)}.`} \`${s.path}\`${s.for ? `: ${s.for}` : ''}`;
  const parts = [];
  if (truth.length)
    parts.push(
      `Read these before you plan, as the repo's truth, in order of precedence:\n${truth.map((s, i) => line(s, i)).join('\n')}\n` +
        'When two of them disagree, the one higher in this list wins: plan to it, and name the other under `## Assumptions` ' +
        'with both quoted. When one of them disagrees with the issue, ask (a contradiction): the owner settles it.',
    );
  if (archive.length)
    parts.push(
      `Archive, for history only (why things are as they are), never to settle a question against the sources above:\n${archive.map((s) => line(s)).join('\n')}`,
    );
  return parts.join('\n\n');
}
