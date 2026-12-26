// The board's Settings page: which factory.json fields it may change, and the check every change passes before it is saved.
// Pure: it takes the file as it is on disk and the change, and returns the file to write or what to fix. The server does the I/O.
import type { ErrorObject } from 'ajv/dist/2020.js';
import { fromLines } from './checks.js';
import { isStack } from './devstack.js';
import { DEFAULT_BRANCH, templateProblem } from './naming.js';
import { MODEL_SAYS, oneError, validator } from './format.js';
import { CREW, type AgentName } from './types.js';

/** The fields the board edits. `repo` and `port` need a restart, and `owners` and `agentEnv` widen what reaches the crew: those stay in the file. */
export const EDITABLE = [
  'base',
  'inboxLabel',
  'setup',
  'verify',
  'devServer',
  'dailyBudgetUsd',
  'cardBudgetUsd',
  'maxInFlight',
  'maxFixRounds',
  'permissionMode',
  'highImpact',
] as const;
export type Editable = (typeof EDITABLE)[number];
export interface AgentChoice {
  model?: string;
  effort?: string;
  /** How many cards the agent works on at once (src/concurrency.ts). */
  limit?: number;
}
const CREW_FIELDS = ['model', 'effort', 'limit'] as const;
export type CrewChoices = Partial<Record<AgentName, AgentChoice>>;
/** A change from the board, as it arrived: the editable fields, and `crew` with each agent's model and effort. Not trusted. */
export type SettingsChange = Record<string, unknown>;
/** A field the board shows (`base`, `crew.builder.model`), or `file` for a problem in a field the board doesn't edit. */
export type Errors = Record<string, string>;
export interface Checked {
  errors: Errors;
  /** The whole file to write, when there are no errors. Fields the board doesn't edit are kept as they were. */
  next: Record<string, unknown> | null;
  /** The fields whose value changed, `crew.<agent>.<model|effort>` for the crew. */
  changed: string[];
}

const NUMBERS = new Set<string>(['maxFixRounds', 'dailyBudgetUsd', 'cardBudgetUsd', 'maxInFlight']);
const CAPS = new Set<string>(['dailyBudgetUsd', 'cardBudgetUsd', 'maxInFlight']);

// What the page sends, made into the value the file holds: text trimmed, one command per line, a number or null.
function normalise(k: Editable, v: unknown): unknown {
  // One check per line; `[apps/api/**] <cmd>` scopes one to paths (src/checks.ts). Setup stays a plain string when it
  // is one unscoped command, as the file had it before checks could be scoped.
  if (k === 'verify' || k === 'setup') {
    const lines = Array.isArray(v)
      ? (v as unknown[]).map((x) => (typeof x === 'string' ? x : ''))
      : typeof v === 'string'
        ? v.split('\n')
        : null;
    if (!lines) return v;
    const entries = fromLines(lines);
    if (k === 'setup')
      return entries.length === 0 ? '' : entries.length === 1 && typeof entries[0] === 'string' ? entries[0] : entries;
    return entries;
  }
  if (NUMBERS.has(k)) {
    if (CAPS.has(k) && (v === null || v === '')) return null;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
    return v;
  }
  return typeof v === 'string' ? v.trim() : v;
}

// Plain words for what the schema refused, per field.
const SAYS: Partial<Record<string, (e: ErrorObject) => string>> = {
  base: (e) =>
    e.keyword === 'minLength' ? 'The base branch can’t be empty.' : 'That isn’t a branch name git accepts.',
  verify: () => 'One command per line, `[path/**] command` to run it only for those paths.',
  setup: () => 'One command per line, `[path/**] command` to run it only for those paths.',
  maxFixRounds: () => 'A whole number from 0 to 9.',
  dailyBudgetUsd: () => 'An amount in dollars above 0, or empty for no cap.',
  cardBudgetUsd: () => 'An amount in dollars above 0, or empty for no cap.',
  maxInFlight: () => 'A whole number of cards, 1 or more, or empty for no cap.',
  highImpact: () => 'Name at least one area, or plans never wait for you.',
  permissionMode: (e) => `One of ${(e.params as { allowedValues: string[] }).allowedValues.join(', ')}.`,
};
function say(field: string, e: ErrorObject): string {
  if (field.endsWith('.model')) return `One of ${MODEL_SAYS}.`;
  const own = SAYS[field];
  if (own) return own(e);
  if (e.keyword === 'enum') return `One of ${(e.params as { allowedValues: string[] }).allowedValues.join(', ')}.`;
  if (e.keyword === 'type') return `Write it as ${(e.params as { type: string }).type.replace(',', ' or ')}.`;
  return e.message ?? 'Not allowed.';
}

