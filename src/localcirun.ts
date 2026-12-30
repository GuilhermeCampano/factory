// The runtime half of local CI (src/localci.ts): one run at a time, each in a detached worktree of the PR's head under
// .factory/ci/, its output in .factory/log/ci-<sha>.log. The command posts the statuses itself, so the owner can run
// it by hand too; afterwards the factory marks every required check the run left unreported as an error.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { record } from './activity.js';
import { DATA, cfg, sh } from './config.js';
import { gh } from './github.js';
import { matches } from './checks.js';
import { expand, provenByGate, unreported } from './localci.js';
import { failingLines, gateOf, machineTrouble } from './gate.js';
import { inMainCheckout } from './pipeline.js';
import { removeWorktree } from './cleanup.js';
import { emit, save, state } from './state.js';
import { errText } from './types.js';

export interface LocalCiRun {
  at: number;
  pr: number;
  card: number;
  /** The command's exit code; null while it runs, or when it was stopped. */
  code?: number | null;
  end?: number;
  /** Whether this head was run a second time after a failure (`retryLocalCi`). */
  retried?: boolean;
  /** The required checks this run was limited to (FACTORY_CI_ONLY): those that failed on the run before. */
  only?: string[];
  /** The Gate A commands the command was told passed on the same code (FACTORY_GATE_PASSED). */
  gatePassed?: string[];
  /** The logs of the earlier runs of this head, kept when a rerun starts (under .factory/log/). */
  earlier?: string[];
}

let chain: Promise<unknown> = Promise.resolve();
/** A line on the card's log; a run with no card (CI on the base branch, src/mainci.ts) has none. */
const tell = (card: number, text: string) => {
  if (card) emit(card, { kind: 'progress', text });
};
/** What the run was for, in the Activity line: the PR, or the branch for a run with none. */
const forWhat = (o: { pr: number; branch: string }) => (o.pr ? `PR #${String(o.pr)}` : o.branch);
export const logFileFor = (sha: string) => path.join(DATA, 'log', `ci-${sha}.log`);

/** Queues local CI for a head. It runs after the runs already queued; the head is marked at once so it queues once. */
export function queueLocalCi(o: { card: number; pr: number; sha: string; branch: string }) {
  const runs = (state.localCi ??= {});
  if (runs[o.sha]) return;
  runs[o.sha] = { at: Date.now(), pr: o.pr, card: o.card, code: null };
  // Keep the newest 200 heads: enough to never run one twice, small enough for state.json.
  state.localCi = Object.fromEntries(
    Object.entries(runs)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, 200),
  );
  save();
  tell(o.card, `local CI queued on ${o.sha.slice(0, 7)}`);
  chain = chain.catch(() => {}).then(() => runOne(o));
}

/** Whether local CI is queued or running on this head: its statuses are not final yet. */
export const localCiBusy = (sha: string | undefined) => {
  const run = sha ? state.localCi?.[sha] : undefined;
  return !!run && !run.end;
};

/**
 * Runs a finished, failed head once more, so a flaky test does not cost the card a fix round: the newer statuses
 * replace the red ones. False when the head never ran, still runs, passed, or was retried already.
 */
export function retryLocalCi(
  o: { card: number; pr: number; sha: string; branch: string },
  only: string[] = [],
  force = false,
): boolean {
  const run = state.localCi?.[o.sha];
  if (!run || (run.retried && !force) || !run.end || run.code === 0) return false;
  run.retried = true;
  run.code = null;
  delete run.end;
  // Only the checks that failed run again: the passing ones keep their statuses on this head (FACTORY_CI_ONLY).
  if (only.length) run.only = only;
  else delete run.only;
  save();
  const which = only.length ? ` (only ${only.join(', ')})` : '';
  tell(
    o.card,
    force
      ? `local CI running again on ${o.sha.slice(0, 7)}${which}, as you asked`
      : `local CI failed on ${o.sha.slice(0, 7)}: running it once more${which} before a fix round`,
  );
  chain = chain.catch(() => {}).then(() => runOne(o));
  return true;
}

