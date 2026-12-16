// `factory validate [paths...]`: checks the repo's factory artifacts against their formats (docs/format/) and
// prints each problem as `file:line: rule: message`. Exit 0 when all are right, 1 when any is not, 2 on bad usage.
// No paths: every artifact where the formats put them. It reads no GitHub and starts nothing, so CI can run it.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkText, readFrontmatter, type Kind, type Problem } from './format.js';
import { configProblems } from './settings.js';
import { LOCAL_FILE, localKeysWarning, localProblems } from './localconfig.js';
import { SETTINGS_FILE, skillsNote, skillsProblem, staleNote } from './skills.js';
import { factoryFolders, mediaProblems, type MediaConfig } from './media.js';

export interface Result {
  file: string; // relative to the repo
  kind: Kind | 'config' | 'skills' | 'media' | null;
  problems: Problem[];
}

const PRODUCT: Record<string, string> = {
  prd: 'docs/product/PRD.md',
  design: 'docs/product/DESIGN.md',
  experience: 'docs/product/EXPERIENCE.md',
  architecture: 'docs/product/architecture.md',
};

/** The kind a path's place says it is: a hint for a file whose own `format` is missing. */
export function kindFromPath(rel: string, product: Record<string, string> = PRODUCT): Kind | undefined {
  const p = rel.split(path.sep).join('/');
  for (const [kind, at] of Object.entries(product)) if (p === at) return kind as Kind;
  if (/^docs\/specs\/[^/]+\.md$/.test(p)) return 'spec';
  if (/^docs\/epics\/[^/]+\/forge\.md$/.test(p)) return 'forge';
  if (/^docs\/epics\/[^/]+\/retro\.md$/.test(p)) return 'retro';
  if (/^docs\/epics\/[^/]+\.md$/.test(p)) return 'epic';
  if (/^docs\/deferred\/DW-\d+\.md$/.test(p)) return 'deferred';
  if (/(^|\/)\.factory\/evidence\/\d+\/evidence\.json$/.test(p)) return 'evidence';
  return undefined;
}

export function productPaths(root: string): Record<string, string> {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'factory.json'), 'utf8')) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(PRODUCT).map(([k, v]) => [k, typeof cfg[k] === 'string' ? path.normalize(cfg[k]) : v]),
    );
  } catch {
    return PRODUCT;
  }
}

const list = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []);

/** Every artifact in the places the formats name, relative to `root`. */
export function findArtifacts(root: string): string[] {
  const found: string[] = [];
  const add = (rel: string) => {
    if (fs.existsSync(path.join(root, rel)) && fs.statSync(path.join(root, rel)).isFile()) found.push(rel);
  };
  Object.values(productPaths(root)).forEach(add);
  for (const e of list(path.join(root, 'docs/specs')))
    if (e.isFile() && e.name.endsWith('.md')) add(`docs/specs/${e.name}`);
  for (const e of list(path.join(root, 'docs/epics'))) {
    if (e.isFile() && e.name.endsWith('.md')) add(`docs/epics/${e.name}`);
    if (e.isDirectory()) ['forge.md', 'retro.md'].forEach((f) => add(`docs/epics/${e.name}/${f}`));
  }
  for (const e of list(path.join(root, 'docs/deferred')))
    if (e.isFile() && /^DW-\d+\.md$/.test(e.name)) add(`docs/deferred/${e.name}`);
  for (const e of list(path.join(root, '.factory/evidence')))
    if (e.isDirectory()) add(`.factory/evidence/${e.name}/evidence.json`);
  return dropIgnored(root, [...new Set(found)].sort());
}

/**
 * The files git does not ignore: a repo's own run leaves `.factory/evidence/` behind, gitignored, and those are the
 * factory's working copies, not the repo's artifacts. Outside a git checkout every file is kept.
 */
function dropIgnored(root: string, files: string[]): string[] {
  if (!files.length) return files;
  const r = spawnSync('git', ['check-ignore', '--stdin'], { cwd: root, input: files.join('\n'), encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 1) return files; // 128: not a repo, or no git
  const ignored = new Set(r.stdout.split('\n').filter(Boolean));
  return files.filter((f) => !ignored.has(f));
}

// A path given on the command line: a file, or a folder whose Markdown and evidence files are taken.
function expand(root: string, arg: string): string[] {
  const abs = path.resolve(root, arg);
  if (!fs.existsSync(abs)) throw new Error(`no such file or folder: ${arg}`);
  if (fs.statSync(abs).isFile()) return [path.relative(root, abs)];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git' && e.name !== 'worktrees') walk(p);
      else if (e.isFile() && (e.name.endsWith('.md') || e.name === 'evidence.json')) out.push(path.relative(root, p));
    }
  };
  walk(abs);
  return out.sort();
}

