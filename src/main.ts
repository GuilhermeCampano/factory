// Starts the factory on the repo config.ts set up: labels, the first read of the issues, the loop and the board.
import { ensureLabels } from './github.js';
import { onTick, read, tick } from './loop.js';
import { clearCiLeftovers } from './cleanup.js';
import { awaitingMerge, mergePollMs } from './cifix.js';
import { mirrorBoard, mirrorCards } from './projects.js';
import { boardView } from './views.js';
import { drive } from './pipeline.js';
import { postStop } from './stops.js';
import { state } from './state.js';
import { serve } from './http.js';
import { startWatcher } from './watcher.js';

export async function start() {
  await ensureLabels();
  // Local CI folders a crash or a reboot left (src/cleanup.ts): no run is in progress yet.
  await clearCiLeftovers();
  // OPS-06: the GitHub Project follows the board after each read.
  onTick(() => void mirrorBoard(mirrorCards(boardView().cards)));
  await read();
  setInterval(() => void tick(), 60_000);
  // A handed-over PR is read every 15 s while it waits, so a merge on GitHub shows as Done within seconds rather than
  // at the next minute's read. Nothing waits in Merge: no extra reads.
  setInterval(() => {
    if (awaitingMerge(Object.values(state.cards))) void tick();
  }, mergePollMs());
  serve();
  startWatcher(); // OPS-04: releases are read again at each window, Auto on or off
  // After a restart: a stop whose comment or label may not have reached GitHub is posted (once), and a card whose agent
  // was cut off resumes that agent's session, with Auto on or off.
  // The stops are posted side by side: each card's comment and label are its own, and one after another took
  // over 30 s for 10 stops on a busy CI runner.
  const posts = [];
  for (const c of Object.values(state.cards)) {
    if (c.waiting) posts.push(postStop(c).catch((e: unknown) => console.error(`#${String(c.number)}:`, e)));
    else if (c.running && !c.paused) void drive(c.number);
  }
  await Promise.all(posts);
}
