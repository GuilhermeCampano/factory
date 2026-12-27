#!/usr/bin/env node
// Software factory: sets a repo up on first run, then serves its board and runs the crew.
// Usage: factory [repo path]   (default: the current folder)
//        factory --version
//        factory --help
//        factory board [--watch] [--port <n>] [--width <n>] [--no-color]   the board in the terminal; --watch keeps it live, with keys
//        factory statusline   one line for Claude Code's status line: running, needs you, in the Inbox (docs/terminal.md)
//        factory idea [what]   opens your own Claude Code session on /factory:idea
//        factory validate [path ...]   checks factory.json and the repo's artifacts against their formats (docs/format/)
//        factory format <kind>   prints an artifact's format (docs/format/<kind>.md), for the idea skills
//        factory ready <slug>   checks an epic is ready for its hand-off (every requirement has a story, ...)
//        factory migrate [--write] [path ...]   carries files from before v1 up to the current formats
//        factory status | run <n> | stop <n> | answer <n> "…" | say <n> "…" | auto [on|off] | deploy [<target> <env>]
//                 work with the running factory from the terminal, without the board (\`factory status --help\`)
//        factory init [vX.Y.Z]   pins the factory in this repo: .factory-version, scripts/factory.sh, the Claude Code plugin
//        factory update [vX.Y.Z] [--check]   moves the pin to a release (default: the latest), with the plugin; run it as scripts/factory.sh update
//        factory skills [--ref <sha>] [--check]   loads the factory's skills (/factory:idea, /factory:status, ...) in Claude Code here, at the pinned commit
//        factory settings --move   moves this machine's settings (crew, budgets, cards in flight) from factory.json to factory.local.json
//        factory retro <slug> [--json]   what an epic's retro reads: its specs, review logs, evidence and deferred work
//        factory actions [--json]   the action items every retro left, with their issues
//        factory mockups <slug> [--page <file>] [--base <ref>]   checks every screen is drawn in every state, both widths
//        factory impact <slug> [--json]   what a change to an epic in flight can touch: docs, specs, stories by standing
//        factory design push <slug> [folder] | pull [slug]   rendered mockups in the media store, never in git (ADR 0008)
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

// The package root: package.json and plugin/ sit beside dist/, where this file is compiled to.
const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The usage is this file's own header, so the two can't drift apart.
if (process.argv[2] === '--help' || process.argv[2] === '-h' || process.argv[2] === 'help') {
  const lines = fs
    .readFileSync(fileURLToPath(import.meta.url), 'utf8')
    .split('\n')
    .slice(1);
  const header = lines.slice(
    0,
    lines.findIndex((l) => !l.startsWith('//')),
  );
  const usage = header.map((l) => l.replace(/^\/\/ ?/, ''));
  console.log(usage.slice(usage.findIndex((l) => l.startsWith('Usage:'))).join('\n'));
  process.exit(0);
}

if (process.argv[2] === '--version' || process.argv[2] === '-v') {
  const { version } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')) as { version: string };
  console.log(version);
  process.exit(0);
}

if (process.argv[2] === 'idea') {
  const r = spawnSync(
    'claude',
    ['--plugin-dir', path.join(here, 'plugin'), `/factory:idea ${process.argv.slice(3).join(' ')}`.trim()],
    { stdio: 'inherit' },
  );
  process.exit(r.status ?? 1);
}

if (process.argv[2] === 'board') {
  const { boardCli } = await import('./tui.js');
  const r = await boardCli(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'statusline') {
  const { statusLineCli } = await import('./tui.js');
  const stdin = process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8');
  process.stdout.write(await statusLineCli(stdin));
  process.exit(0);
}

if (process.argv[2] === 'validate') {
  const { validate } = await import('./validate.js');
  const r = validate(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

// The formats ship with the package, so the idea skills can read the one they write without a checkout.
if (process.argv[2] === 'format') {
  const kinds = fs
    .readdirSync(path.join(here, 'docs/format'))
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .map((f) => f.slice(0, -3));
  const kind = process.argv[3];
  if (!kind || !kinds.includes(kind)) {
    console.error(`Usage: factory format <${kinds.join('|')}>`);
    process.exit(2);
  }
  process.stdout.write(fs.readFileSync(path.join(here, 'docs/format', `${kind}.md`), 'utf8'));
  process.exit(0);
}

if (process.argv[2] === 'retro' || process.argv[2] === 'actions') {
  const { retroCli } = await import('./retro.js');
  const r = retroCli(process.argv[2], process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'impact') {
  const { impactCli } = await import('./impact.js');
  const r = impactCli(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'mockups') {
  const { mockupsCli } = await import('./mockups.js');
  const r = mockupsCli(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'design') {
  const { designCli } = await import('./media.js');
  const r = await designCli(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'ready') {
  const { ready } = await import('./readiness.js');
  const r = ready(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'migrate') {
  const { migrate } = await import('./migrate.js');
  const r = migrate(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (['status', 'run', 'stop', 'answer', 'say', 'auto', 'deploy'].includes(process.argv[2] ?? '')) {
  const { clientCli } = await import('./client.js');
  const readline = await import('node:readline/promises');
  const ask = process.stdin.isTTY
    ? async (q: string) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const a = await rl.question(q);
        rl.close();
        return /^y(es)?$/i.test(a.trim());
      }
    : null;
  const r = await clientCli(process.argv[2] ?? '', process.argv.slice(3), process.cwd(), {
    fetch: (u, i) => fetch(u, i),
    ask,
    env: process.env,
    sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
    print: (l) => console.log(l),
  });
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'evidence') {
  const { evidenceCli } = await import('./evidencecli.js');
  const r = await evidenceCli(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'init' || process.argv[2] === 'update') {
  const { initCli, updateCli, realDeps } = await import('./update.js');
  const { version } = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')) as { version: string };
  const deps = realDeps(here);
  const args = process.argv.slice(3);
  const r =
    process.argv[2] === 'init' ? initCli(args, process.cwd(), deps, version) : updateCli(args, process.cwd(), deps);
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  // init: the board's first-run setup writes factory.json now, so the repo is ready before the board ever starts.
  if (process.argv[2] === 'init' && r.code === 0) {
    process.argv[2] = process.cwd();
    try {
      await import('./config.js');
    } catch (e) {
      console.error(`factory.json is not written yet: ${(e as Error).message}. The board writes it on its first run.`);
      process.exit(1);
    }
  }
  process.exit(r.code);
}

if (process.argv[2] === 'skills') {
  const { skillsCli } = await import('./skills.js');
  const r = skillsCli(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

if (process.argv[2] === 'settings') {
  const { settingsCli } = await import('./localconfig.js');
  const r = settingsCli(process.argv.slice(3), process.cwd());
  for (const l of r.out) console.log(l);
  for (const l of r.err) console.error(l);
  process.exit(r.code);
}

// Loaded only now: config.ts sets the repo up as it loads, which `factory idea` must not do.
const { start } = await import('./main.js');
await start();
