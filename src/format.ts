// The artifact formats (docs/format/): read a file's frontmatter or JSON, and check it against its schema (schemas/).
// Every problem names a line and a rule, so `factory validate` (FMT-03) and the board can point at it.
import fs from 'node:fs';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import { LineCounter, parseDocument, isMap, isSeq, isScalar, type Document, type Node } from 'yaml';
import { readSpecLog } from './speclog.js';

export const KINDS = [
  'epic',
  'forge',
  'prd',
  'design',
  'experience',
  'architecture',
  'spec',
  'evidence',
  'retro',
  'deferred',
] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (k: unknown): k is Kind => KINDS.includes(k as Kind);
export const VERSION = 1;

export interface Problem {
  line: number; // 1-based, in the whole file
  rule: string; // which rule failed: `<schema>#<path to the keyword>` (`common#/$defs/...` for a shared one), or `format/<name>`
  message: string;
}

const SCHEMAS = new URL('../schemas/', import.meta.url);
let ajv: Ajv2020 | null = null;
const compiled = new Map<string, ValidateFunction>();
export function validator(name: string): ValidateFunction {
  let v = compiled.get(name);
  if (v) return v;
  if (!ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    ajv.addSchema(JSON.parse(fs.readFileSync(new URL('common.schema.json', SCHEMAS), 'utf8')) as object);
  }
  v = ajv.compile(JSON.parse(fs.readFileSync(new URL(`${name}.schema.json`, SCHEMAS), 'utf8')) as object);
  compiled.set(name, v);
  return v;
}

// ---------- frontmatter ----------
export interface Frontmatter {
  data: Record<string, unknown> | null; // null when the file has none, or it is not a YAML map
  doc: Document | null;
  counter: LineCounter;
  offset: number; // lines before the YAML starts (the opening ---)
  bodyLine: number; // the first line after the closing ---
  problems: Problem[];
}

export function readFrontmatter(text: string): Frontmatter {
  const counter = new LineCounter();
  const none = { data: null, doc: null, counter, offset: 0, bodyLine: 1 };
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) {
    const problems: Problem[] = [
      {
        line: 1,
        rule: 'format/frontmatter',
        message:
          'no frontmatter: the file must start with YAML between --- lines (a file from before v1 needs `factory migrate`)',
      },
    ];
    return { ...none, problems };
  }
  const yamlText = m[1] ?? '';
  const doc = parseDocument(yamlText, { lineCounter: counter, prettyErrors: false, uniqueKeys: true });
  const problems: Problem[] = doc.errors.map((e) => ({
    line: 1 + (e.linePos?.[0].line ?? 1),
    rule: 'format/yaml',
    message: `the frontmatter is not valid YAML: ${e.message.split('\n')[0] ?? ''}`,
  }));
  const bodyLine = yamlText.split('\n').length + 3;
  if (problems.length) return { ...none, doc, bodyLine, offset: 1, problems };
  const data = doc.toJS() as unknown;
  if (!data || typeof data !== 'object' || Array.isArray(data))
    return {
      ...none,
      doc,
      bodyLine,
      offset: 1,
      problems: [{ line: 2, rule: 'format/frontmatter', message: 'the frontmatter must be a YAML map of fields' }],
    };
  return { data: data as Record<string, unknown>, doc, counter, offset: 1, bodyLine, problems };
}

// The line a JSON pointer (an ajv instancePath) points at, in a document read with a LineCounter.
function lineOf(doc: Document | null, counter: LineCounter, pointer: string, offset: number): number {
  let node: unknown = doc?.contents;
  let line = 1;
  const at = (n: unknown) => {
    const r = (n as Node | null)?.range;
    if (r) line = counter.linePos(r[0]).line;
  };
  at(node);
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (isMap(node)) {
      const pair = node.items.find((p) => isScalar(p.key) && String(p.key.value) === key);
      if (!pair) break;
      at(pair.key);
      node = pair.value;
      if (isMap(node) || isSeq(node)) continue;
      at(node);
    } else if (isSeq(node)) {
      node = node.items[Number(key)];
      at(node);
    } else break;
  }
  return line + offset;
}

