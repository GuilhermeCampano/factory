// The runtime half of Gate A (src/gate.ts, ADR 0009): runs the checks in the card's worktree, one gate at a time on
// this machine (the checks are heavy: a build, a test suite), every line they print to .factory/log/gate-<n>-<sha>.log.
// A failing check runs again up to `retries` times; passing on a rerun makes it flaky, not failing. No agent runs here.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA, sh } from './config.js';
import {
  failingLines,
  gateChecks,
  keptFrom,
  machineTrouble,
  shareOf,
  straysOf,
  type Gate,
  type GateCheck,
  type GateRun,
} from './gate.js';
import { emit, save } from './state.js';
import { errText, type Card } from './types.js';

let chain: Promise<unknown> = Promise.resolve();
export const gateLogFor = (n: number, sha: string) =>
  path.join(DATA, 'log', `gate-${String(n)}-${sha.slice(0, 12)}.log`);

/**
 * Runs Gate A on the worktree's head, after the gates queued before it. The card's `gate` follows it as it goes.
 * With `only` (the owner's "rerun"), a check outside it that passed on this same head keeps its result and does not
 * run again: only the failed checks run, at no cost to the Builder.
 */
export function runGate(c: Card, gate: Gate, files: string[], only?: string[]): Promise<GateRun> {
  const next = chain.catch(() => {}).then(() => runOne(c, gate, files, only));
  chain = next;
  return next;
}

async function runOne(c: Card, gate: Gate, files: string[], only?: string[]): Promise<GateRun> {
  const sha = (await sh('git', ['rev-parse', 'HEAD'], c.worktree)).trim();
  const log = gateLogFor(c.number, sha);
  // What passed on this head before, when only the failed checks run again; anything else runs in full.
  const rerun = !!only && c.gate?.sha === sha;
  // After a fix on a new head: a scoped check that passed on the last passing head, and that none of the files changed
  // since covers, keeps its result (src/gate.ts keptFrom). The fix could not have changed it.
  const prior = !only && c.gate && c.gate.sha !== sha && c.gate.state === 'pass' ? c.gate : undefined;
  const since = prior
    ? await sh('git', ['diff', '--name-only', `${prior.sha}..HEAD`], c.worktree)
        .then((o) => o.split('\n').filter(Boolean))
        .catch(() => null)
    : null;
  const before = rerun
    ? (c.gate?.checks ?? []).filter((k) => k.result !== 'fail' && !only.includes(k.run))
    : keptFrom(gate.checks, prior, since);
  if (rerun && before.length) fs.appendFileSync(log, `\n# Rerun of the failed checks: ${only.join(', ')}\n`);
  else
    fs.writeFileSync(
      log,
      before.length
        ? `# Kept from ${prior?.sha.slice(0, 7) ?? ''}, where they passed and the fix touched none of their paths: ${before.map((k) => k.run).join(', ')}\n`
        : '',
    );
  const { run: todo, skipped } = gateChecks(gate.checks, files);
  const run: GateRun = {
    sha,
    state: 'running',
    at: Date.now(),
    checks: [],
    skipped: skipped.map((k) => k.run),
    planned: todo.map((k) => k.run),
    names: todo.map((k) => k.name ?? ''),
    log: path.relative(DATA, log),
  };
  c.gate = run;
  save();
  emit(c.number, {
    kind: 'progress',
    text:
      rerun && before.length
        ? `Gate A on ${sha.slice(0, 7)}: running the ${String(todo.length - before.length)} failed again, ${String(before.length)} kept`
        : before.length
          ? `Gate A on ${sha.slice(0, 7)}: ${String(todo.length - before.length)} to run, ${String(before.length)} kept from ${prior?.sha.slice(0, 7) ?? ''} (the fix touched none of their paths)`
          : `Gate A on ${sha.slice(0, 7)}: ${String(todo.length)} check${todo.length === 1 ? '' : 's'}${skipped.length ? `, ${String(skipped.length)} not for these paths` : ''}`,
  });
  const failed: { k: GateCheck; out: string }[] = [];
  for (const k of todo) {
    const kept = before.find((x) => x.run === k.run);
    if (kept) {
      run.checks.push({ ...kept, kept: true });
      continue;
    }
    run.current = k.run;
    save();
    emit(c.number, { kind: 'progress', text: `Gate A: ${k.run}` });
    let res = await exec(k.run, c.worktree, log, gate.timeoutMin * 60_000);
    const check: GateCheck = {
      run: k.run,
      ...(k.name ? { name: k.name } : {}),
      result: 'pass',
      code: res.code,
      ms: res.ms,
      runs: 1,
    };
    // A failing check runs again: a flaky test should not cost the Builder a round, and should be named as flaky.
    let out = res.out;
    for (let i = 0; res.code !== 0 && i < gate.retries; i++) {
      fs.appendFileSync(
        log,
        `\n# failed (${res.code == null ? 'stopped' : `exit ${String(res.code)}`}): running it again\n`,
      );
      res = await exec(k.run, c.worktree, log, gate.timeoutMin * 60_000);
      check.runs++;
      check.ms += res.ms;
      check.code = res.code;
      if (res.code === 0) check.result = 'flaky';
      else out = res.out;
    }
    if (res.code !== 0) {
      check.result = 'fail';
      failed.push({ k: check, out });
    }
    run.checks.push(check);
    save();
  }
  run.current = undefined;
  if (gate.strays) {
    const porcelain = await sh('git', ['status', '--porcelain', '--untracked-files=all'], c.worktree).catch(() => '');
    const strays = straysOf(porcelain, ['.factory/']);
    if (strays.length) run.strays = strays;
  }
  // Each failing check gets its share of the line budget, so one noisy check can't crowd out another.
  const share = shareOf(gate.maxLines, failed.length);
  for (const f of failed) {
    f.k.excerpt = failingLines(f.out, share);
    f.k.lines = f.out.split('\n').length;
    const machine = machineTrouble(f.out);
    if (machine) f.k.machine = machine;
  }
  run.end = Date.now();
  run.logLines = countLines(log);
  run.sent = failed.reduce((s, f) => s + (f.k.excerpt?.length ?? 0), 0);
  run.state = failed.length || run.strays?.length ? 'fail' : 'pass';
  save();
  return run;
}

