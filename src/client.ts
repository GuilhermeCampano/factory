// The board from the terminal: `factory status`, `run`, `stop`, `answer`, `say`, `auto` and `deploy` talk to the
// factory already running in this repo (its local API, the same one the board's page uses), so the owner can work
// without a browser. Nothing here acts on its own: each command is one thing the owner asked for, and a deploy shows
// what ships and waits for a yes, as the board's confirm box does. Pure apart from the fetch and the prompt it is given.
import fs from 'node:fs';
import path from 'node:path';

type Json = Record<string, unknown>;
/** A field the factory's API sends as text or a number, as text; anything else as nothing. */
const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
export type Fetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;
export interface Deps {
  fetch: Fetch;
  /** Asks the owner a yes/no question; null when there is no terminal to ask on. */
  ask: ((question: string) => Promise<boolean>) | null;
  env: NodeJS.ProcessEnv;
  /** Waits between reads of a running deploy (tests make it instant). */
  sleep: (ms: number) => Promise<void>;
  /** Prints a line now, for what a long command shows while it runs. */
  print: (line: string) => void;
}
type Out = { out: string[]; err: string[]; code: number };

export const CLIENT_COMMANDS = ['status', 'run', 'stop', 'answer', 'say', 'auto', 'deploy'] as const;

const USAGE = `Usage, with the factory running in this repo (\`factory\` in another terminal, or in the background):
  factory status [--json]                  every card by column, what waits for you first, and its questions
  factory run <n>                          start an Inbox card, or carry a paused one on
  factory stop <n>                         pause a card (its work is kept; \`factory run <n>\` carries it on)
  factory answer <n> <text...>             answer a card's stop, as on the board: "1a 2b", "approve", "a"
  factory say <n> <text...> [--interrupt]  message the agent working on the card (or the last one, resumed)
  factory auto [on|off]                    say whether Auto takes cards from the Inbox, or turn it on or off
  factory deploy                           every target and environment, and what each would ship
  factory deploy <target> <env> [--yes]    show what ships, ask, deploy, and follow it to the end`;

/** Where the running factory listens: FACTORY_PORT, else factory.json's port, else the default. */
export function portOf(root: string, env: NodeJS.ProcessEnv): number {
  if (env.FACTORY_PORT) return Number(env.FACTORY_PORT);
  try {
    const port = (JSON.parse(fs.readFileSync(path.join(root, 'factory.json'), 'utf8')) as Json).port;
    if (typeof port === 'number') return port;
  } catch {
    // no factory.json or not JSON: the default
  }
  return 4400;
}

class ApiError extends Error {}

function api(deps: Deps, base: string) {
  return async (route: string, body?: Json): Promise<Json> => {
    let r;
    try {
      r = await deps.fetch(`${base}${route}`, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'content-type': 'application/json' } : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ApiError(
        `No factory answers at ${base}: start it in this repo first (\`factory\`, or \`scripts/factory.sh\`).`,
      );
    }
    const data = (await r.json().catch(() => ({}))) as Json;
    if (!r.ok) throw new ApiError(typeof data.error === 'string' ? data.error : `The factory answered ${r.status}.`);
    return data;
  };
}

