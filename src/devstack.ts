// The dev stack the Verifier checks screens against. `devServer` may be one command the Verifier starts itself (as
// before), or a stack the factory runs for it: services, each with a command, extra env and a readiness URL. Each
// service gets a free port of its own (`{port}` in its command, env and URL; `{port:<name>}` for another service's),
// so a card never takes the owner's ports or another card's. The factory starts the stack before the Verifier, waits
// for every URL, tells the Verifier where each service is, and stops the whole stack afterwards, even on failure.
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';

export interface Service {
  name: string;
  run: string;
  env?: Record<string, string>;
  ready: string;
}
export interface StackConfig {
  services: Service[];
  /** How long to wait for every URL, in seconds (default 120). */
  timeoutSec?: number;
}
export type DevServer = string | StackConfig;

export const isStack = (d: unknown): d is StackConfig =>
  !!d && typeof d === 'object' && Array.isArray((d as StackConfig).services);

/** A port nothing listens on right now, from the system. */
export function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = net.createServer();
    s.unref();
    s.on('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => (typeof a === 'object' && a ? ok(a.port) : fail(new Error('no port'))));
    });
  });
}

/** `{port}` is the service's own port, `{port:<name>}` another service's. */
export function fill(text: string, own: string, ports: Record<string, number>): string {
  return text.replace(/\{port(?::([\w-]+))?\}/g, (m, name?: string) => {
    const p = ports[name ?? own];
    return p === undefined ? m : String(p);
  });
}

/** The services with their ports filled in: what each runs, with which env, and the URL that says it is up. */
export function plan(stack: StackConfig, ports: Record<string, number>) {
  return stack.services.map((s) => ({
    name: s.name,
    port: ports[s.name] ?? 0,
    run: fill(s.run, s.name, ports),
    env: Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, fill(v, s.name, ports)])),
    ready: fill(s.ready, s.name, ports),
  }));
}

export interface Running {
  services: { name: string; port: number; ready: string }[];
  /** The last lines each service printed, for a stop when it fails. */
  log: () => string;
  stop: () => Promise<void>;
}

const TAIL = 40;

/** Starts the stack in `cwd`, waits for every readiness URL, and returns it running; stops it and throws if it fails. */
export async function startStack(
  stack: StackConfig,
  cwd: string,
  baseEnv: NodeJS.ProcessEnv,
  opts: { fetchFn?: typeof fetch; pollMs?: number } = {},
): Promise<Running> {
  const ports: Record<string, number> = {};
  for (const s of stack.services) ports[s.name] = await freePort();
  const services = plan(stack, ports);
  const lines: string[] = [];
  const procs: ChildProcess[] = [];
  const exited = new Map<string, number | null>();
  const add = (name: string) => (d: Buffer) => {
    for (const l of String(d).split('\n').filter(Boolean)) lines.push(`${name}: ${l}`);
    if (lines.length > TAIL * 4) lines.splice(0, lines.length - TAIL * 4);
  };
  const running: Running = {
    services: services.map(({ name, port, ready }) => ({ name, port, ready })),
    log: () => lines.slice(-TAIL).join('\n'),
    stop: () => stopAll(procs),
  };
  try {
    for (const s of services) {
      // Its own process group, so stopping it stops whatever the command started (a dev server and its watchers).
      const p = spawn('sh', ['-c', s.run], {
        cwd,
        env: { ...baseEnv, ...s.env, PORT: String(s.port) },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      procs.push(p);
      p.stdout.on('data', add(s.name));
      p.stderr.on('data', add(s.name));
      p.on('exit', (code) => exited.set(s.name, code));
    }
    const deadline = Date.now() + (stack.timeoutSec ?? 120) * 1000;
    const f = opts.fetchFn ?? fetch;
    for (const s of services) {
      for (;;) {
        if (exited.has(s.name))
          throw new Error(`${s.name} exited (code ${String(exited.get(s.name))}) before ${s.ready} answered`);
        const ok = await f(s.ready, { signal: AbortSignal.timeout(2000) })
          .then((r) => r.status < 500)
          .catch(() => false);
        if (ok) break;
        if (Date.now() > deadline)
          throw new Error(`${s.name} did not answer at ${s.ready} within ${String(stack.timeoutSec ?? 120)} s`);
        await new Promise((r) => setTimeout(r, opts.pollMs ?? 500));
      }
    }
    return running;
  } catch (e) {
    const log = running.log();
    await running.stop();
    throw new Error(`${e instanceof Error ? e.message : String(e)}${log ? `\n\nLast lines:\n${log}` : ''}`, {
      cause: e,
    });
  }
}

/** SIGTERM to each service's process group, SIGKILL after 5 s for any still running. */
async function stopAll(procs: ChildProcess[]) {
  const alive = (p: ChildProcess) => p.exitCode === null && p.signalCode === null;
  const kill = (p: ChildProcess, sig: NodeJS.Signals) => {
    try {
      if (p.pid) process.kill(-p.pid, sig);
    } catch {
      /* already gone */
    }
  };
  const live = procs.filter(alive);
  live.forEach((p) => kill(p, 'SIGTERM'));
  const deadline = Date.now() + 5000;
  while (live.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  live.filter(alive).forEach((p) => kill(p, 'SIGKILL'));
}

/** What the Verifier is told about the stack the factory runs for it. */
export function describeStack(r: Running): string {
  return [
    'The factory started the dev stack for you and stops it afterwards; do not start or stop it yourself:',
    ...r.services.map((s) => `- ${s.name}: port ${String(s.port)}, ready at ${s.ready}`),
  ].join('\n');
}
