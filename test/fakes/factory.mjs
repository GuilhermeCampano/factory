// Starts the factory on fakes for a test: a real git repo with a bare origin, the fake `gh` (gh.mjs) and the
// scripted Agent SDK (sdk.mjs). Shared by the pipeline tests and the board's browser tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';

const FAKES = import.meta.dirname;
const SERVER = path.join(import.meta.dirname, '../../dist/server.js');
// Ports above 10080 avoid the ones fetch refuses as "bad port" (5060 and 5061 failed a CI run) and stay below
// Linux's ephemeral range (32768+).
let nextPort = 20000 + (process.pid % 500) * 20;
// Test files run in parallel, so a port picked from this process's window can already be taken by another
// file's server: skip any port that will not bind.
const free = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
async function freePort() {
  for (;;) {
    const port = nextPort++;
    if (await free(port)) return port;
  }
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

// A repo with one open issue per entry of `issues`, the crew scripted by `script`, and the factory serving it.
export async function factory(
  script,
  {
    issues = [{ number: 1, title: 'Sort the list', labels: [] }],
    maxFixRounds = 2,
    inboxLabel = '',
    cards,
    gh = {},
    config = {},
    local = null, // factory.local.json, this machine's settings (gitignored), when set
    env = {},
    seed = [], // shell commands run in the repo before its first commit, e.g. files the base branch holds
    port: fixedPort, // a port to serve on (npm run sim); a free one when unset
  } = {},
) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-pipe-'));
  const origin = path.join(tmp, 'origin.git'),
    proj = path.join(tmp, 'proj'),
    bin = path.join(tmp, 'bin');
  const ghDir = path.join(tmp, 'gh');
  for (const d of [bin, ghDir]) fs.mkdirSync(d);
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, proj);
  for (const [k, v] of [
    ['user.email', 'test@example.com'],
    ['user.name', 'Test'],
  ])
    git(proj, 'config', k, v);
  fs.writeFileSync(path.join(proj, 'README.md'), '# app\n');
  fs.writeFileSync(path.join(proj, '.gitignore'), '.factory/\nfactory.local.json\n');
  if (local) fs.writeFileSync(path.join(proj, 'factory.local.json'), JSON.stringify(local));
  fs.writeFileSync(
    path.join(proj, 'factory.json'),
    // Lanes off: the fake Builders stand for a code change by touching README.md, which the shipped light lane would
    // send past Review and Verify. test/lanes.test.mjs passes `lanes: {}` for the factory's own.
    JSON.stringify({
      repo: 'me/app',
      base: 'main',
      verify: ['npm test'],
      maxFixRounds,
      inboxLabel,
      lanes: { light: [], noVerify: [] },
      ...config,
    }),
  );
  for (const command of seed) execFileSync('sh', ['-c', command], { cwd: proj });
  git(proj, 'add', '.');
  git(proj, 'commit', '-q', '-m', 'init');
  git(proj, 'push', '-q', 'origin', 'main');
  fs.symlinkSync(path.join(FAKES, 'gh.mjs'), path.join(bin, 'gh'));
  fs.writeFileSync(
    path.join(ghDir, 'state.json'),
    JSON.stringify({ repo: 'me/app', issues: issues.map((i) => ({ body: '', comments: [], ...i })), prs: {}, ...gh }),
  );
  // Cards the factory already holds when it starts (its .factory/state.json).
  if (cards) {
    fs.mkdirSync(path.join(proj, '.factory'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.factory/state.json'), JSON.stringify({ cards }));
  }
  const scriptFile = path.join(tmp, 'script.json'),
    agentLog = path.join(tmp, 'agents.jsonl');
  fs.writeFileSync(scriptFile, JSON.stringify(script));
  fs.writeFileSync(agentLog, '');
  let port = fixedPort ?? (await freePort());
  const start = () =>
    spawn(process.execPath, ['--import', path.join(FAKES, 'register.mjs'), SERVER, proj], {
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        ...env,
        FACTORY_PORT: String(port),
        FAKE_GH: ghDir,
        FAKE_AGENT_SCRIPT: scriptFile,
        FAKE_AGENT_LOG: agentLog,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  let server;
  const up = async () => {
    server = start();
    let stderr = '';
    server.stderr.on('data', (d) => (stderr += d));
    await new Promise((ok, fail) => {
      server.stdout.on('data', (d) => String(d).includes('http://') && ok());
      server.on('exit', () => fail(new Error(`server exited: ${stderr}`)));
    });
  };
  // The port was free when probed, but another test file's server can take it before this one binds: pick another.
  for (let tries = 0; ; tries++) {
    try {
      await up();
      break;
    } catch (e) {
      if (tries > 4 || !/EADDRINUSE/.test(e.message)) throw e;
      port = await freePort();
    }
  }
  const api = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return r.json();
  };
  const ghState = () => JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8'));
  const f = {
    url: `http://127.0.0.1:${port}`,
    api,
    ghState,
    // Holds the fake gh's lock (gh.mjs) while it changes the state, so a call the factory makes meanwhile keeps its write.
    setGh: (fn) => {
      const lock = path.join(ghDir, 'state.lock');
      for (let i = 0; ; i++) {
        try {
          fs.mkdirSync(lock);
          break;
        } catch (e) {
          if (e.code !== 'EEXIST' || i > 2000) throw e;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
      }
      try {
        const s = ghState();
        fn(s);
        fs.writeFileSync(path.join(ghDir, 'state.json.t'), JSON.stringify(s));
        fs.renameSync(path.join(ghDir, 'state.json.t'), path.join(ghDir, 'state.json'));
      } finally {
        fs.rmSync(lock, { recursive: true, force: true });
      }
    },
    sessions: () =>
      fs
        .readFileSync(agentLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    // What agents ran through Bash (an answer's `run`), with whether a hook refused it and how it exited.
    ran: () =>
      fs.existsSync(`${agentLog}.ran.jsonl`)
        ? fs
            .readFileSync(`${agentLog}.ran.jsonl`, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l))
        : [],
    origin,
    proj,
    left: () => JSON.parse(fs.readFileSync(scriptFile, 'utf8')),
    card: (n = 1) => api('GET', `/api/card?n=${n}`),
    run: (n = 1) => api('POST', `/api/run?n=${n}`, {}),
    answer: (text, n = 1) => api('POST', `/api/answer?n=${n}`, { text }),
    // Wait until the card reaches `want` (a stage name, or a predicate on the card), failing on an error.
    until: async (want, n = 1) => {
      const ok = typeof want === 'function' ? want : (c) => c.stage === want && !c.working;
      for (let i = 0; i < 200; i++) {
        const c = await f.card(n);
        if (ok(c)) return c;
        if (c.error) throw new Error(`card #${n} failed: ${c.error}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`card #${n} never got there: ${JSON.stringify(await f.card(n))}`);
    },
    // A stop shows on the board before its comment and label reach GitHub: wait for those too.
    stopped: async (title, n = 1) => {
      const c = await f.until((c) => c.waiting?.title === title && !c.working, n);
      await f.eventually(() =>
        ghState()
          .issues.find((i) => i.number === n)
          .labels.includes('factory:needs-human'),
      );
      return c;
    },
    // Waits up to `ms` (5 s) for a condition, checking every 50 ms.
    eventually: async (ok, ms = 5000) => {
      for (let i = 0; i < ms / 50 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 50));
      assert.ok(await ok());
    },
    comments: (n = 1) =>
      ghState()
        .issues.find((i) => i.number === n)
        .comments.map((c) => c.body),
    // Another factory started on the same repo, while this one runs: resolves with its exit code and stderr.
    second: () =>
      new Promise((ok) => {
        const p = start();
        let err = '';
        p.stderr.on('data', (d) => (err += d));
        p.on('exit', (code) => ok({ code, stderr: err }));
      }),
    stateFile: path.join(proj, '.factory/state.json'),
    // factory.json as it is on disk now.
    config: () => JSON.parse(fs.readFileSync(path.join(proj, 'factory.json'), 'utf8')),
    // factory.local.json as it is on disk now, null when there is none.
    localConfig: () => {
      const file = path.join(proj, 'factory.local.json');
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    },
    // Changes factory.json on disk, as the owner would by hand.
    setConfig: (fn) => {
      const file = path.join(proj, 'factory.json');
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      fn(c);
      fs.writeFileSync(file, JSON.stringify(c));
    },
    // Every gh call so far, as its argument list.
    ghCalls: () =>
      fs
        .readFileSync(path.join(ghDir, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    // Kill the server the hard way (as a crash or a closed laptop would), then start it again on the same repo.
    restart: async () => {
      const gone = new Promise((r) => server.once('exit', r));
      server.kill('SIGKILL');
      await gone;
      await up();
    },
    // Stop the server (as a crash would) and leave it down until `up()`.
    down: async () => {
      const gone = new Promise((r) => server.once('exit', r));
      server.kill('SIGKILL');
      await gone;
    },
    up,
    // Stop the server and wait for it to exit before removing its folder.
    close: async () => {
      if (server.exitCode === null && server.signalCode === null) {
        const gone = new Promise((r) => server.once('exit', r));
        server.kill();
        await gone;
      }
      // A git process the server started can outlive it by a moment and add files while the folder goes: try again.
      for (let i = 0; ; i++) {
        try {
          fs.rmSync(tmp, { recursive: true, force: true });
          return;
        } catch (e) {
          if (e.code !== 'ENOTEMPTY' || i === 20) throw e;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    },
  };
  return f;
}
