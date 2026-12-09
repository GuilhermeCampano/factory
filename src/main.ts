// Starts the factory on the repo config.ts set up: labels, the first read of the issues, the loop and the board.
import { ensureLabels, refreshIssues } from './github.js';
import { tick } from './loop.js';
import { drive } from './pipeline.js';
import { postStop } from './stops.js';
import { state } from './state.js';
import { serve } from './http.js';

export async function start() {
  await ensureLabels();
  await refreshIssues();
  setInterval(() => void tick(), 60_000);
  serve();
  // After a restart: a stop whose comment or label may not have reached GitHub is posted (once), and a card whose agent
  // was cut off resumes that agent's session, with Auto on or off.
  for (const c of Object.values(state.cards)) {
    if (c.waiting) await postStop(c).catch((e: unknown) => console.error(`#${String(c.number)}:`, e));
    else if (c.running && !c.paused) void drive(c.number);
  }
}
