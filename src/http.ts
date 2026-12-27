// The board's HTTP server: the static pages, the live event stream and the JSON routes. Local only.
import { gateLogFor } from './gaterun.js';
import http from 'node:http';
import { checksOf, toLines } from './checks.js';
import { isStack } from './devstack.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { CREW, errText, isAgent, type AgentName, type Card } from './types.js';
import {
  CONFIG_DEFAULTS,
  CONFIG_FILE,
  HERE,
  LOCAL_CONFIG_FILE,
  ROOT,
  cfg,
  readConfigFiles,
  readJson,
  sh,
  writeConfig,
} from './config.js';
import { LOCAL_FILE, LOCAL_KEYS, localKeysIn, mergeConfig, splitConfig } from './localconfig.js';
import { agents, applyCrew, evidenceDir, readEvidence, wakeWaiting } from './crew.js';
import { otherShots } from './evidence.js';
import { EDITABLE, checkSettings } from './settings.js';
import { readMainCi, runMainCi } from './mainci.js';
import { KINDS, WHO, readActivity, record, type Kind, type Who } from './activity.js';
import { answerStop } from './stops.js';
import { auto, broadcast, card, clients, emit, live, readLog, save, setAuto, state } from './state.js';
import { boardView, cardView } from './views.js';
import { artifactLink, withArtifactLink } from './publish.js';
import { noEvidencePage, reportPage, type ReportRecord } from './report.js';
import { runAgent } from './runner.js';
import { drive, driving, liveRun } from './pipeline.js';
import { move } from './transitions.js';
import { liveRefusal } from './journey.js';
import { epics, gh, issues, repo } from './github.js';
import { epicDoc } from './epicdoc.js';
import { estimate, sayEstimate, spendBySetting, type Setting } from './costs.js';
import { inboxCards, loadError, read, tick } from './loop.js';
import { triage } from './triage.js';
import {
  deployLog,
  deployTargets,
  deployView,
  handled,
  isDeploying,
  nextFor,
  rollbackPlan,
  startDeploy,
  startRollback,
  stopDeploy,
} from './deployer.js';
import { keepRelease } from './watcher.js';
import { putTarget, refusal, type DeployConfig } from './deploy.js';
import { untriaged } from './rating.js';

// A setting as the Activity page says it: `crew.builder.model` is "the Builder's model".
const SETTING: Record<string, string> = {
  base: 'base branch',
  inboxLabel: 'Inbox label',
  setup: 'setup',
  verify: 'verify commands',
  devServer: 'dev server',
  dailyBudgetUsd: 'daily budget',
  cardBudgetUsd: 'card budget',
  maxInFlight: 'cards in flight',
  maxFixRounds: 'fix rounds',
  permissionMode: 'permissions',
  highImpact: 'high impact areas',
};
const settingName = (k: string) => {
  const [, agent = '', f = ''] = k.split('.');
  return k.startsWith('crew.')
    ? `the ${agent.charAt(0).toUpperCase()}${agent.slice(1)}'s ${f === 'limit' ? 'cards at once' : f}`
    : (SETTING[k] ?? k);
};
const defaultsOf = () =>
  Object.fromEntries(CREW.map((n) => [n, agents[n].defaults])) as unknown as Record<
    AgentName,
    { model: string; effort: string; limit: number }
  >;