const countLines = (f: string) => {
  try {
    return fs.readFileSync(f, 'utf8').split('\n').length;
  } catch {
    return 0;
  }
};

/** One check in the worktree: its output goes to the log and is kept for the excerpt. Never throws. */
function exec(cmd: string, cwd: string, log: string, timeout: number) {
  return new Promise<{ code: number | null; out: string; ms: number }>((ok) => {
    const start = Date.now();
    fs.appendFileSync(log, `$ ${cmd}\n`);
    let out = '';
    const child = spawn('sh', ['-c', cmd], {
      cwd,
      detached: true,
      env: { ...process.env, FACTORY_GATE: '1', CI: process.env.CI ?? '1', FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    const timer = setTimeout(() => {
      const note = `\nGate A stopped \`${cmd}\` after ${String(timeout / 60_000)} minutes\n`;
      out += note;
      fs.appendFileSync(log, note);
      try {
        if (child.pid) process.kill(-child.pid, 'SIGTERM'); // the whole group: the test runner and its workers
      } catch {
        /* already gone */
      }
    }, timeout);
    const write = (b: Buffer) => {
      fs.appendFileSync(log, b);
      // Keep the last 4 MB in memory: enough for any excerpt, and a runaway log can't fill the heap.
      out = (out + b.toString()).slice(-4 << 20);
    };
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', (e) => {
      clearTimeout(timer);
      const note = `\n${errText(e)}\n`;
      fs.appendFileSync(log, note);
      ok({ code: null, out: out + note, ms: Date.now() - start });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      ok({ code, out, ms: Date.now() - start });
    });
  });
}
