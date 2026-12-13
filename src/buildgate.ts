// The Builder's gates (DLV-08): a spec too big to build whole goes back for slicing, a spec the Builder finds wrong goes
// back to the Planner, and the repo's standing rules (factory.json `persistentFacts`) are reported in the PR.
// Pure: the build stage asks it, and the tests import it without a repo.

/** How many tasks a spec may have before the Builder refuses it whole, when factory.json's `maxTasks` doesn't say. */
export const DEFAULT_MAX_TASKS = 12;
/** How often the Builder may send one card's spec back before the card stops for the owner instead. */
export const MAX_RESPECS = 2;

/** Why a spec is too big to build whole, or null. */
export function sizeProblem(tasks: number, max: number | null | undefined): string | null {
  const limit = max ?? DEFAULT_MAX_TASKS;
  return tasks > limit
    ? `The spec has ${String(tasks)} tasks, over the limit of ${String(limit)} (factory.json \`maxTasks\`): slice it into stories that each build alone.`
    : null;
}

export interface RuleNote {
  rule: string;
  how: string;
}
/** The rules the Builder's answer does not account for, matched by their text. */
export function unaddressed(rules: string[], said: RuleNote[] = []): string[] {
  const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const done = new Set(said.filter((x) => x.how.trim()).map((x) => key(x.rule)));
  return rules.filter((r) => !done.has(key(r)));
}
/** The PR's `## Repo rules` section: each rule and how the change follows it, or that the Builder did not say. */
export function rulesSection(rules: string[], said: RuleNote[] = []): string {
  const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const lines = rules.map((r) => {
    const how = said.find((x) => key(x.rule) === key(r))?.how.trim();
    return `- **${r.trim()}** ${how ? how : '_The Builder did not say how this change follows it: check it in review._'}`;
  });
  return `## Repo rules\n\n${lines.join('\n')}`;
}
/** Puts the section in a PR body, replacing an earlier one and keeping what follows it. */
export function withRules(body: string, section: string): string {
  const rest = body.replace(/\n*## Repo rules\n[\s\S]*?(?=\n## |$)/, '');
  return `${rest.trimEnd()}\n\n${section}\n`;
}
/** The rules as the prompts give them, or nothing when there are none. */
export const rulesPrompt = (rules: string[]) =>
  rules.length
    ? `\n\nRepo rules (factory.json \`persistentFacts\`), follow each:\n${rules.map((r) => `- ${r}`).join('\n')}`
    : '';
/** What the Planner is told when the Builder sends the spec back. */
export function respecNote(why: string, findings: { text: string; where?: string }[] = []): string {
  const list = findings.map((f) => `- ${f.text}${f.where ? ` (${f.where})` : ''}`).join('\n');
  return `${why.trim()}${list ? `\n\n${list}` : ''}`;
}

/** Whether a PR body names the issue with a closing keyword (`Closes #12`), so merging it closes the issue. */
export const closesIssue = (body: string, n: number) =>
  new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s*:?\\s+#${String(n)}\\b`, 'i').test(body);
/** The PR body with `Closes #<n>` added when the Builder left it out: without it, merging leaves the issue open. */
export const withCloses = (body: string, n: number) =>
  closesIssue(body, n) ? body : `${body.trimEnd()}\n\nCloses #${String(n)}`;

// The QA matrix gate: every unit or component row is a test named after the row's id (the build skill's rule). The
// Verifier used to be the first to hold the Builder to it, after review, and each missing test cost a fix round.
/** The QA rows a build must prove with a test of its own. */
export interface QaRow {
  id: string;
  text: string;
  check: string;
}
const TESTED_BY_BUILDER = /\b(unit|component)\b/i;
/** Whether a path is a test file, by the common layouts: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.go`, test folders. */
export const isTestFile = (p: string) =>
  /(^|\/)(tests?|__tests__)\//.test(p) ||
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) ||
  /(^|\/)test_[^/]+\.py$/.test(p) ||
  /_test\.(py|go)$/.test(p);
/** Whether the branch changed anything but docs and Markdown: a build that wrote code owes the matrix its tests. */
export const changesCode = (files: string[]) => files.some((f) => !f.startsWith('docs/') && !/\.mdx?$/.test(f));
/** The unit and component rows no test names, given the test files the branch changed and their text. */
export function untestedRows(qa: QaRow[], tests: { path: string; text: string }[]): QaRow[] {
  const named = (id: string) => {
    const quoted = new RegExp(`['"\`]\\s*${id}\\b`);
    const pytest = new RegExp(`\\btest_${id.toLowerCase()}_`);
    return tests.some((t) => quoted.test(t.text) || pytest.test(t.text));
  };
  return qa.filter((r) => r.id && TESTED_BY_BUILDER.test(r.check) && !named(r.id));
}
/** What the Builder is told when rows lack their tests: once, in its own session, before review. */
export const untestedAsk = (rows: QaRow[]) =>
  `Job: fix. Before review: these QA matrix rows are checked by a unit or component test, and no test file your branch changes names them. Write each test, named after its row id (for example \`${rows[0]?.id ?? 'H1'} ...\`), run the verify commands, commit and push, then answer again as \`built\`. If a row cannot be a test of that kind, say why in \`summary\`; do not change the spec.\n\n${rows.map((r) => `- ${r.id} ${r.text} (check: ${r.check})`).join('\n')}`;