const num = (s: string | undefined) => (s && /^#?\d+$/.test(s) ? Number(s.replace('#', '')) : null);
const name = (c: Json) => `${c.code ? `${str(c.code)} ` : ''}#${str(c.number)} ${str(c.title)}`;

/** What a card waits for from the owner, in one line; empty when nothing. */
export function needs(c: Json): string {
  const w = c.waiting as Json | null;
  if (w) return `answer: ${str(w.title)}`;
  if (c.error) return `error: ${str(c.error)}`;
  if (c.paused) return 'paused: `factory run` carries it on';
  if (c.ready) return `merge PR #${str(c.pr)}`;
  return '';
}

/** The stop's questions as the owner answers them: numbered, options lettered, the recommended one marked. */
export function questionLines(w: Json): string[] {
  if (Array.isArray(w.lines) && w.lines.length) return w.lines.map(String);
  const qs = Array.isArray(w.questions) ? (w.questions as Json[]) : [];
  return qs.flatMap((q, i) => [
    `${String(i + 1)}. ${str(q.text)}`,
    ...(Array.isArray(q.options) ? q.options : []).map(
      (o, k) => `   ${String.fromCharCode(97 + k)}) ${str(o)}${q.recommended === k ? ' (recommended)' : ''}`,
    ),
  ]);
}

/** `factory status`: what needs the owner first, then each column with its cards. */
export function statusLines(board: Json): string[] {
  const cards = (Array.isArray(board.cards) ? board.cards : []) as Json[];
  const columns = (Array.isArray(board.columns) ? board.columns : []) as string[];
  const crew = (Array.isArray(board.crew) ? board.crew : []) as Json[];
  const out = [
    `${str(board.repo)} · Auto ${board.auto ? 'on' : 'off'} · ${str(board.inFlight ?? 0)} in flight${
      board.maxInFlight != null ? ` of ${str(board.maxInFlight)}` : ''
    } · $${Number(board.spentToday ?? 0).toFixed(2)} today`,
  ];
  if (board.loadError) out.push(`GitHub: ${str(board.loadError)}`);
  if (board.flightWait) out.push(str(board.flightWait));
  const mine = cards.filter((c) => c.column !== 'Done' && needs(c));
  const stops = (Array.isArray(board.deployStops) ? board.deployStops : []) as Json[];
  if (mine.length || stops.length) {
    out.push('', 'Needs you:');
    for (const c of mine) {
      out.push(`  ${name(c)} (${str(c.column)}): ${needs(c)}`);
      const w = c.waiting as Json | null;
      if (w) {
        out.push(
          ...questionLines(w).flatMap((l) =>
            l
              .split('\n')
              .filter(Boolean)
              .map((x) => `      ${x}`),
          ),
        );
        out.push(`      → factory answer ${str(c.number)} "…"`);
      }
    }
    for (const d of stops)
      out.push(
        `  ${str(d.targetName ?? d.target)} ${str(d.env)}: ${str(d.status)}, see the Deploy page or \`factory deploy\``,
      );
  }
  for (const col of columns) {
    const in_ = cards.filter((c) => c.column === col);
    if (!in_.length) continue;
    out.push('', `${col} (${String(in_.length)})`);
    for (const c of col === 'Inbox' ? in_.slice(0, 5) : in_) {
      const who = c.working
        ? ` · ${str(c.agent)}: ${str(c.last) || 'working'}`
        : c.queued
          ? ` · waits for the ${str(c.agent)}`
          : '';
      const pr = c.pr ? ` · PR #${str(c.pr)}` : '';
      out.push(`  ${name(c)}${pr}${who}`);
    }
    if (col === 'Inbox' && in_.length > 5) out.push(`  … and ${String(in_.length - 5)} more`);
  }
  const busy = crew.filter((a) => a.card != null);
  if (busy.length) out.push('', `Crew: ${busy.map((a) => `${str(a.name)} on #${str(a.card)}`).join(', ')}`);
  return out;
}

/** `factory deploy`: each target, each environment, and what it would ship. */
export function deployLines(view: Json): string[] {
  const targets = (Array.isArray(view.targets) ? view.targets : []) as Json[];
  if (!targets.length) return ['No deploy targets: add them under deploy.targets in factory.json, or on the board.'];
  const out: string[] = [];
  for (const t of targets) {
    out.push(`${str(t.name)} (${str(t.id)})${t.busy ? ' · deploying now' : ''}`);
    for (const e of (Array.isArray(t.envs) ? t.envs : []) as Json[]) {
      const pending = (Array.isArray(e.pending) ? e.pending : []) as Json[];
      out.push(
        `  ${str(e.name)}: runs ${e.sha ? str(e.sha).slice(0, 7) : 'nothing Factory deployed'}; ${
          pending.length ? `${String(pending.length)} change${pending.length === 1 ? '' : 's'} to ship` : 'up to date'
        } → factory deploy ${str(t.id)} ${str(e.name)}`,
      );
    }
    if (t.afterNote) out.push(`  ${str(t.afterNote)}`);
  }
  return out;
}

/** What the confirm box lists: the commit, the changes and the migrations. */
export function planLines(t: string, env: string, plan: Json): string[] {
  const pending = (Array.isArray(plan.pending) ? plan.pending : []) as Json[];
  const migrations = (Array.isArray(plan.migrations) ? plan.migrations : []) as string[];
  return [
    `Deploy ${t} to ${env} at ${str(plan.next) || str(plan.source).slice(0, 7)}:`,
    ...(pending.length
      ? pending.map(
          (p) => `  ${p.pr ? `PR #${str(p.pr)} ` : ''}${p.code ? `${str(p.code)} ` : ''}${str(p.title || p.subject)}`,
        )
      : ['  nothing new since its last deploy']),
    ...(migrations.length ? ['Database changes:', ...migrations.map((m) => `  ${m}`)] : []),
  ];
}

/** The command, as a function: the lines it prints and its exit code. */
export async function clientCli(cmd: string, argv: string[], root: string, deps: Deps): Promise<Out> {
  if (argv.includes('--help') || argv.includes('-h')) return { out: [USAGE], err: [], code: 0 };
  const call = api(deps, `http://127.0.0.1:${str(portOf(root, deps.env))}`);
  const bad = (why: string): Out => ({ out: [], err: [`factory ${cmd}: ${why}`, USAGE], code: 2 });
  const words = argv.filter((a) => !a.startsWith('--'));
  try {
    if (cmd === 'status') {
      const board = await call('/api/board');
      return { out: argv.includes('--json') ? [JSON.stringify(board, null, 2)] : statusLines(board), err: [], code: 0 };
    }
    if (cmd === 'auto') {
      const to = words[0];
      if (to && to !== 'on' && to !== 'off') return bad('say on or off');
      const r = to ? await call('/api/auto', { on: to === 'on' }) : await call('/api/board');
      return { out: [`Auto is ${r.auto ? 'on: it takes cards from the Inbox' : 'off'}.`], err: [], code: 0 };
    }
    if (cmd === 'run' || cmd === 'stop' || cmd === 'answer' || cmd === 'say') {
      const n = num(words[0]);
      if (n == null) return bad('name the card by its issue number');
      const text = words.slice(1).join(' ').trim();
      if ((cmd === 'answer' || cmd === 'say') && !text) return bad('say what');
      if (cmd === 'run') await call(`/api/run?n=${String(n)}`, {});
      if (cmd === 'stop') await call(`/api/stop?n=${String(n)}`, {});
      if (cmd === 'say') await call(`/api/message?n=${String(n)}`, { text, interrupt: argv.includes('--interrupt') });
      if (cmd === 'answer') {
        const card = ((await call('/api/board')).cards as Json[] | undefined)?.find((c) => c.number === n);
        if (!card?.waiting) return { out: [], err: [`#${String(n)} doesn't wait for an answer.`], code: 1 };
        await call(`/api/answer?n=${String(n)}`, { text });
      }
      const said = {
        run: `#${String(n)} carries on.`,
        stop: `#${String(n)} is paused. Its work is kept.`,
        answer: `Answered #${String(n)}: it carries on.`,
        say: `Sent to #${String(n)}'s agent.`,
      };
      return { out: [said[cmd]], err: [], code: 0 };
    }
    if (cmd === 'deploy') return await deploy(words, argv.includes('--yes'), call, deps);
    return bad('unknown command');
  } catch (e) {
    if (e instanceof ApiError) return { out: [], err: [e.message], code: 1 };
    throw e;
  }
}

async function deploy(
  words: string[],
  yes: boolean,
  call: (route: string, body?: Json) => Promise<Json>,
  deps: Deps,
): Promise<Out> {
  if (!words.length) return { out: deployLines(await call('/api/deploy')), err: [], code: 0 };
  const [target, env] = words;
  if (!target || !env) return { out: [], err: ['factory deploy: name the target and the environment', USAGE], code: 2 };
  const plan = await call(`/api/deploy/plan?target=${encodeURIComponent(target)}&env=${encodeURIComponent(env)}`);
  const lines = planLines(target, env, plan);
  if (!yes) {
    if (!deps.ask)
      return {
        out: lines,
        err: ['Nothing deployed: there is no terminal to confirm on. Add --yes to deploy this.'],
        code: 1,
      };
    for (const l of lines) deps.print(l);
    if (!(await deps.ask('Deploy this? [y/N] '))) return { out: ['Nothing deployed.'], err: [], code: 1 };
  } else for (const l of lines) deps.print(l);
  // The commit the plan showed: the factory refuses it if the base branch moved since.
  const started = await call('/api/deploy', { target, env, sha: plan.source, confirm: true });
  const id = str(started.id);
  deps.print(`Deploying (${id})…`);
  const said = new Map<string, string>();
  for (;;) {
    const d = await call(`/api/deploy/log?id=${encodeURIComponent(id)}`);
    for (const st of (Array.isArray(d.steps) ? d.steps : []) as Json[]) {
      const key = str(st.name);
      const status = str(st.status);
      if (status === 'todo' || said.get(key) === status) continue;
      said.set(key, status);
      deps.print(`  ${status === 'ok' ? '✓' : status === 'no' ? '✗' : '…'} ${key}`);
    }
    if (d.status !== 'running') {
      const done = d.status === 'ok';
      return {
        out: [
          done ? `Deployed ${target} to ${env}.` : `The deploy ${str(d.status)}: ${str(d.reason) || 'see the board'}.`,
        ],
        err: [],
        code: done ? 0 : 1,
      };
    }
    await deps.sleep(3000);
  }
}
