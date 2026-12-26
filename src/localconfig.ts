// Settings for one machine and plan, kept out of the repo. factory.json is what the project needs (its setup, checks,
// stack, deploys); factory.local.json, gitignored, holds how much this owner runs at once and what it may spend: cards
// in flight, budgets and each agent's model, effort and limit. It is read over factory.json, and the factory's
// defaults fill what neither sets. Pure: config.ts and the server do the I/O.
import fs from 'node:fs';
import path from 'node:path';
import { MODEL_SAYS, oneError, validator } from './format.js';

export const LOCAL_FILE = 'factory.local.json';
/** The fields that belong to the machine, not the project. Anything else in factory.local.json is refused. */
export const LOCAL_KEYS = ['maxInFlight', 'dailyBudgetUsd', 'cardBudgetUsd', 'crew'] as const;
export type LocalKey = (typeof LOCAL_KEYS)[number];
export const isLocalKey = (k: string): k is LocalKey => (LOCAL_KEYS as readonly string[]).includes(k);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

/**
 * factory.json with factory.local.json over it. `crew` merges per agent and per field, so a local model for the
 * Builder keeps a limit factory.json still gives it.
 */
export function mergeConfig(project: Json, local: Json): Json {
  const out: Json = { ...project };
  for (const k of LOCAL_KEYS) {
    if (!(k in local)) continue;
    if (k !== 'crew') {
      out[k] = local[k];
      continue;
    }
    const crew: Json = { ...obj(project.crew) };
    for (const [name, v] of Object.entries(obj(local.crew))) crew[name] = { ...obj(crew[name]), ...obj(v) };
    out.crew = crew;
  }
  return out;
}

/**
 * The merged file the board saved, split back into the two files: the machine's fields go to factory.local.json and
 * leave factory.json, every other field stays in factory.json as it was given.
 */
export function splitConfig(merged: Json): { project: Json; local: Json } {
  const project: Json = {};
  const local: Json = {};
  for (const [k, v] of Object.entries(merged)) (isLocalKey(k) ? local : project)[k] = v;
  return { project, local };
}

/** The machine's fields factory.json still sets, for the warning at start and `factory validate`. */
export const localKeysIn = (project: unknown): LocalKey[] => LOCAL_KEYS.filter((k) => k in obj(project));

/** One line on the machine's fields factory.json still holds; empty when it holds none. */
export function localKeysWarning(project: unknown): string {
  const keys = localKeysIn(project);
  if (!keys.length) return '';
  return `factory.json sets ${keys.join(', ')}: ${keys.length === 1 ? 'it is a setting' : 'they are settings'} for this machine, kept in ${LOCAL_FILE} (gitignored). They still work; run \`factory settings --move\` or save Settings on the board to move them.`;
}

/** What factory.local.json says that its schema refuses, one line each. */
export function localProblems(local: unknown): string[] {
  validator('factory'); // its schema holds the fields the local one points at
  const validate = validator('factory-local');
  if (validate(local)) return [];
  return (validate.errors ?? [])
    .filter(oneError)
    .map(
      (e) =>
        `${LOCAL_FILE}${e.instancePath ? ` ${e.instancePath.slice(1).replace(/\//g, '.')}` : ''}: ${
          e.keyword === 'additionalProperties'
            ? `“${(e.params as { additionalProperty: string }).additionalProperty}” is not a setting for one machine: it belongs in factory.json`
            : e.keyword === 'anyOf'
              ? MODEL_SAYS
              : e.message
        }`,
    );
}

/**
 * `factory settings --move`: the machine's fields taken out of factory.json and put in factory.local.json. A field
 * both files set keeps the local value, as the factory already reads it. Null when factory.json holds none.
 */
export function moveSettings(project: Json, local: Json): { project: Json; local: Json; moved: LocalKey[] } | null {
  const moved = localKeysIn(project);
  if (!moved.length) return null;
  const merged = mergeConfig(project, local);
  const nextProject: Json = Object.fromEntries(Object.entries(project).filter(([k]) => !isLocalKey(k)));
  const nextLocal: Json = { ...local };
  for (const k of moved) nextLocal[k] = merged[k];
  return { project: nextProject, local: nextLocal, moved };
}

/**
 * `factory settings [--move]`: says where this machine's settings are, and with --move takes them out of
 * factory.json into factory.local.json (and makes sure .gitignore names it). Commit factory.json after.
 */
export function settingsCli(argv: string[], root: string): { out: string[]; err: string[]; code: number } {
  const unknown = argv.filter((a) => a !== '--move');
  if (unknown.length)
    return { out: [], err: [`factory settings: unknown option ${unknown.join(', ')}`, SETTINGS_USAGE], code: 2 };
  const projectFile = path.join(root, 'factory.json');
  const localFile = path.join(root, LOCAL_FILE);
  if (!fs.existsSync(projectFile)) return { out: [], err: [`factory settings: no factory.json in ${root}`], code: 2 };
  let project: Json, local: Json;
  try {
    project = obj(JSON.parse(fs.readFileSync(projectFile, 'utf8')));
    local = fs.existsSync(localFile) ? obj(JSON.parse(fs.readFileSync(localFile, 'utf8'))) : {};
  } catch (e) {
    return { out: [], err: [`factory settings: ${(e as Error).message}`], code: 2 };
  }
  const problems = localProblems(local);
  if (!argv.includes('--move')) {
    const inProject = localKeysIn(project);
    const set = LOCAL_KEYS.filter((k) => k in local);
    return {
      out: [
        `${LOCAL_FILE}: ${set.length ? set.join(', ') : 'nothing set (the factory’s defaults)'}.`,
        inProject.length
          ? `factory.json still sets ${inProject.join(', ')}: run \`factory settings --move\` to move ${inProject.length === 1 ? 'it' : 'them'}.`
          : 'factory.json holds none of this machine’s settings.',
      ],
      err: problems,
      code: problems.length ? 1 : 0,
    };
  }
  if (problems.length) return { out: [], err: [...problems, 'Fix factory.local.json first.'], code: 1 };
  const moved = moveSettings(project, local);
  if (!moved)
    return { out: ['factory.json holds none of this machine’s settings: nothing to move.'], err: [], code: 0 };
  const write = (file: string, data: Json) => {
    const tmp = `${file}.${String(process.pid)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, file);
  };
  write(localFile, moved.local);
  write(projectFile, moved.project);
  const ignore = path.join(root, '.gitignore');
  const text = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  const ignored = /^\/?factory\.local\.json$/m.test(text);
  if (!ignored) fs.appendFileSync(ignore, `${text && !text.endsWith('\n') ? '\n' : ''}${LOCAL_FILE}\n`);
  return {
    out: [
      `Moved ${moved.moved.join(', ')} from factory.json to ${LOCAL_FILE}.`,
      ...(ignored ? [] : [`Added ${LOCAL_FILE} to .gitignore.`]),
      'Commit factory.json (and .gitignore) so the team stops sharing them.',
    ],
    err: [],
    code: 0,
  };
}
const SETTINGS_USAGE = `Usage: factory settings [--move]

Says which of this machine's settings (${LOCAL_KEYS.join(', ')}) ${LOCAL_FILE} sets, and which factory.json still
holds. --move takes them out of factory.json into ${LOCAL_FILE}; a field both set keeps the local value.`;