export function validateFiles(root: string, files: string[], opts: { skipOld?: boolean } = {}): Result[] {
  const product = productPaths(root);
  const results: Result[] = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const hint = kindFromPath(file, product);
    const r = checkText(text, { json: file.endsWith('.json'), ...(hint ? { kind: hint } : {}) });
    // A file with no `format` at all is from before v1: with --skip-old it is left for `factory migrate`.
    const old = r.problems.some((p) => /no `format` field|no frontmatter/.test(p.message));
    if (opts.skipOld && old) continue;
    // A deferred-work item's file is named after its id, so links to it hold.
    const id = r.kind === 'deferred' ? readFrontmatter(text).data?.id : undefined;
    if (typeof id === 'string' && path.basename(file) !== `${id}.md`)
      r.problems.push({ line: 1, rule: 'format/deferred-file', message: `the file of ${id} must be named ${id}.md` });
    results.push({ file, kind: r.kind ?? hint ?? null, problems: r.problems });
  }
  return results;
}

/** The line of `"key"` for the last key of a JSON path (`deploy.targets.0.health`), searched in order. */
function lineOfPath(text: string, keys: string[]): number {
  let at = 0;
  for (const k of keys) {
    if (/^\d+$/.test(k)) continue;
    const i = text.indexOf(`"${k}"`, at);
    if (i < 0) break;
    at = i;
  }
  return text.slice(0, at).split('\n').length;
}

/** factory.json against schemas/factory.schema.json, as the server reads it at start. */
export function validateConfig(root: string, file = 'factory.json'): Result {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { file, kind: 'config', problems: [{ line: 1, rule: 'config/json', message: (e as Error).message }] };
  }
  if (path.basename(file) === LOCAL_FILE)
    return {
      file,
      kind: 'config',
      problems: localProblems(data).map((m) => {
        const [, where = '', message = m] = /^factory\.local\.json(?: ([^:]+))?: (.*)$/.exec(m) ?? [];
        return {
          line: lineOfPath(text, where ? where.split('.') : []),
          rule: 'config/schema',
          message: where ? `${where}: ${message}` : message,
        };
      }),
    };
  const problems = configProblems(data).map((m) => {
    // "factory.json deploy.targets.0.envs: must NOT have fewer than 1 items" or "factory.json: unknown field “x”"
    const [, where = '', message = m] = /^factory\.json(?: ([^:]+))?: (.*)$/.exec(m) ?? [];
    const unknown = /unknown field “([^”]+)”/.exec(message)?.[1];
    const keys = [...(where ? where.split('.') : []), ...(unknown ? [unknown] : [])];
    return { line: lineOfPath(text, keys), rule: 'config/schema', message: where ? `${where}: ${message}` : message };
  });
  return { file, kind: 'config', problems };
}

const USAGE = `Usage: factory validate [--json] [--skip-old] [path ...]

Checks factory artifacts (specs, epics, product docs, evidence) against their formats, and factory.json
against schemas/factory.schema.json.
With no path: factory.json, every artifact where the formats put them in this repo, and ${SETTINGS_FILE}: the
factory's skills it loads must be the commit .factory-version pins (\`factory skills\` sets it), and no committed image
in the factory's docs or, with \`media\` in factory.json, over media.maxKb outside media.allow (ADR 0008). A folder takes its .md and
evidence.json files; factory.json is checked when it is named.

  --json      print the results as JSON
  --skip-old  skip files from before v1 (no frontmatter or no \`format\`): they wait for \`factory migrate\`

Exit status: 0 all right, 1 a problem found, 2 bad usage.`;

