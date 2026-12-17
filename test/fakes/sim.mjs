// The simulator's crew (`npm run sim`): with FAKE_SIM naming a scenario file, the fake SDK (sdk.mjs) asks this module
// for each answer instead of a script. An answer depends on the card (the prompt's `Issue #n`) and on how often that
// agent has seen it, so cards take different ways: a question at Plan, a plan to approve, a blocker at Review, a failed
// Verify, a docs-only change on the light lane. Each answer carries `steps`: tool calls the session shows one by one,
// some running a command (commit the change, tick a task in the spec), with a pause each, so the board moves the way
// it does with real agents, minus the work.
//
// The scenario file: { "speed": 1, "cards": { "<n>": { "kind": "code"|"docs"|"tests", "ask": true, "approve": true,
// "blockers": true, "failVerify": true } } }. Counts per card and agent are kept beside it, in <file>.seen.json.
import fs from 'node:fs';

const read = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);

/** How many sessions `agent` has had on card `n` before this one, counting this one in. */
function seen(file, n, agent) {
  const f = `${file}.seen.json`;
  const s = read(f, {});
  const k = `${n}:${agent}`;
  s[k] = (s[k] ?? 0) + 1;
  fs.writeFileSync(f, JSON.stringify(s));
  return s[k];
}

const step = (name, input, ms, run) => ({ name, input, ms, ...(run ? { run } : {}) });
const pause = (speed, ms) => Math.round(ms / (speed || 1));

/** The file a card's change writes, by its kind: the lane it takes follows from the path (src/lanes.ts). */
const fileFor = (kind, n) =>
  kind === 'docs' ? `docs/guide-${n}.md` : kind === 'tests' ? `test/card-${n}.test.mjs` : `src/feature-${n}.js`;

const commit = (file, n, msg) =>
  `mkdir -p "$(dirname ${file})" && echo "change ${msg}" >> ${file} && git add -A && git commit -qm "${msg} (#${n})" --no-verify && git push -q origin HEAD`;

// Ticks the spec's first open task, as a Builder does when a task is done; the card's progress bar follows.
const tick = (spec) => `sed -i '0,/^- \\[ \\]/s//- [x]/' ${spec} && git commit -qam "task done" --no-verify`;

/** The answer for this session, with the steps to show before it. */
export function simAnswer(agent, prompt) {
  const file = process.env.FAKE_SIM;
  const sim = read(file, { speed: 1, cards: {} });
  const p = (ms) => pause(sim.speed, ms);
  const n = Number(/Issue #(\d+)/.exec(prompt)?.[1] ?? 0);
  const card = sim.cards[n] ?? { kind: 'code' };
  const spec = /Spec `([^`]+)`/.exec(prompt)?.[1] ?? '';
  const job = /Job: ([a-z-]+)/.exec(prompt)?.[1] ?? '';
  const k = seen(file, n, agent);

  if (agent === 'planner') {
    const steps = [
      step('Read', { file_path: 'docs/product/PRD.md' }, p(2500)),
      step('Grep', { pattern: 'export function', path: 'src' }, p(2500)),
      step('Write', { file_path: spec }, p(3000)),
    ];
    if (card.ask && k === 1)
      return {
        steps,
        status: 'questions',
        summary: 'One point is open.',
        impact: 'medium',
        questions: [
          {
            type: 'scope',
            text: 'Should the list remember the order between visits?',
            options: ['yes, on this device', 'no, newest first every time'],
            recommended: 0,
          },
        ],
      };
    return {
      steps,
      status: 'ready',
      summary: 'Planned in five tasks.',
      impact: card.approve ? 'high' : 'low',
      impactReason: card.approve ? 'It changes what is stored for every account.' : 'One screen, no data.',
      tasks: 5,
    };
  }

  if (agent === 'builder') {
    const change = fileFor(card.kind, n);
    if (job === 'fix' || job === 'answer')
      return {
        steps: [
          step('Read', { file_path: change }, p(2000)),
          step('Edit', { file_path: change }, p(3000), commit(change, n, 'fix')),
          step('Bash', { command: 'npm test', description: 'Run the tests' }, p(3000)),
        ],
        status: 'fixed',
        summary: 'Fixed what was sent back.',
      };
    const steps = [];
    for (let i = 1; i <= 5; i++)
      steps.push(
        step(
          'Edit',
          { file_path: change },
          p(2500),
          `${i === 1 ? `${commit(change, n, 'build')} && ` : ''}${tick(spec)}`,
        ),
        ...(i === 3 ? [step('Bash', { command: 'npm test', description: 'Run the tests' }, p(3000))] : []),
      );
    steps.push(
      step(
        'Bash',
        { command: 'git push -q origin HEAD', description: 'Push the branch' },
        p(1500),
        'git push -q origin HEAD',
      ),
    );
    return {
      steps,
      status: 'built',
      summary: 'Built it.',
      pr: 100 + n,
      prBody: { does: 'What the card asked for.', risk: { rollback: 'Revert the PR.' } },
    };
  }

  if (agent === 'reviewer') {
    const steps = [
      step('Bash', { command: 'git diff origin/main...HEAD', description: 'Read the diff' }, p(3000)),
      step('Read', { file_path: spec }, p(2500)),
      step('Task', { description: 'Edge cases lens', prompt: 'Look for edge cases' }, p(3500)),
    ];
    if (card.blockers && k === 1)
      return {
        steps,
        status: 'blockers',
        summary: 'One blocker.',
        items: ['An empty list throws instead of showing nothing'],
      };
    return { steps, status: 'clean', summary: 'No blockers.' };
  }

  if (agent === 'verifier') {
    const steps = [
      step('Bash', { command: 'npm test', description: 'Run the verify commands' }, p(3000)),
      step('mcp__playwright__browser_navigate', { url: 'http://localhost:5173/' }, p(2500)),
      step('mcp__playwright__browser_take_screenshot', { filename: 'h1-desktop.png' }, p(2500)),
    ];
    if (card.failVerify && k === 1)
      return {
        steps,
        status: 'fail',
        summary: 'H1 failed.',
        items: ['H1: the list is empty after a reload'],
        cases: [{ id: 'H1', kind: 'happy', text: 'it works', result: 'fail' }],
      };
    return {
      steps,
      status: 'pass',
      summary: 'Every case passed.',
      evidence: 'H1 passed.',
      cases: [{ id: 'H1', kind: 'happy', text: 'it works', result: 'pass', proof: 'Seen on screen.' }],
    };
  }

  return { steps: [], talk: 'Done.' };
}
