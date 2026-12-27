// CI on the base branch's head: whether the commit a deploy would ship passed the required checks, and a way to run
// them on it. A repo whose CI does not run on a merge (Saolora's runs nightly and by hand) would otherwise deploy a
// commit nothing tested. The terminal board's Deploy screen shows it first and offers "Run CI on main" until it passes.
// Runs with local CI when it is on (src/localcirun.ts), else starts `handoff.ci`, the workflow already named for
// hand-offs. Only the owner starts it.
import { checksOf, mainCiOf, type RestRun, type RestStatus } from './cifix.js';
import { cfg } from './config.js';
import { fetchBase, headSha } from './deployer.js';
import { gh } from './github.js';
import { localCiBusy, queueLocalCi } from './localcirun.js';
import { state } from './state.js';
import { errText } from './types.js';

export type MainCiState = 'passing' | 'failing' | 'pending' | 'none' | 'incomplete';
export interface MainCi {
  base: string;
  sha: string;
  state: MainCiState;
  /** Each counted check, newest run of each: its name and SUCCESS, FAILURE, PENDING and so on. */
  checks: { name: string; status: string }[];
  /** `incomplete`: the required checks that never reported on it. */
  missing?: string[];
  /** A run the owner started is on its way: queued or running, before its checks report. */
  running: boolean;
  /** How "Run CI" runs it here; null when nothing can (no local CI and no `handoff.ci`). */
  via: 'local' | 'workflow' | null;
  error?: string;
}

const via = (): MainCi['via'] => (cfg.localCi ? 'local' : cfg.handoff?.ci ? 'workflow' : null);
const started = new Map<string, number>(); // sha -> when the owner started a workflow run on it
// GitHub's answers for a head, kept 30 s: an open Deploy screen reads this on every board event.
const keepMs = () => Number(process.env.FACTORY_CI_MAIN_MS ?? '') || 30_000;
let kept: { sha: string; at: number; v: Pick<MainCi, 'state' | 'checks' | 'missing' | 'error'> } | null = null;

/** CI on the base branch's head, read now (GitHub's answer at most 30 s old). */
export async function readMainCi(): Promise<MainCi> {
  await fetchBase();
  const sha = await headSha();
  const out: MainCi = { base: cfg.base, sha, state: 'none', checks: [], running: false, via: via() };
  if (!sha) return { ...out, error: `origin/${cfg.base} could not be read.` };
  if (kept?.sha !== sha || Date.now() - kept.at > keepMs()) kept = { sha, at: Date.now(), v: await readChecks(sha) };
  Object.assign(out, kept.v);
  // A workflow run takes a while to report its first check: until one does (the head still reads none, or the old
  // failure), it counts as running for three minutes after the start.
  const at = started.get(sha);
  const reported = out.state === 'pending' || out.state === 'passing';
  out.running = localCiBusy(sha) || (!!at && Date.now() - at < 180_000 && !reported);
  return out;
}

async function readChecks(sha: string): Promise<Pick<MainCi, 'state' | 'checks' | 'missing' | 'error'>> {
  const out: Pick<MainCi, 'state' | 'checks' | 'missing' | 'error'> = { state: 'none', checks: [] };
  try {
    const [runs, statuses] = await Promise.all([
      gh('api', `repos/${cfg.repo}/commits/${sha}/check-runs?per_page=100`).then(
        (t) => (JSON.parse(t || '{}') as { check_runs?: RestRun[] }).check_runs ?? [],
      ),
      gh('api', `repos/${cfg.repo}/commits/${sha}/statuses?per_page=100`).then(
        (t) => JSON.parse(t || '[]') as RestStatus[],
      ),
    ]);
    Object.assign(out, mainCiOf(checksOf(runs, statuses), cfg.requiredChecks, !!cfg.localCi));
  } catch (e) {
    out.error = `GitHub did not answer: ${errText(e)}`;
  }
  return out;
}

/** "Run CI on main": local CI on the head, or `handoff.ci` dispatched on the base branch. Throws what stops it. */
export async function runMainCi(): Promise<{ sha: string; via: 'local' | 'workflow' }> {
  const how = via();
  if (!how)
    throw new Error('Nothing runs CI here: turn local CI on, or name the CI workflow in factory.json `handoff.ci`.');
  await fetchBase(true);
  const sha = await headSha();
  if (!sha) throw new Error(`origin/${cfg.base} could not be read.`);
  // Once per head while it runs: a second press would start a second run of the same commit.
  const at = started.get(sha);
  if (localCiBusy(sha) || (at && Date.now() - at < 180_000))
    throw new Error(`CI is already running on ${sha.slice(0, 7)}.`);
  kept = null;
  const now = await readMainCi();
  if (now.state === 'pending') throw new Error(`CI is already running on ${sha.slice(0, 7)}.`);
  if (how === 'local') {
    // A head that ran before runs again: the owner asked, maybe after fixing what made it fail outside the code.
    if (state.localCi?.[sha])
      state.localCi = Object.fromEntries(Object.entries(state.localCi).filter(([k]) => k !== sha));
    queueLocalCi({ card: 0, pr: 0, sha, branch: cfg.base });
    kept = null;
    return { sha, via: how };
  }
  await gh(
    'api',
    '--method',
    'POST',
    `repos/${cfg.repo}/actions/workflows/${encodeURIComponent(cfg.handoff?.ci ?? '')}/dispatches`,
    '-f',
    `ref=${cfg.base}`,
  );
  started.set(sha, Date.now());
  kept = null;
  return { sha, via: how };
}