const escape = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** The command, as a function: the lines it prints and its exit code. */
export function validate(
  argv: string[],
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): { out: string[]; err: string[]; code: number } {
  const flags = new Set(argv.filter((a) => a.startsWith('-')));
  const args = argv.filter((a) => !a.startsWith('-'));
  const unknown = [...flags].filter((f) => !['--json', '--skip-old', '--help', '-h'].includes(f));
  if (flags.has('--help') || flags.has('-h')) return { out: [USAGE], err: [], code: 0 };
  if (unknown.length)
    return { out: [], err: [`factory validate: unknown option ${unknown.join(', ')}`, USAGE], code: 2 };
  let files: string[];
  try {
    files = args.length ? [...new Set(args.flatMap((a) => expand(root, a)))] : findArtifacts(root);
  } catch (e) {
    return { out: [], err: [`factory validate: ${(e as Error).message}`], code: 2 };
  }
  const isConfig = (f: string) => path.basename(f) === 'factory.json' || path.basename(f) === LOCAL_FILE;
  const config = args.length
    ? files.filter(isConfig)
    : ['factory.json', LOCAL_FILE].filter((f) => fs.existsSync(path.join(root, f)));
  const results = [
    ...config.map((f) => validateConfig(root, f)),
    ...validateFiles(
      root,
      files.filter((f) => !isConfig(f)),
      { skipOld: flags.has('--skip-old') },
    ),
    // The factory's skills in Claude Code load the pinned commit, so a pin bump carries them along.
    ...(args.length || !fs.existsSync(path.join(root, SETTINGS_FILE)) ? [] : [skillsResult(root)]),
    // Images in git (ADR 0008): only on a whole-repo run, which is what CI does.
    ...(args.length ? [] : mediaResults(root)),
  ];
  const bad = results.filter((r) => r.problems.length);
  const count = bad.reduce((n, r) => n + r.problems.length, 0);
  const out: string[] = [];
  if (flags.has('--json')) out.push(JSON.stringify(results, null, 2));
  else
    for (const r of bad)
      for (const p of r.problems) {
        out.push(`${r.file}:${p.line}: ${p.rule}: ${p.message}`);
        // On GitHub Actions each problem is also an annotation on the file and line.
        if (env.GITHUB_ACTIONS === 'true')
          out.push(`::error file=${r.file},line=${p.line},title=${escape(p.rule)}::${escape(p.message)}`);
      }
  // This machine's settings in factory.json still work: a note, not a problem.
  const note = config.includes('factory.json') ? localKeysWarning(readJsonQuiet(path.join(root, 'factory.json'))) : '';
  const noSkills = args.length ? '' : quiet(() => skillsNote(root));
  // This machine's copy of the plugin, behind the pin: a note, never a problem (CI has none).
  const stale = args.length ? '' : quiet(() => staleNote(root));
  const err = [
    ...(note ? [note] : []),
    ...(noSkills ? [noSkills] : []),
    ...(stale ? [stale] : []),
    results.length
      ? `factory validate: ${results.length} file${results.length === 1 ? '' : 's'}, ${count ? `${count} problem${count === 1 ? '' : 's'} in ${bad.length}` : 'all right'}`
      : 'factory validate: no artifacts found',
  ];
  return { out, err, code: count ? 1 : 0 };
}

/** The tracked files with their sizes; outside a git checkout, none. */
function trackedFiles(root: string): { file: string; bytes: number }[] {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) return [];
  return r.stdout
    .split('\0')
    .filter(Boolean)
    .flatMap((file) => {
      try {
        return [{ file, bytes: fs.statSync(path.join(root, file)).size }];
      } catch {
        return []; // deleted in the working tree, not yet committed
      }
    });
}

/** Committed images against `media` (src/media.ts): one result per file that breaks a rule. */
export function mediaResults(root: string): Result[] {
  const media = (readJsonQuiet(path.join(root, 'factory.json')) as { media?: MediaConfig }).media;
  return mediaProblems(trackedFiles(root), media, factoryFolders(productPaths(root))).map((p) => ({
    file: p.file,
    kind: 'media',
    problems: [{ line: 1, rule: p.rule, message: p.message }],
  }));
}

function skillsResult(root: string): Result {
  let message: string;
  try {
    message = skillsProblem(root);
  } catch (e) {
    message = (e as Error).message;
  }
  return {
    file: SETTINGS_FILE,
    kind: 'skills',
    problems: message ? [{ line: 1, rule: 'skills/pinned', message }] : [],
  };
}

const quiet = (f: () => string) => {
  try {
    return f();
  } catch {
    return '';
  }
};

function readJsonQuiet(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return {};
  }
}