/** The log of an earlier run, kept when the head runs again: ci-<sha>.1.log, .2, … (the newest is ci-<sha>.log). */
function keepEarlier(log: string): string | null {
  try {
    if (!fs.statSync(log).size) return null;
  } catch {
    return null;
  }
  for (let k = 1; ; k++) {
    const to = log.replace(/\.log$/, `.${String(k)}.log`);
    if (fs.existsSync(to)) continue;
    fs.renameSync(log, to);
    return to;
  }
}

/** The Gate A commands proven on this head (src/localci.ts provenByGate), read with git in the run's checkout. */
async function gatePassedOn(o: { card: number; sha: string }, dir: string): Promise<string[]> {
  const gate = gateOf(cfg.gate);
  const g = o.card ? state.cards[o.card]?.gate : undefined;
  if (!gate || !g || g.state !== 'pass' || !g.sha) return [];
  const ok = (args: string[]) =>
    sh('git', args, dir).then(
      (out) => ({ ok: true, out }),
      () => ({ ok: false, out: '' }),
    );
  const ancestor = (await ok(['merge-base', '--is-ancestor', g.sha, o.sha])).ok;
  if (!ancestor) return [];
  const merges = await ok(['rev-list', '--merges', `${g.sha}..${o.sha}`]);
  const diff = await ok(['diff', '--name-only', g.sha, o.sha]);
  return provenByGate({
    gate: g,
    checks: gate.checks,
    ancestor,
    merged: !merges.ok || !!merges.out.trim(),
    changed: diff.ok ? diff.out.split('\n').filter(Boolean) : null,
    matches,
  });
}

async function runOne(o: { card: number; pr: number; sha: string; branch: string }) {
  const local = cfg.localCi;
  const run = state.localCi?.[o.sha];
  if (!local || !run) return;
  const dir = path.join(DATA, 'ci', o.sha);
  const log = logFileFor(o.sha);
  // A failed run's log is kept when the head runs again, so what failed the first time can still be read.
  const kept = keepEarlier(log);
  if (kept) run.earlier = [...(run.earlier ?? []), path.relative(DATA, kept)];
  fs.writeFileSync(log, '');
  tell(o.card, `local CI running on ${o.sha.slice(0, 7)}`);
  try {
    await inMainCheckout(async () => {
      await sh('git', ['fetch', 'origin', o.branch]);
      if (fs.existsSync(dir)) await sh('git', ['worktree', 'remove', '--force', dir]).catch(() => '');
      await sh('git', ['worktree', 'add', '--detach', dir, o.sha]);
    });
    const passed = await gatePassedOn(o, dir).catch(() => []);
    if (passed.length) {
      run.gatePassed = passed;
      fs.appendFileSync(
        log,
        `# Gate A passed these on the same code (FACTORY_GATE_PASSED):\n${passed.map((p) => `#   ${p}`).join('\n')}\n`,
      );
    } else delete run.gatePassed;
    if (run.only?.length)
      fs.appendFileSync(log, `# Rerun of the failed checks only (FACTORY_CI_ONLY): ${run.only.join(' ')}\n`);
    save();
    run.code = await exec(expand(local.run, o), dir, log, (local.timeoutMin ?? 60) * 60_000, {
      ...o,
      gatePassed: passed,
      gateSha: passed.length ? (state.cards[o.card]?.gate?.sha ?? '') : '',
      only: run.only ?? [],
    });
  } catch (e) {
    fs.appendFileSync(log, `\nlocal CI could not start: ${errText(e)}\n`);
    run.code = null;
  } finally {
    run.end = Date.now();
    // A folder left here (a failed removal, a crash) is removed when the board next starts (clearCiLeftovers).
    await inMainCheckout(() => removeWorktree(dir)).catch((e: unknown) => {
      record('factory', `Couldn't remove the Local CI folder ${dir}: ${errText(e)}.`, { kind: 'error' });
    });
  }
  const missed = await markUnreported(o.sha, run.code ?? null);
  const how = run.code === 0 ? 'finished' : `ended (${run.code == null ? 'stopped' : `exit ${String(run.code)}`})`;
  tell(
    o.card,
    `local CI ${how} on ${o.sha.slice(0, 7)}${missed.length ? `; marked ${missed.join(', ')} as errors` : ''}`,
  );
  if (run.code !== 0 || missed.length)
    record('factory', `Local CI ${how} on ${forWhat(o)}.`, { card: o.card || null, kind: 'error' });
  save();
}

