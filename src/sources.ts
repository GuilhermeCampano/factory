// The pure half of the watcher's built-in sources (OPS-11, src/sourcerun.ts reads them): PostHog, AWS and the
// Anthropic Console. Each asks only for counts, rates, durations and dollars, never for an event's text, a log
// line or a request's content, so a release's report can't quote what a user wrote. The tests pin every query.
import { matches } from './checks.js';
import type { Check } from './watch.js';

export interface Window {
  beforeFrom: number;
  from: number;
  to: number;
  hours: number;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(str).filter(Boolean) : []);
const map = (v: unknown) => {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v))
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (str(x)) out[k] = str(x);
  return out;
};
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const httpsOk = (u: string) => /^https:\/\/[^\s/]+/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(u);

// ---------- options, checked ----------

export interface PosthogOpts {
  host: string;
  project: string;
  keyEnv: string;
  /** file glob -> the page path it draws, to read the pages a release changed */
  pages: Record<string, string>;
  funnels: { name: string; steps: string[] }[];
}
export interface AwsOpts {
  region: string;
  profile: string;
  functions: string[];
  apis: string[];
  distributions: string[];
  tables: string[];
  logGroups: string[];
  /** file glob -> the route its code serves, to count errors on the routes a release changed */
  routes: Record<string, string>;
  cost: boolean;
  budget: string;
}
export interface AnthropicOpts {
  base: string;
  keyEnv: string;
  workspaces: string[];
  maxUsd: number | null;
}
export type Options = PosthogOpts | AwsOpts | AnthropicOpts | Record<string, never>;

