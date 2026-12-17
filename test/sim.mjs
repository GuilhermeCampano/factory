// `npm run sim`: the board with cards moving through the whole pipeline, and no real work. The real server runs on
// the fake `gh` and a fake crew (test/fakes/sim.mjs) that takes a few seconds per step and answers from a scenario:
// most cards go straight through, one asks a question, one waits for a plan approval, one gets a blocker at Review,
// one fails Verify once, and a docs card and a tests card take the light and noVerify lanes. Auto is on; a PR marked
// ready is merged a little later, as if by the owner, and a new issue arrives whenever the Inbox runs low.
// No GitHub repo, no Claude, no cost. Answer the stops on the board (Your turn) to let those cards go on.
// Usage: npm run sim [-- --port 4420] [--speed 2]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { factory } from './fakes/factory.mjs';

const arg = (name, d) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const port = Number(arg('port', 4420));
const speed = Number(arg('speed', 1));

const TITLES = [
  'Sort the Texts list by title',
  'Search forgives typos in titles',
  'Glossary groups fold',
  'Settings shows the credits left',
  'Export the Glossary as CSV',
  'Study says today’s due count once',
  'Keyboard shortcuts for the Reader',
  'A calmer empty state for Texts',
  'Remember the last opened Text',
  'Show the review streak in Settings',
  'Undo a deleted Text',
  'Faster first load of the Reader',
];
// Card by card, the way it takes: see test/fakes/sim.mjs.
const SCENARIO = {
  1: { kind: 'code' },
  2: { kind: 'docs', title: 'Explain lanes in the guide' },
  3: { kind: 'code', ask: true },
  4: { kind: 'code', blockers: true },
  5: { kind: 'tests', title: 'An e2e test for the Glossary filter' },
  6: { kind: 'code', approve: true },
  7: { kind: 'code', failVerify: true },
};
const kindOf = (n) => SCENARIO[n] ?? { kind: n % 5 === 0 ? 'docs' : 'code', blockers: n % 4 === 0 };
const issue = (n) => ({
  number: n,
  title: SCENARIO[n]?.title ?? TITLES[(n - 1) % TITLES.length],
  // Already triaged, so the Planner's triage run never starts: the sim shows the pipeline.
  labels: [`P${String(1 + (n % 3))}`, `size:${['S', 'M', 'L'][n % 3]}`, n % 5 === 0 ? 'type:task' : 'type:feature'],
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-sim-'));
const simFile = path.join(dir, 'sim.json');
const write = (count) =>
  fs.writeFileSync(
    simFile,
    JSON.stringify({
      speed,
      cards: Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, kindOf(i + 1)])),
    }),
  );
let count = 10;
write(count);

const f = await factory(
  {},
  {
    port,
    issues: Array.from({ length: count }, (_, i) => issue(i + 1)),
    config: { lanes: {}, maxInFlight: 4, maxFixRounds: 2 },
    env: { FAKE_SIM: simFile },
  },
);
await f.api('POST', '/api/auto', { on: true });
console.log(`Simulator: ${f.url}  (speed ${String(speed)}; Ctrl+C stops it)`);

// The owner, played by the sim: merges a PR some seconds after it is marked ready, and files a new issue whenever the
// Inbox runs low, so the board keeps moving.
const readyAt = new Map();
const timer = setInterval(async () => {
  const s = f.ghState();
  const now = Date.now();
  for (const [n, pr] of Object.entries(s.prs))
    if (pr.ready && pr.state === 'OPEN') {
      if (!readyAt.has(n)) readyAt.set(n, now);
      else if (now - readyAt.get(n) > 15000 / speed)
        f.setGh((g) => {
          g.prs[n].state = 'MERGED';
        });
    }
  const board = await f.api('GET', '/api/board').catch(() => null);
  if (board && board.cards.filter((c) => c.column === 'Inbox').length < 3) {
    count += 1;
    write(count);
    f.setGh((g) => g.issues.push({ body: '', comments: [], ...issue(count) }));
  }
}, 3000 / speed);

const stop = async () => {
  clearInterval(timer);
  await f.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