const said = (e: ErrorObject) => {
  const p = e.params as Record<string, unknown>;
  const field = e.instancePath ? e.instancePath.slice(1).replace(/\//g, '.') : '';
  switch (e.keyword) {
    case 'required':
      return `${field ? `${field}: ` : ''}missing required field \`${String(p.missingProperty)}\``;
    case 'additionalProperties':
      return `${field ? `${field}: ` : ''}unknown field \`${String(p.additionalProperty)}\``;
    case 'enum':
      return `\`${field}\` must be one of: ${(p.allowedValues as unknown[]).map(String).join(', ')}`;
    case 'const':
      return `\`${field}\` must be ${JSON.stringify(p.allowedValue)}`;
    default:
      return `\`${field || '(top level)'}\` ${e.message ?? 'is invalid'}`;
  }
};

export function schemaProblems(
  name: string,
  data: unknown,
  doc: Document | null,
  counter: LineCounter,
  offset: number,
): Problem[] {
  const v = validator(name);
  if (v(data)) return [];
  // `if`/`then` and `oneOf` report the real error too; drop their wrapper errors.
  const errors = (v.errors ?? []).filter((e) => e.keyword !== 'if' && e.keyword !== 'oneOf');
  return errors.map((e) => ({
    line: lineOf(doc, counter, e.instancePath, offset),
    rule: e.schemaPath.startsWith('#') ? `${name}${e.schemaPath}` : e.schemaPath.replace('.schema.json', ''),
    message: said(e),
  }));
}

// ---------- one file ----------
export interface Checked {
  kind: Kind | null;
  problems: Problem[];
}

// `kind` is a hint (from the path) for a file whose own `format` is missing or unreadable.
export function checkText(text: string, opts: { json?: boolean; kind?: Kind } = {}): Checked {
  return opts.json ? checkJson(text, opts.kind) : checkMarkdown(text, opts.kind);
}

const FORMAT = /^factory\/([a-z-]+)@(\d+)$/;
function kindOf(format: unknown, hint: Kind | undefined, line: number): { kind: Kind | null; problems: Problem[] } {
  const m = typeof format === 'string' ? FORMAT.exec(format) : null;
  if (!m)
    return {
      kind: null,
      problems: [
        {
          line,
          rule: 'format/version',
          message:
            format === undefined
              ? `no \`format\` field: a file from before v1 (${hint ? `migrate it to factory/${hint}@1` : 'run `factory migrate`'})`
              : `\`format\` must look like factory/<kind>@<version>, not ${JSON.stringify(format)}`,
        },
      ],
    };
  const kind = m[1];
  if (!isKind(kind))
    return { kind: null, problems: [{ line, rule: 'format/kind', message: `unknown kind \`${String(kind)}\`` }] };
  if (Number(m[2]) !== VERSION)
    return {
      kind,
      problems: [
        {
          line,
          rule: 'format/version',
          message:
            Number(m[2]) > VERSION
              ? `${kind}@${m[2] ?? ''} is newer than this factory reads (@${VERSION}): update the factory`
              : `${kind}@${m[2] ?? ''} is older than @${VERSION}: run \`factory migrate\``,
        },
      ],
    };
  return { kind, problems: [] };
}

function checkMarkdown(text: string, hint?: Kind): Checked {
  const fm = readFrontmatter(text);
  if (!fm.data) return { kind: null, problems: fm.problems };
  const { kind, problems } = kindOf(fm.data.format, hint, lineOf(fm.doc, fm.counter, '/format', fm.offset));
  if (!kind) return { kind, problems };
  if (problems.length) return { kind, problems };
  if (kind === 'evidence')
    return { kind, problems: [{ line: 1, rule: 'format/kind', message: 'evidence is JSON, not Markdown' }] };
  const first = fm.doc && isMap(fm.doc.contents) ? fm.doc.contents.items[0]?.key : undefined;
  if (!isScalar(first) || first.value !== 'format')
    problems.push({ line: 2, rule: 'format/first-key', message: '`format` must be the first field' });
  problems.push(...schemaProblems(kind, fm.data, fm.doc, fm.counter, fm.offset));
  if (kind === 'spec') problems.push(...readSpecLog(text, fm.bodyLine).problems);
  return { kind, problems: problems.sort((a, b) => a.line - b.line) };
}

function checkJson(text: string, hint?: Kind): Checked {
  // JSON is YAML, so the YAML reader gives each value its line.
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter, prettyErrors: false, uniqueKeys: true });
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const line = doc.errors[0]?.linePos?.[0].line ?? 1;
    return {
      kind: hint ?? null,
      problems: [{ line, rule: 'format/json', message: `not valid JSON: ${(e as Error).message}` }],
    };
  }
  const format = data && typeof data === 'object' ? (data as Record<string, unknown>).format : undefined;
  const { kind, problems } = kindOf(format, hint, lineOf(doc, counter, '/format', 0));
  if (!kind || problems.length) return { kind, problems };
  if (kind !== 'evidence')
    return { kind, problems: [{ line: 1, rule: 'format/kind', message: `${kind} is Markdown, not JSON` }] };
  return { kind, problems: schemaProblems(kind, data, doc, counter, 0) };
}

/**
 * Sets fields in a file's frontmatter and keeps the rest as written (order, quoting, comments).
 * A field already there keeps its place; a new one goes at the end.
 */
export function setFields(text: string, fields: Record<string, unknown>): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) throw new Error('no frontmatter to update');
  const doc = parseDocument(m[1] ?? '');
  if (doc.errors.length || !isMap(doc.contents)) throw new Error('the frontmatter is not a YAML map');
  for (const [k, v] of Object.entries(fields)) doc.set(k, v);
  return `---\n${doc.toString({ lineWidth: 0, flowCollectionPadding: false }).replace(/\n$/, '')}\n---\n${text.slice(m[0].length)}`;
}

/** An agent's `model` is one of two shapes (an alias or a model ID): its refusal says both, once. */
export const MODEL_SAYS = 'opus, sonnet or haiku, or a model ID such as claude-opus-5-6';
/** A schema error worth showing: the branches under an `anyOf` only repeat the `anyOf` error above them. */
export const oneError = (e: { schemaPath: string }) => !e.schemaPath.includes('/anyOf/');