/** The page's name for the field a schema error is about: `/crew/builder/model` → `crew.builder.model`, `/verify/0` → `verify`. */
function fieldOf(e: ErrorObject): string {
  const parts = e.instancePath.split('/').slice(1);
  if (e.keyword === 'additionalProperties') parts.push((e.params as { additionalProperty: string }).additionalProperty);
  if (parts[0] === 'crew') return parts.slice(0, 3).join('.');
  return parts[0] && (EDITABLE as readonly string[]).includes(parts[0]) ? parts[0] : 'file';
}

/**
 * Checks a change against the schema (schemas/factory.schema.json), with the rest of the file as it is, and returns the file to write.
 * `defaults` is each agent's model and effort from agents/<name>.md: the file keeps only the choices that differ from them.
 */
export function checkSettings(
  file: Record<string, unknown>,
  change: SettingsChange,
  defaults: Record<AgentName, Required<AgentChoice>>,
): Checked {
  const errors: Errors = {};
  const next: Record<string, unknown> = { ...file };
  for (const k of Object.keys(change)) {
    if (k === 'crew') continue;
    if (!(EDITABLE as readonly string[]).includes(k)) errors[k] = 'The board can’t change this: edit factory.json.';
    else if (k === 'devServer' && isStack(file.devServer))
      errors[k] = 'The dev stack is set in factory.json (its services, ports and ready URLs): edit it there.';
    else next[k] = normalise(k as Editable, change[k]);
  }
  const asked = change.crew;
  if (asked !== undefined) {
    if (typeof asked !== 'object' || asked === null || Array.isArray(asked))
      errors.crew = 'Each agent’s model and effort.';
    else {
      const old = (file.crew ?? {}) as CrewChoices;
      const crew: Record<string, AgentChoice> = {};
      for (const [name, raw] of Object.entries(asked as Record<string, unknown>)) {
        if (!CREW.includes(name as AgentName)) {
          errors[`crew.${name}`] = 'There is no such agent.';
          continue;
        }
        const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
        const d = defaults[name as AgentName];
        const was = old[name as AgentName] ?? {};
        const o: AgentChoice = {};
        for (const f of CREW_FIELDS) {
          let val = v[f] === undefined ? was[f] : v[f];
          // The page sends the limit as text from a select; the schema checks the number.
          if (f === 'limit' && typeof val === 'string' && /^\d+$/.test(val)) val = Number(val);
          if (val !== undefined && val !== d[f]) (o as Record<string, unknown>)[f] = val; // the agent's own file sets the rest
        }
        if (Object.keys(o).length) crew[name] = o;
      }
      for (const name of CREW) if (!(name in asked) && old[name]) crew[name] = old[name];
      if (Object.keys(crew).length) next.crew = crew;
      else delete next.crew;
    }
  }
  const validate = validator('factory');
  if (!validate(next))
    for (const e of validate.errors ?? []) {
      const f = fieldOf(e);
      errors[f] ??=
        f === 'file'
          ? e.keyword === 'additionalProperties'
            ? `factory.json has “${(e.params as { additionalProperty: string }).additionalProperty}”, which the factory doesn’t know: remove it to save.`
            : `factory.json${e.instancePath ? ` at ${e.instancePath.slice(1).replace(/\//g, '.')}` : ''}: ${e.message ?? 'not allowed'}. Fix it in the file to save.`
          : say(f, e);
    }
  const changed: string[] = [];
  for (const k of EDITABLE) if (JSON.stringify(next[k]) !== JSON.stringify(file[k])) changed.push(k);
  const crewOf = (o: Record<string, unknown>) => (o.crew ?? {}) as CrewChoices;
  for (const name of CREW)
    for (const f of CREW_FIELDS)
      if ((crewOf(next)[name]?.[f] ?? defaults[name][f]) !== (crewOf(file)[name]?.[f] ?? defaults[name][f]))
        changed.push(`crew.${name}.${f}`);
  return Object.keys(errors).length ? { errors, next: null, changed: [] } : { errors, next, changed };
}

/** What factory.json says that the schema refuses, one line each, for the server to print when it starts. */
export function configProblems(file: unknown): string[] {
  const validate = validator('factory');
  const branch = (file as { branch?: unknown } | null)?.branch;
  const own =
    typeof branch === 'string' && templateProblem(branch)
      ? [`factory.json branch: ${templateProblem(branch)} Using ${DEFAULT_BRANCH}.`]
      : [];
  if (validate(file)) return own;
  return [
    ...own,
    // An `if`/`then` error only repeats the `required` one under it.
    ...(validate.errors ?? [])
      .filter((e) => e.keyword !== 'if' && oneError(e))
      .map(
        (e) =>
          `factory.json${e.instancePath ? ` ${e.instancePath.slice(1).replace(/\//g, '.')}` : ''}: ${
            e.keyword === 'additionalProperties'
              ? `unknown field “${(e.params as { additionalProperty: string }).additionalProperty}”`
              : e.keyword === 'anyOf'
                ? MODEL_SAYS
                : e.message
          }`,
      ),
  ];
}
