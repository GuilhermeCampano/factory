// Starts the factory on the repo config.ts set up: labels, the first read of the issues, the loop and the board.
import { ensureLabels, refreshIssues } from './github.js';
import { tick } from './loop.js';
import { serve } from './http.js';

export async function start() {
  await ensureLabels();
  await refreshIssues();
  setInterval(() => void tick(), 60_000);
  serve();
}