// What a field falls back to when the file leaves it out (config.ts's defaults).
const DEFAULTS: Record<string, unknown> = { ...CONFIG_DEFAULTS };
const settingsView = () => ({
  ...cfg,
  // Checks as the board edits them: one per line, `[paths] command` for a scoped one.
  setup: toLines(checksOf(cfg.setup)),
  verify: toLines(checksOf(cfg.verify)),
  devServer: isStack(cfg.devServer)
    ? `stack: ${cfg.devServer.services.map((x) => x.name).join(', ')} (set in factory.json)`
    : cfg.devServer,
  editable: EDITABLE,
  // Where a save goes: these fields to factory.local.json (this machine), the rest to factory.json.
  localFile: LOCAL_FILE,
  localKeys: LOCAL_KEYS,
  inProject: localKeysIn(readConfigFiles().project),
  crew: CREW.map((name) => ({
    name,
    model: agents[name].model,
    effort: agents[name].effort,
    limit: agents[name].limit,
    defaults: agents[name].defaults,
    tools: agents[name].tools,
    skills: agents[name].skills,
    mcp: agents[name].mcp,
  })),
});
export const HOSTS = new Set([`localhost:${cfg.port}`, `127.0.0.1:${cfg.port}`]);
export const json = (res: http.ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
// The page posts small JSON bodies; each route reads only the fields it needs. A body that isn't a JSON object, or
// is over 256 kB, is refused (the route answers 500 with the reason) instead of throwing outside the route.
export const readBody = (req: http.IncomingMessage) =>
  new Promise<Record<string, unknown>>((ok, fail) => {
    let s = '';
    req.on('data', (d: Buffer) => {
      s += String(d);
      if (s.length > 256 << 10) {
        fail(new Error('The request is too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        const v: unknown = s ? JSON.parse(s) : {};
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('Send a JSON object.');
        ok(v as Record<string, unknown>);
      } catch (e) {
        fail(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
// Preact, Mermaid, highlight.js and the fonts, from the factory's own install: the board draws the same with no network, and
// nothing is loaded from a CDN. Preact's version is pinned exactly in package.json; the board's import map names
// these paths.
const require = createRequire(import.meta.url);
const preactDir = path.dirname(require.resolve('preact/package.json'));
export const VENDOR: Record<string, string> = {
  '/vendor/mermaid.min.js': require.resolve('mermaid/dist/mermaid.min.js'),
  '/vendor/preact.mjs': path.join(preactDir, 'dist/preact.mjs'),
  '/vendor/preact-hooks.mjs': path.join(preactDir, 'hooks/dist/hooks.mjs'),
  // Their source maps, for the browser's developer tools.
  '/vendor/preact.mjs.map': path.join(preactDir, 'dist/preact.mjs.map'),
  '/vendor/hooks.mjs.map': path.join(preactDir, 'hooks/dist/hooks.mjs.map'),
};
const FONT_PACKAGES: Record<string, string[]> = {
  'atkinson-hyperlegible-next': ['400', '700', '800'],
  'atkinson-hyperlegible-mono': ['400'],
};
const fontDir = (pkg: string) => path.dirname(require.resolve(`@fontsource/${pkg}/package.json`));
let fontCss = '';
/** One stylesheet with every weight the board uses, its files served from /vendor/fonts/<package>/. */
export function fontsCss(): string {
  if (!fontCss)
    fontCss = Object.entries(FONT_PACKAGES)
      .flatMap(([pkg, weights]) =>
        weights.map((w) =>
          fs
            .readFileSync(path.join(fontDir(pkg), `${w}.css`), 'utf8')
            .replaceAll('url(./files/', `url(/vendor/fonts/${pkg}/`)
            // Served from this machine, the fonts arrive at once: wait for them instead of swapping, so text never
            // reflows and moves the header and board a moment after the first paint.
            .replaceAll('font-display: swap', 'font-display: block'),
        ),
      )
      .join('\n');
  return fontCss;
}
/** A font file of one of FONT_PACKAGES, or null: the name is checked, so no path leaves the package. */
export function fontFile(pathname: string): string | null {
  const m = /^\/vendor\/fonts\/([a-z-]+)\/([a-z0-9-]+\.woff2?)$/.exec(pathname);
  const [, pkg, name] = m ?? [];
  if (!pkg || !name || !(pkg in FONT_PACKAGES)) return null;
  const file = path.join(fontDir(pkg), 'files', name);
  return fs.existsSync(file) ? file : null;
}
/** The page with the repo's name already in its header, so the header does not move when the board first loads. */
export function withRepo(page: string, repo: string): string {
  const safe = repo.replace(/[^\w./-]/g, '');
  return page.replace(
    '<a class="repo" id="repo" target="_blank" rel="noopener" title="Open the repo on GitHub"></a>',
    `<a class="repo" id="repo" target="_blank" rel="noopener" title="Open the repo on GitHub" href="https://github.com/${safe}">${safe}</a>`,
  );
}
export const STATIC: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/sw.js': ['sw.js', 'text/javascript'],
};

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse, n: number, url: URL) => unknown;
/**
 * Who a message to a card goes to when no agent is running on it: the Builder on a card stuck after its fix rounds (its
 * stop asks what the Builder should do, and the last agent there is often the Verifier), else the last agent that ran.
 */
export function talkTo(c: Card): AgentName | undefined {
  if (c.waiting?.title.startsWith('stuck after') && c.sessions.builder) return 'builder';
  return c.lastAgent && c.sessions[c.lastAgent] ? c.lastAgent : undefined;
}

export const routes: Record<string, Handler> = {
  'GET /api/board': (req, res) => json(res, 200, boardView()),
  // What factory.json and agents/*.md set, for the board's Settings page.
  'GET /api/settings': (req, res) => json(res, 200, settingsView()),
  // A change from Settings: checked against schemas/factory.schema.json with the rest of both files, then written
  // (the machine's fields to factory.local.json, the project's to factory.json) and used from the next step on (the
  // next session an agent starts, the next card Auto takes). A machine field factory.json still held moves out of it.
  'POST /api/settings': async (req, res) => {
    const files = readConfigFiles();
    const file = mergeConfig(files.project, files.local);
    const { errors, next, changed } = checkSettings(file, await readBody(req), defaultsOf());
    if (!next) {
      const n = Object.keys(errors).length;
      return json(res, 400, { error: `Fix ${n === 1 ? '1 field' : `${n} fields`} to save.`, errors });
    }
    if (changed.length) {
      const { project, local: own } = splitConfig(next);
      const local = '$schema' in files.local ? { $schema: files.local.$schema, ...own } : own;
      if (JSON.stringify(project) !== JSON.stringify(files.project)) writeConfig(project);
      if (JSON.stringify(local) !== JSON.stringify(files.local)) writeConfig(local, LOCAL_CONFIG_FILE);
      for (const k of EDITABLE) (cfg as unknown as Record<string, unknown>)[k] = next[k] ?? DEFAULTS[k];
      cfg.crew = next.crew as typeof cfg.crew;
      applyCrew();
      wakeWaiting(); // a raised limit lets a waiting card start now
      record('you', `Changed settings: ${changed.map(settingName).join(', ')}.`, { kind: 'decision' });
      broadcast({ type: 'board' });
    }
    json(res, 200, { ...settingsView(), changed });
  },
  // What an unsaved change to the crew's models and effort would cost per story, from the stage logs of past stories.
  'POST /api/estimate': async (req, res) => {
    const body = await readBody(req);
    const current = Object.fromEntries(
      CREW.map((n) => [n, { model: agents[n].model, effort: agents[n].effort }]),
    ) as Record<string, Setting>;
    const draft: Record<string, Setting> = {};
    const crew = (body.crew ?? {}) as Record<string, Partial<Setting>>;
    for (const n of CREW) {
      const d = crew[n];
      if (d && typeof d === 'object')
        draft[n] = {
          model: typeof d.model === 'string' ? d.model : agents[n].model,
          effort: typeof d.effort === 'string' ? d.effort : agents[n].effort,
        };
    }
    const spend = spendBySetting(
      Object.values(state.cards).map((c) => c.timeline),
      current,
    );
    const lines = estimate(spend, current, draft);
    json(res, 200, { lines, text: sayEstimate(lines) });
  },
  'GET /api/card': (req, res, n) => json(res, 200, cardView(n)),
  // Triage every Inbox card that lacks a priority, size or type, in one Planner session (answers when it is done).
  'POST /api/triage': async (req, res) => {
    const list = inboxCards().filter(untriaged);
    record('you', `Asked for triage of ${String(list.length)} Inbox ${list.length === 1 ? 'card' : 'cards'}.`, {
      kind: 'decision',
    });
    json(res, 200, await triage(list));
  },
  // Activity, newest first: ?card=<n>, ?who=<agent|you|factory> and ?kind=<decision|deploy|error|stop|work> narrow it.
  'GET /api/activity': (req, res, n, url) => {
    const q = url.searchParams;
    const who = q.get('who') ?? undefined,
      kind = q.get('kind') ?? undefined;
    const entries = readActivity({
      card: q.get('card') ? Number(q.get('card')) : undefined,
      who: WHO.includes(who as Who) ? (who as Who) : undefined,
      kind: KINDS.includes(kind as Kind) ? (kind as Kind) : undefined,
    });
    // Each card's code and title, from the factory's own record or the open issues.
    const about = (c: number | null) => {
      if (c === null) return { code: '', title: '' };
      const x = state.cards[c] ?? issues.find((i) => i.number === c);
      return { code: x?.code ?? '', title: x?.title ?? '' };
    };
    json(
      res,
      200,
      entries.map((e) => ({ ...e, ...about(e.card) })),
    );
  },
  'GET /api/log': (req, res, n) => json(res, 200, readLog(n)),
  // Gate A's whole log for a card's latest run (ADR 0009): what the Builder was spared, as plain text.
  'GET /api/gate-log': (req, res, n) => {
    const run = state.cards[n]?.gate;
    const file = run ? gateLogFor(n, run.sha) : '';
    if (!file || !fs.existsSync(file)) return json(res, 404, { error: 'No Gate A log for this card.' });
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  },
  // What an agent follows: its prompt and everything it can use, for the board's agent panel.
  'GET /api/agent': (req, res, n, url) => {
    const name = url.searchParams.get('name');
    if (!isAgent(name)) return json(res, 404, { error: 'No such agent.' });
    const { model, effort, tools, skills, mcp, prompt } = agents[name];
    json(res, 200, { name, model, effort, tools, skills, mcp, prompt });
  },
  // An epic's page: its stories, and the brief factory:idea wrote (docs/epics/<slug>.md, linked from the parent issue;
  // docs/ideas/ for older epics). The brief is read from the base checkout once its PR is merged, from the epic's branch before that.
  'GET /api/epic': async (req, res, n) => {
    // A repo file: from the checkout, else from the first of `refs` that has it.
    const readRepoFile = async (file: string, refs: string[]) => {
      const abs = path.join(ROOT, file);
      if (!path.relative(ROOT, abs).startsWith('..') && fs.existsSync(abs))
        return { text: fs.readFileSync(abs, 'utf8'), ref: null };
      for (const r of refs) {
        const text = await sh('git', ['show', `${r}:${file}`]).catch(() => '');
        if (text) return { text, ref: r.replace(/^origin\//, '') };
      }
      return { text: '', ref: null };
    };
    const d = epics.find((x) => x.number === n);
    if (!d) return json(res, 404, { error: 'No such epic.' });
    const file = d.body.match(/docs\/(?:epics|ideas)\/[\w.-]+\.md/)?.[0];
    const base = file ? path.basename(file, '.md') : '';
    // The brief may still be on the idea's branch when its PR is not merged.
    const refs = ['epic', 'idea'].flatMap((k) => [`origin/${k}/${base}`, `${k}/${base}`]);
    const { text: brief, ref } = file ? await readRepoFile(file, refs) : { text: '', ref: null };
    const blob = `https://github.com/${cfg.repo}/blob/${ref || cfg.base || 'main'}/`;
    const doc =
      file && brief ? await epicDoc(brief, file, async (f) => (await readRepoFile(f, ref ? [ref] : refs)).text) : null;
    json(res, 200, { ...d, brief, doc, file: file || null, blob, briefUrl: file && brief ? blob + file : null });
  },
  'GET /api/evidence': (req, res, n) => {
    const e = readEvidence(n);
    // Screenshots in the folder that no case names (an earlier round's, say), for the page's "Other screenshots".
    const files = fs.existsSync(evidenceDir(n)) ? fs.readdirSync(evidenceDir(n)) : [];
    if (e) json(res, 200, { ...e, otherShots: otherShots(files, (e.cases ?? []) as { shots?: unknown }[]) });
    else json(res, 404, { error: 'No evidence yet: the verifier writes it.' });
  },
  // A screenshot from the card's evidence folder: a bare image file name only, never a path.
  'GET /api/shot': (req, res, n, url) => {
    const f = url.searchParams.get('f') || '';
    const type = (
      { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' } as Record<string, string>
    )[(f.split('.').pop() ?? '').toLowerCase()];
    const file = path.join(evidenceDir(n), f);
    if (!type || f !== path.basename(f) || !fs.existsSync(file)) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  },
  'POST /api/auto': async (req, res) => {
    const on = !!(await readBody(req)).on;
    if (on !== auto) record('you', on ? 'Turned Auto on.' : 'Turned Auto off.', { kind: 'decision' });
    setAuto(on);
    json(res, 200, { auto });
    broadcast({ type: 'board' });
    if (auto) void tick();
  },
  // Try GitHub again now, from the board's "Try again" (the loop also tries on every tick).
  'POST /api/refresh': async (req, res) => {
    await read();
    if (loadError) json(res, 502, { error: 'GitHub still didn’t answer.', loadError });
    else json(res, 200, { ok: true });
    broadcast({ type: 'board' });
  },
  'POST /api/order': async (req, res) => {
    const { order } = await readBody(req);
    state.order = (Array.isArray(order) ? order : []).map(Number);
    save();
    broadcast({ type: 'board' });
    json(res, 200, { ok: true });
  },
  'POST /api/run': (req, res, n) => {
    if (live.has(n)) return json(res, 409, { error: 'An agent is talking on this card: wait for it to finish.' });
    if (state.cards[n]?.waiting) return json(res, 409, { error: 'This card waits for your answer.' });
    record('you', state.cards[n] ? 'Carried it on.' : 'Started it from the Inbox.', { card: n, kind: 'decision' });
    void drive(n);
    json(res, 200, { ok: true });
  },
  // A handed-over card's proof, run again on the same PR without hand-editing state.json: a pass hands it over again
  // with the new evidence, a failure sends it back to the Builder as any verify does.
  'POST /api/verify-again': (req, res, n) => {
    const c = state.cards[n];
    if (!c || c.stage !== 'merge' || !c.pr)
      return json(res, 409, { error: 'Only a card waiting in Merge with a PR can be verified again.' });
    if (live.has(n) || c.running) return json(res, 409, { error: 'An agent is working on this card: wait for it.' });
    if (c.waiting) return json(res, 409, { error: 'This card waits for your answer.' });
    move(c, 'verify');
    c.paused = false;
    save();
    record('you', 'Asked for it to be verified again.', { card: n, kind: 'decision' });
    emit(n, { kind: 'progress', text: 'verify again: asked by you' });
    void drive(n);
    json(res, 200, { ok: true });
  },
  'POST /api/stop': async (req, res, n) => {
    const c = card(n);
    c.paused = true;
    save();
    const run = live.get(n);
    if (run) {
      run.keep = false;
      run.input.end();
      await run.q?.interrupt().catch(() => {});
    }
    emit(n, { kind: 'stop', text: 'paused by you' });
    record('you', 'Paused it.', { card: n, kind: 'decision' });
    json(res, 200, { ok: true });
  },
  // EVD-03: the owner published the evidence page from their own session and gives its link back.
  'POST /api/evidence-link': async (req, res, n) => {
    const link = artifactLink((await readBody(req)).url);
    if (!link) return json(res, 400, { error: 'Paste the page’s https://claude.ai/ link.' });
    const c = card(n);
    c.evidenceUrl = link;
    save();
    record('you', 'Published the evidence page.', { card: n, kind: 'decision' });
    if (c.pr)
      try {
        const pr = String(c.pr);
        const body = await gh('pr', 'view', pr, ...repo, '--json', 'body', '-q', '.body');
        await gh('pr', 'edit', pr, ...repo, '--body', withArtifactLink(body, link));
      } catch (e) {
        return json(res, 200, { ok: true, warning: `Saved, but the PR was not updated: ${errText(e)}` });
      }
    broadcast({ type: 'board' });
    json(res, 200, { ok: true });
  },
  // EVD-05: a live run of a feature's journey, against real providers. Only from here: Auto never starts one.
  'POST /api/live': (req, res, n) => {
    const c = state.cards[n];
    const why = liveRefusal({
      journey: c?.journey,
      stage: c?.stage ?? '',
      configured: !!cfg.live,
      busy: live.has(n) || driving.has(n),
    });
    if (why || !c) return json(res, 409, { error: why ?? 'No such card.' });
    record('you', `Started a live run of the journey (cap $${(cfg.live?.maxUsd ?? 0).toFixed(2)}).`, {
      card: n,
      kind: 'decision',
    });
    void liveRun(c);
    json(res, 200, { ok: true });
  },
  // OPS-02: the Deploy page. Reading it fetches the base branch at most every 30 seconds.
  'GET /api/deploy': async (req, res) => json(res, 200, await deployView()),
  // CI on the base branch's head (src/mainci.ts): the terminal's Deploy screen reads it, and runs it at the owner's word.
  'GET /api/ci-main': async (req, res) => json(res, 200, await readMainCi()),
  'POST /api/ci-main': async (req, res) => {
    try {
      const r = await runMainCi();
      record('you', `Ran CI on ${cfg.base} (${r.sha.slice(0, 7)}).`, { kind: 'decision' });
      broadcast({ type: 'deploy' });
      json(res, 200, { ok: true, ...r });
    } catch (e) {
      json(res, 409, { error: errText(e) });
    }
  },
  'GET /api/deploy/log': (req, res, n, url) => {
    const d = deployLog(url.searchParams.get('id') ?? '');
    if (d) json(res, 200, d);
    else json(res, 404, { error: 'No such deploy.' });
  },
  // What one environment would ship now, fetched fresh: the confirm box shows this.
  'GET /api/deploy/plan': async (req, res, n, url) => {
    const t = deployTargets().targets.find((x) => x.id === url.searchParams.get('target'));
    const env = url.searchParams.get('env') ?? '';
    if (!t?.envs.includes(env)) return json(res, 404, { error: 'No such target or environment.' });
    json(res, 200, await nextFor(t, env));
  },
  // A deploy starts only from the confirm box: `confirm: true`, and the commit the box showed must still be what ships.
  'POST /api/deploy': async (req, res) => {
    const body = await readBody(req);
    const t = deployTargets().targets.find((x) => x.id === body.target);
    const env = typeof body.env === 'string' ? body.env : '';
    // Checked twice: what needs no git first, then what ships once the base branch is fetched again.
    const sha = typeof body.sha === 'string' ? body.sha : '';
    const early = refusal({
      confirm: body.confirm,
      target: t,
      env,
      busy: !!t && isDeploying(t.id),
      sha,
      next: sha || '-',
    });
    if (early || !t) return json(res, 409, { error: early ?? 'No such target.' });
    const plan = await nextFor(t, env);
    const why = refusal({ confirm: body.confirm, target: t, env, busy: isDeploying(t.id), sha, next: plan.source });
    if (why) return json(res, 409, { error: why });
    const d = startDeploy(t, env, { sha: plan.source, ships: plan.pending ?? [], migrations: plan.migrations });
    json(res, 200, { ok: true, id: d.id });
  },
  // OPS-07: the target editor saves one target to factory.json, checked field by field; nothing changes on an error.
  'POST /api/deploy/target': async (req, res) => {
    const body = await readBody(req);
    const id = typeof body.id === 'string' && body.id ? body.id : null;
    const draft = body.target && typeof body.target === 'object' ? (body.target as Record<string, unknown>) : {};
    if (id && isDeploying(id)) return json(res, 409, { error: 'That target is deploying now: save once it ends.' });
    const file = readJson<Record<string, unknown>>(CONFIG_FILE, {});
    const dep = (file.deploy && typeof file.deploy === 'object' ? file.deploy : {}) as DeployConfig;
    const { errors, next } = putTarget(Array.isArray(dep.targets) ? dep.targets : [], id, draft);
    if (!next) {
      const n = Object.keys(errors).length;
      return json(res, 400, { error: `Fix ${n === 1 ? '1 field' : `${String(n)} fields`} to save.`, errors });
    }
    file.deploy = { ...dep, targets: next };
    writeConfig(file);
    cfg.deploy = file.deploy as DeployConfig;
    const saved = deployTargets().targets.find((t) => t.id === id) ?? deployTargets().targets.at(-1);
    record('you', `${id ? 'Changed' : 'Added'} the deploy target ${saved?.name ?? ''}.`, { kind: 'decision' });
    broadcast({ type: 'deploy' });
    json(res, 200, { ok: true, id: saved?.id });
  },
  // OPS-08: the owner stops a running deploy; what already ran stays done.
  'POST /api/deploy/stop': async (req, res) => {
    const body = await readBody(req);
    if (!stopDeploy(typeof body.id === 'string' ? body.id : ''))
      return json(res, 409, { error: 'That deploy is not running.' });
    json(res, 200, { ok: true });
  },
  // The owner read a failed deploy: it leaves Your turn.
  // OPS-12: the owner keeps the release a watch finding stopped the line for; Auto takes cards again.
  'POST /api/watch/keep': (req, res) => {
    if (!keepRelease()) return json(res, 409, { error: 'The line isn’t stopped.' });
    json(res, 200, { ok: true });
  },
  'POST /api/deploy/handled': async (req, res) => {
    const body = await readBody(req);
    if (!handled(typeof body.id === 'string' ? body.id : ''))
      return json(res, 409, { error: 'No such failed deploy.' });
    json(res, 200, { ok: true });
  },
  // The owner rolls an environment back to the release before the one it runs: from the confirm box, and only while
  // the release the box showed is still the live one.
  'POST /api/deploy/rollback': async (req, res) => {
    const body = await readBody(req);
    const t = deployTargets().targets.find((x) => x.id === body.target);
    const env = typeof body.env === 'string' ? body.env : '';
    if (body.confirm !== true) return json(res, 409, { error: 'A rollback starts only from its confirm box.' });
    if (!t?.envs.includes(env)) return json(res, 404, { error: 'No such target or environment.' });
    if (isDeploying(t.id))
      return json(res, 409, { error: `${t.name} is deploying now: wait for it, or stop it first.` });
    const plan = rollbackPlan(t, env);
    if (!plan) return json(res, 409, { error: `${t.name} ${env} has nothing Factory can roll back to.` });
    if (plan.live !== body.live)
      return json(res, 409, { error: `${t.name} ${env} runs another release now: look at the page again.` });
    const d = startRollback(t, env, plan.live);
    json(res, 200, { ok: true, id: d.id });
  },
  'POST /api/answer': async (req, res, n) => {
    const { text } = await readBody(req);
    await answerStop(card(n), typeof text === 'string' ? text : '');
    json(res, 200, { ok: true });
  },
  'POST /api/message': async (req, res, n) => {
    const body = await readBody(req);
    const text = typeof body.text === 'string' ? body.text : '';
    const interrupt = !!body.interrupt;
    if (!text.trim()) return json(res, 400, { error: 'Empty message.' });
    const c = state.cards[n];
    const run = live.get(n);
    if (run) {
      emit(n, { kind: 'user', agent: run.agent, text: interrupt ? `(interrupted) ${text}` : text });
      if (interrupt) run.keep = true;
      run.input.push(text);
      if (interrupt) await run.q?.interrupt().catch(() => {});
    } else if (c && talkTo(c) && !driving.has(n)) {
      const to = talkTo(c) as AgentName; // checked just above
      runAgent(c, to, text, { resume: c.sessions[to], talk: true }).catch((e: unknown) =>
        emit(n, { kind: 'error', text: errText(e) }),
      );
    } else {
      return json(res, 409, {
        error: driving.has(n)
          ? 'The card is waiting for its agent: try again once it starts.'
          : 'No agent has worked on this card yet. Press Run first.',
      });
    }
    json(res, 200, { ok: true });
  },
};

export async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  // Local only: refuse other hosts (DNS rebinding) and cross-site requests (CSRF), since a message here runs an agent.
  if (!HOSTS.has(req.headers.host ?? '')) return json(res, 403, { error: 'bad host' });
  if (
    req.method !== 'GET' &&
    (req.headers['content-type'] !== 'application/json' ||
      (req.headers.origin && !HOSTS.has(req.headers.origin.replace(/^https?:\/\//, ''))))
  )
    return json(res, 403, { error: 'bad origin' });
  const url = new URL(req.url ?? '/', 'http://x');
  // The evidence report, rendered here (src/report.ts) from the card's record: /evidence?n=<issue>.
  if (url.pathname === '/evidence') {
    const n = Number(url.searchParams.get('n'));
    const template = fs.readFileSync(path.join(HERE, 'public', 'evidence.html'), 'utf8');
    const e = Number.isInteger(n) && n > 0 ? readEvidence(n) : null;
    const files = e && fs.existsSync(evidenceDir(n)) ? fs.readdirSync(evidenceDir(n)) : [];
    const page = e
      ? reportPage(
          template,
          { ...(e as ReportRecord), otherShots: otherShots(files, (e.cases ?? []) as { shots?: unknown }[]) },
          { shot: (f) => `/api/shot?n=${String(n)}&f=${encodeURIComponent(f)}`, board: true },
        )
      : noEvidencePage(template, true);
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-cache' });
    return res.end(page);
  }
  const asset = STATIC[url.pathname];
  if (asset) {
    const [file, type] = asset;
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }); // a factory update shows on the next load
    const body = fs.readFileSync(path.join(HERE, 'public', file));
    return res.end(file === 'index.html' ? withRepo(body.toString('utf8'), cfg.repo) : body);
  }
  const vendor = VENDOR[url.pathname];
  if (vendor) {
    const type = vendor.endsWith('.map') ? 'application/json' : 'text/javascript';
    // Preact runs the page's own script, so it updates with it (index.html is no-cache too); Mermaid can wait a day.
    const cache = url.pathname.startsWith('/vendor/preact') ? 'no-cache' : 'max-age=86400';
    res.writeHead(200, { 'content-type': type, 'cache-control': cache });
    return fs.createReadStream(vendor).pipe(res);
  }
  if (url.pathname === '/vendor/fonts.css') {
    res.writeHead(200, { 'content-type': 'text/css', 'cache-control': 'max-age=86400' });
    return res.end(fontsCss());
  }
  const font = url.pathname.startsWith('/vendor/fonts/') ? fontFile(url.pathname) : null;
  if (font) {
    res.writeHead(200, {
      'content-type': font.endsWith('.woff2') ? 'font/woff2' : 'font/woff',
      'cache-control': 'max-age=86400',
    });
    return fs.createReadStream(font).pipe(res);
  }
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write(': hi\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) return json(res, 404, { error: 'not found' });
  const n = Number(url.searchParams.get('n'));
  try {
    await handler(req, res, n, url);
  } catch (e) {
    json(res, 500, { error: errText(e) });
  }
}

export function serve() {
  http
    .createServer((req, res) => void handle(req, res))
    .listen(cfg.port, '127.0.0.1', () => console.log(`Factory board for ${cfg.repo}: http://localhost:${cfg.port}`));
}
