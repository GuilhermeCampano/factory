#!/usr/bin/env node
// Software factory: sets a repo up on first run, then serves its board and runs the crew.
// Usage: factory [repo path]   (default: the current folder)
//        factory idea [what]   opens your own Claude Code session on /factory:idea
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.argv[2] === 'idea') {
  // The package root: plugin/ sits beside dist/, where this file is compiled to.
  const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = spawnSync(
    'claude',
    ['--plugin-dir', path.join(here, 'plugin'), `/factory:idea ${process.argv.slice(3).join(' ')}`.trim()],
    { stdio: 'inherit' },
  );
  process.exit(r.status ?? 1);
}

// Loaded only now: config.ts sets the repo up as it loads, which `factory idea` must not do.
const { start } = await import('./main.js');
await start();