export function checkOptions(
  kind: string,
  s: Record<string, unknown>,
  e: (field: string, message: string) => void,
): Options {
  if (kind === 'posthog') {
    const host = str(s.host) || 'https://eu.posthog.com';
    if (!httpsOk(host)) e('host', 'Start the PostHog host with https://.');
    const project = typeof s.project === 'number' ? String(s.project) : str(s.project);
    if (!/^\d+$/.test(project)) e('project', 'The PostHog project id, a number.');
    const keyEnv = str(s.keyEnv) || 'POSTHOG_PERSONAL_API_KEY';
    if (!ENV_NAME.test(keyEnv)) e('keyEnv', 'The name of the variable that holds a personal API key.');
    const funnels = (Array.isArray(s.funnels) ? (s.funnels as unknown[]) : []).flatMap((r, i) => {
      const f = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
      const steps = strs(f.steps);
      if (!str(f.name) || steps.length < 2) {
        e(`funnels.${String(i)}`, 'A funnel has a name and at least two event names.');
        return [];
      }
      return [{ name: str(f.name), steps }];
    });
    return { host: host.replace(/\/$/, ''), project, keyEnv, pages: map(s.pages), funnels };
  }
  if (kind === 'aws') {
    const region = str(s.region) || 'eu-west-1';
    if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) e('region', 'An AWS region, like eu-west-1.');
    const profile = str(s.profile);
    if (profile && !/^[\w.-]+$/.test(profile)) e('profile', 'A profile name from ~/.aws/config.');
    const o: AwsOpts = {
      region,
      profile,
      functions: strs(s.functions),
      apis: strs(s.apis),
      distributions: strs(s.distributions),
      tables: strs(s.tables),
      logGroups: strs(s.logGroups),
      routes: map(s.routes),
      cost: s.cost !== false,
      budget: str(s.budget),
    };
    for (const k of ['functions', 'apis', 'distributions', 'tables', 'logGroups'] as const)
      if (o[k].some((x) => !/^[\w./:#-]+$/.test(x))) e(k, 'Names and ids only.');
    return o;
  }
  if (kind === 'anthropic') {
    const base = str(s.base) || 'https://api.anthropic.com';
    if (!httpsOk(base)) e('base', 'Start the API address with https://.');
    const keyEnv = str(s.keyEnv) || 'ANTHROPIC_ADMIN_KEY';
    if (!ENV_NAME.test(keyEnv)) e('keyEnv', 'The name of the variable that holds an Admin API key.');
    const maxUsd = s.maxUsd === undefined ? null : Number(s.maxUsd);
    if (maxUsd !== null && !(maxUsd > 0)) e('maxUsd', 'Dollars, more than 0.');
    return { base: base.replace(/\/$/, ''), keyEnv, workspaces: strs(s.workspaces), maxUsd };
  }
  return {};
}

/** What the release changed, seen through a glob map: the pages or routes it touched, in config order. */
export const touched = (globs: Record<string, string>, files: string[]) => [
  ...new Set(Object.entries(globs).flatMap(([g, v]) => (files.some((f) => matches(f, g)) ? [v] : []))),
];

// ---------- PostHog: HogQL, counts only ----------

export interface Hog {
  name: string;
  query: string;
  values: Record<string, string>;
}
const iso = (t: number) => new Date(t).toISOString().replace('T', ' ').slice(0, 19);
/** Each query answers one row: the number after the release, then the number before. Values go in as placeholders. */
export function posthogQueries(o: PosthogOpts, w: Window, files: string[]): Hog[] {
  const t = { bf: iso(w.beforeFrom), from: iso(w.from), to: iso(w.to) };
  const both = (expr: string) =>
    `SELECT ${expr.replaceAll('{W}', `timestamp >= toDateTime({from}) AND timestamp < toDateTime({to})`)}, ${expr.replaceAll('{W}', `timestamp >= toDateTime({bf}) AND timestamp < toDateTime({from})`)}`;
  const span = `timestamp >= toDateTime({bf}) AND timestamp < toDateTime({to})`;
  const out: Hog[] = [
    {
      name: 'Errors',
      query: `${both('countIf({W})')} FROM events WHERE event = '$exception' AND ${span}`,
      values: t,
    },
    {
      // An issue is new in a window when its first event in the last 30 days falls in it.
      name: 'New error issues',
      query:
        'SELECT countIf(first >= toDateTime({from}) AND first < toDateTime({to})), ' +
        'countIf(first >= toDateTime({bf}) AND first < toDateTime({from})) ' +
        'FROM (SELECT properties.$exception_issue_id AS issue, min(timestamp) AS first FROM events ' +
        "WHERE event = '$exception' AND timestamp >= toDateTime({bf}) - INTERVAL 30 DAY " +
        'AND timestamp < toDateTime({to}) GROUP BY issue)',
      values: t,
    },
  ];
  touched(o.pages, files)
    .slice(0, 5)
    .forEach((page, i) => {
      const v = { ...t, [`p${String(i)}`]: page };
      const on = `properties.$pathname = {p${String(i)}}`;
      out.push({
        name: `Pageviews ${page}`,
        query: `${both('countIf({W})')} FROM events WHERE event = '$pageview' AND ${on} AND ${span}`,
        values: v,
      });
      // Bounce: of the sessions that saw the page, the share that saw nothing else.
      out.push({
        name: `Bounce ${page}`,
        query: `SELECT countIf(after AND views = 1) / greatest(countIf(after), 1), countIf(NOT after AND views = 1) / greatest(countIf(NOT after), 1) FROM (SELECT $session_id AS s, min(timestamp) >= toDateTime({from}) AS after, count() AS views, countIf(${on}) AS here FROM events WHERE event = '$pageview' AND ${span} GROUP BY s HAVING here > 0)`,
        values: v,
      });
    });
  o.funnels.forEach((f, i) => {
    const first = `f${String(i)}a`,
      last = `f${String(i)}z`;
    out.push({
      name: `Funnel ${f.name}`,
      query:
        `SELECT uniqIf($session_id, event = {${last}} AND {W1}) / greatest(uniqIf($session_id, event = {${first}} AND {W1}), 1), uniqIf($session_id, event = {${last}} AND {W0}) / greatest(uniqIf($session_id, event = {${first}} AND {W0}), 1) FROM events WHERE event IN ({${first}}, {${last}}) AND ${span}`
          .replaceAll('{W1}', 'timestamp >= toDateTime({from}) AND timestamp < toDateTime({to})')
          .replaceAll('{W0}', 'timestamp >= toDateTime({bf}) AND timestamp < toDateTime({from})'),
      values: { ...t, [first]: f.steps[0] ?? '', [last]: f.steps.at(-1) ?? '' },
    });
  });
  return out;
}
/** A query's answer as a check: rises are problems for errors and bounce, falls for pageviews and funnels. */
export function posthogCheck(q: Hog, row: unknown, link: string): Check {
  const r = Array.isArray(row) ? (row as unknown[]) : [];
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const after = n(r[0]),
    before = n(r[1]);
  const c: Check = { name: q.name, before, after, link };
  if (q.name === 'Errors') Object.assign(c, { noise: 3 });
  else if (q.name.startsWith('Pageviews')) Object.assign(c, { way: 'down', drop: 0.5, noise: 20 });
  else if (q.name.startsWith('Bounce')) Object.assign(c, { rise: 1.3, noise: 0.05 });
  else if (q.name.startsWith('Funnel')) Object.assign(c, { way: 'down', drop: 0.7, noise: 0.03 });
  return c;
}

// ---------- AWS: CloudWatch, Logs Insights, Cost Explorer, Budgets, through the owner's `aws` CLI ----------

export interface Metric {
  id: string;
  name: string;
  namespace: string;
  metric: string;
  dims: Record<string, string>;
  stat: string;
  region: string;
  unit?: string;
  shape?: Partial<Check>;
}
/** The metrics to read; CloudFront lives in us-east-1 whatever the app's region. */
export function awsMetrics(o: AwsOpts): Metric[] {
  const m: Metric[] = [];
  const add = (x: Omit<Metric, 'id'>) => m.push({ ...x, id: `m${String(m.length)}` });
  for (const f of o.functions) {
    const base = { namespace: 'AWS/Lambda', dims: { FunctionName: f }, region: o.region };
    add({ ...base, name: `Lambda errors ${f}`, metric: 'Errors', stat: 'Sum', shape: { noise: 3 } });
    add({ ...base, name: `Lambda throttles ${f}`, metric: 'Throttles', stat: 'Sum', shape: { noise: 0 } });
    add({ ...base, name: `p95 ${f}`, metric: 'Duration', stat: 'p95', unit: ' ms', shape: { rise: 1.5, noise: 100 } });
  }
  for (const a of o.apis) {
    const base = { namespace: 'AWS/ApiGateway', dims: { ApiId: a }, region: o.region, stat: 'Sum' };
    add({ ...base, name: `API 4xx ${a}`, metric: '4xx', shape: { rise: 2, noise: 20 } });
    add({ ...base, name: `API 5xx ${a}`, metric: '5xx', shape: { noise: 2 } });
  }
  for (const d of o.distributions)
    add({
      name: `CloudFront 5xx ${d}`,
      namespace: 'AWS/CloudFront',
      metric: '5xxErrorRate',
      dims: { DistributionId: d, Region: 'Global' },
      stat: 'Average',
      region: 'us-east-1',
      unit: '%',
      shape: { noise: 0.5 },
    });
  for (const t of o.tables)
    for (const [metric, word] of [
      ['ReadThrottleEvents', 'read'],
      ['WriteThrottleEvents', 'write'],
    ] as const)
      add({
        name: `DynamoDB ${word} throttles ${t}`,
        namespace: 'AWS/DynamoDB',
        metric,
        dims: { TableName: t },
        stat: 'Sum',
        region: o.region,
        shape: { noise: 0 },
      });
  return m;
}
/** One window's single datapoint per metric: the period is the whole window. */
export function metricQueries(ms: Metric[], w: Window) {
  const period = Math.max(60, Math.ceil((w.to - w.from) / 60_000) * 60);
  // The sparkline's points: the same metric in about 12 steps (whole minutes), as `<id>_s`.
  const step = Math.max(60, Math.ceil((w.to - w.from) / 12 / 60_000) * 60);
  const q = (x: Metric, Id: string, Period: number) => ({
    Id,
    MetricStat: {
      Metric: {
        Namespace: x.namespace,
        MetricName: x.metric,
        Dimensions: Object.entries(x.dims).map(([Name, Value]) => ({ Name, Value })),
      },
      Period,
      Stat: x.stat,
    },
    ReturnData: true,
  });
  return ms.flatMap((x) => [q(x, x.id, period), q(x, `${x.id}_s`, step)]);
}
/** A metric's step values, oldest first (CloudWatch answers newest first unless asked otherwise). */
export const stepValues = (r: { Values?: number[]; Timestamps?: string[] } | undefined): number[] => {
  const v = r?.Values ?? [],
    t = r?.Timestamps ?? [];
  return v
    .map((n, i) => [Date.parse(t[i] ?? '') || -i, n] as const)
    .sort((a, b) => a[0] - b[0])
    .map(([, n]) => n);
};
/** Logs Insights: a count of error lines, on the routes the release changed when the config maps them. */
export function logsQuery(routes: string[]): string {
  const esc = (s: string) => s.replace(/["\\]/g, '\\$&');
  const on = routes.length ? ` and (${routes.map((r) => `@message like "${esc(r)}"`).join(' or ')})` : '';
  return `filter @message like /(?i)(error|exception)/${on} | stats count() as n`;
}
export const alarmCount = (out: unknown) =>
  (
    ((out as { AlarmHistoryItems?: { HistorySummary?: string }[] } | null)?.AlarmHistoryItems ?? []) as {
      HistorySummary?: string;
    }[]
  ).filter((x) => /to ALARM/.test(x.HistorySummary ?? '')).length;
export const day = (t: number) => new Date(t).toISOString().slice(0, 10);

// ---------- Anthropic: the Usage and Cost Analytics API, totals only ----------

/** Both ends round down to the hour, as the API does, so the two windows line up. */
export function anthropicRange(w: Window) {
  const hour = (t: number) => new Date(Math.floor(t / 3_600_000) * 3_600_000).toISOString().replace('.000Z', 'Z');
  return { after: [hour(w.from), hour(w.to)], before: [hour(w.beforeFrom), hour(w.from)] } as const;
}
export function anthropicUrl(o: AnthropicOpts, what: 'cost' | 'usage', from: string, to: string, page = '') {
  const q = new URLSearchParams({ starting_at: from, ending_at: to, limit: '1000' });
  for (const id of o.workspaces) q.append('workspace_ids[]', id);
  if (page) q.set('page', page);
  return `${o.base}/v1/organizations/analytics/${what}?${q.toString()}`;
}
/** A page's total: dollars from cost rows (amount is in cents), tokens and requests from usage rows. */
export function anthropicSum(what: 'cost' | 'usage', body: unknown) {
  const rows = ((body as { data?: unknown[] } | null)?.data ?? []) as Record<string, Record<string, unknown>>[];
  let a = 0,
    b = 0;
  for (const r of rows)
    if (what === 'cost') a += Number(r.cost?.amount ?? 0) / 100;
    else {
      a += Number(r.usage?.total_tokens ?? 0);
      b += Number(r.usage?.requests ?? 0);
    }
  return { a, b };
}