function exec(
  cmd: string,
  cwd: string,
  log: string,
  timeout: number,
  o: { sha: string; branch: string; pr: number; gatePassed: string[]; gateSha: string; only: string[] },
) {
  return new Promise<number | null>((ok) => {
    fs.appendFileSync(log, `$ ${cmd}\n`);
    const child = spawn('sh', ['-c', cmd], {
      cwd,
      detached: true,
      env: {
        ...process.env,
        FACTORY_CI: '1',
        FACTORY_SHA: o.sha,
        FACTORY_BRANCH: o.branch,
        FACTORY_PR: String(o.pr),
        FACTORY_REPO: cfg.repo,
        // The Gate A commands that passed on exactly this code, one per line: the command may skip them.
        FACTORY_GATE_PASSED: o.gatePassed.join('\n'),
        FACTORY_GATE_SHA: o.gateSha,
        // On a rerun, the required checks that failed before, space-separated: the command may run only those.
        FACTORY_CI_ONLY: o.only.join(' '),
      },
    });
    const timer = setTimeout(() => {
      fs.appendFileSync(log, `\nlocal CI stopped after ${String(timeout / 60_000)} minutes\n`);
      try {
        if (child.pid) process.kill(-child.pid, 'SIGTERM'); // the whole group: docker, npm and the rest
      } catch {
        /* already gone */
      }
    }, timeout);
    const write = (b: Buffer) => fs.appendFileSync(log, b);
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', (e) => {
      clearTimeout(timer);
      fs.appendFileSync(log, `\n${errText(e)}\n`);
      ok(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      ok(code);
    });
  });
}

/** Posts an `error` status for each required check the run did not finish reporting. Returns their names. */
async function markUnreported(sha: string, code: number | null): Promise<string[]> {
  const base = `repos/${cfg.repo}/commits/${sha}/statuses`;
  let list: { context: string; state: string }[] = [];
  try {
    list = JSON.parse((await gh('api', `${base}?per_page=100`)) || '[]') as typeof list;
  } catch {
    return [];
  }
  // The API lists the newest first: the first state seen for a context is its current one.
  const reported: Record<string, string> = {};
  for (const s of list) reported[s.context] ??= s.state;
  const missed = unreported(cfg.requiredChecks, reported);
  const why =
    code === 0 ? 'local CI finished without reporting this check' : 'local CI ended before this check finished';
  for (const context of missed)
    await gh(
      'api',
      '--method',
      'POST',
      `repos/${cfg.repo}/statuses/${sha}`,
      '-f',
      'state=error',
      '-f',
      `context=${context}`,
      '-f',
      `description=${why}`,
    ).catch(() => '');
  return missed;
}

/**
 * Gate B's failing lines for the Builder (ADR 0009): the local CI log of a red head, cut to the lines that say what
 * failed, with the log's path. The Builder never reads the whole log unless these are not enough. Null when there is
 * no log for the head.
 */
export function localCiFailing(sha: string, max = 150): string | null {
  let text: string;
  try {
    text = fs.readFileSync(logFileFor(sha), 'utf8');
  } catch {
    return null;
  }
  const lines = failingLines(text, max);
  if (!lines.length) return null;
  const all = text.split('\n').length;
  return `Gate B (local CI) failed on ${sha.slice(0, 7)}. ${lines.length < all ? `The ${String(lines.length)} failing lines of its ${String(all)}` : 'Its output'}:\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n\nThe whole log is \`${logFileFor(sha)}\`: read it only if the lines above are not enough.`;
}

/** What on the machine made local CI fail on this head (a full disk, Docker down), from its log; null for the code. */
export function localCiMachine(sha: string): string | null {
  try {
    return machineTrouble(fs.readFileSync(logFileFor(sha), 'utf8'));
  } catch {
    return null;
  }
}
