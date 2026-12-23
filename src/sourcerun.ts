// The watcher's built-in sources (OPS-11): each reads one service with the owner's own credentials (an environment
// variable, or the `aws` CLI's profile) and answers counts for the window after a release and the one before it.
// A part that can't be read is an unchecked check with the reason, never a zero. The queries are in src/sources.ts.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  alarmCount,
  anthropicRange,
  anthropicSum,
  anthropicUrl,
  awsMetrics,
  day,
  logsQuery,
  metricQueries,
  stepValues,
  posthogCheck,
  posthogQueries,
  touched,
  type AnthropicOpts,
  type AwsOpts,
  type PosthogOpts,
  type Window,
} from './sources.js';
import { judge, seriesOf, type Check, type Link, type Source, type SourceResult, type Verdict } from './watch.js';
import { errText } from './types.js';

const run = promisify(execFile);
const ANTHROPIC_VERSION = '2026-10-21';
const ANALYTICS_BETA = 'analytics-usage-cost-2026-08-24';

const missing = (name: string, why: string): Check => ({ name, before: null, after: null, note: why });
function result(s: Source, checks: Check[], links: Link[], note = ''): SourceResult {
  const judged = checks.map((c) => ({ ...c, status: judge(c) }));
  const status: Verdict = !judged.length
    ? 'unchecked'
    : judged.some((c) => c.status === 'problem')
      ? 'problem'
      : judged.every((c) => c.status === 'unchecked')
        ? 'unchecked'
        : 'ok';
  const unchecked = judged.filter((c) => c.status === 'unchecked').map((c) => c.note ?? '');
  return {
    id: s.id,
    name: s.name,
    status,
    checks: judged,
    links,
    note: note || (status === 'unchecked' ? (unchecked[0] ?? 'It read nothing.') : ''),
  };
}

// ---------- PostHog ----------

async function posthog(s: Source, o: PosthogOpts, w: Window, files: string[]): Promise<SourceResult> {
  const key = process.env[o.keyEnv];
  if (!key) return result(s, [], [], `Set ${o.keyEnv} in the board's environment to read PostHog.`);
  const base = `${o.host}/project/${o.project}`;
  const checks: Check[] = [];
  for (const q of posthogQueries(o, w, files)) {
    const link = q.name.includes('rror') ? `${base}/error_tracking` : `${base}/web`;
    try {
      const r = await fetch(`${o.host}/api/projects/${o.project}/query/`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: { kind: 'HogQLQuery', query: q.query, values: q.values } }),
        signal: AbortSignal.timeout(Math.max(5, s.timeout - 5) * 1000),
      });
      if (!r.ok) throw new Error(`PostHog answered ${String(r.status)}`);
      const body = (await r.json()) as { results?: unknown[] };
      checks.push(posthogCheck(q, body.results?.[0], link));
    } catch (e) {
      checks.push({ ...missing(q.name, errText(e)), link });
    }
  }
  return result(s, checks, [
    { title: 'Error tracking', url: `${base}/error_tracking` },
    { title: 'Web analytics', url: `${base}/web` },
  ]);
}

// ---------- AWS ----------

async function aws(o: AwsOpts, region: string, args: string[], ms: number): Promise<unknown> {
  const { stdout } = await run(
    'aws',
    [...args, '--region', region, '--output', 'json', ...(o.profile ? ['--profile', o.profile] : [])],
    { timeout: ms, maxBuffer: 8 << 20, env: process.env },
  );
  return stdout.trim() ? (JSON.parse(stdout) as unknown) : null;
}
const isoS = (t: number) => new Date(t).toISOString();
const short = (e: unknown) => errText(e).split('\n').filter(Boolean).at(-1)?.slice(0, 200) ?? 'it failed';

async function awsSource(s: Source, o: AwsOpts, w: Window, files: string[]): Promise<SourceResult> {
  const ms = Math.max(5, s.timeout - 5) * 1000;
  const cw = `https://${o.region}.console.aws.amazon.com/cloudwatch/home?region=${o.region}`;
  const checks: Check[] = [];
  // Each read for the window after the release, then the one before.
  const pair = <T>(f: (a: number, b: number) => Promise<T>) => Promise.all([f(w.from, w.to), f(w.beforeFrom, w.from)]);
  // Alarms that went to ALARM in each window.
  try {
    const [after, before] = await pair(async (a, b) =>
      alarmCount(
        await aws(
          o,
          o.region,
          [
            'cloudwatch',
            'describe-alarm-history',
            '--history-item-type',
            'StateUpdate',
            '--start-date',
            isoS(a),
            '--end-date',
            isoS(b),
            '--max-items',
            '500',
          ],
          ms,
        ),
      ),
    );
    checks.push({ name: 'Alarms', before, after, noise: 0, link: `${cw}#alarmsV2:` });
  } catch (e) {
    checks.push(missing('Alarms', short(e)));
  }
  // Metrics, one datapoint per window, grouped by region (CloudFront's are in us-east-1).
  const metrics = awsMetrics(o);
  for (const region of [...new Set(metrics.map((m) => m.region))]) {
    const mine = metrics.filter((m) => m.region === region);
    try {
      const [after, before] = await pair(async (a, b) => {
        const out = (await aws(
          o,
          region,
          [
            'cloudwatch',
            'get-metric-data',
            '--metric-data-queries',
            JSON.stringify(metricQueries(mine, { ...w, from: a, to: b })),
            '--start-time',
            isoS(a),
            '--end-time',
            isoS(b),
          ],
          ms,
        )) as { MetricDataResults?: { Id: string; Values?: number[]; Timestamps?: string[] }[] } | null;
        return new Map((out?.MetricDataResults ?? []).map((r) => [r.Id, r]));
      });
      for (const m of mine) {
        // No datapoint means nothing happened for a count, but no reading for a duration or a rate.
        const val = (vals: number[] | undefined) =>
          vals?.length
            ? vals.reduce((x, y) => x + y, 0) / (m.stat === 'Sum' ? 1 : vals.length)
            : m.stat === 'Sum'
              ? 0
              : null;
        const series = seriesOf({
          before: stepValues(before.get(`${m.id}_s`)),
          after: stepValues(after.get(`${m.id}_s`)),
        });
        checks.push({
          name: m.name,
          before: val(before.get(m.id)?.Values),
          after: val(after.get(m.id)?.Values),
          ...(m.unit ? { unit: m.unit } : {}),
          ...(series ? { series } : {}),
          ...m.shape,
          link: `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#metricsV2`,
        });
      }
    } catch (e) {
      for (const m of mine) checks.push(missing(m.name, short(e)));
    }
  }
  // Error lines in the logs, on the routes the release changed when the config maps them.
  if (o.logGroups.length) {
    const routes = touched(o.routes, files);
    const name = routes.length ? `Error log lines on ${routes.join(', ')}` : 'Error log lines';
    try {
      const [after, before] = await pair(async (a, b) => {
        const started = (await aws(
          o,
          o.region,
          [
            'logs',
            'start-query',
            '--log-group-names',
            ...o.logGroups,
            '--start-time',
            String(Math.floor(a / 1000)),
            '--end-time',
            String(Math.floor(b / 1000)),
            '--query-string',
            logsQuery(routes),
          ],
          ms,
        )) as { queryId?: string } | null;
        if (!started?.queryId) throw new Error('Logs Insights gave no query id.');
        for (let i = 0; i < 40; i++) {
          const r = (await aws(o, o.region, ['logs', 'get-query-results', '--query-id', started.queryId], ms)) as {
            status?: string;
            results?: { field: string; value: string }[][];
          } | null;
          if (r?.status === 'Complete') return Number(r.results?.[0]?.find((f) => f.field === 'n')?.value ?? 0);
          if (r?.status && !['Scheduled', 'Running'].includes(r.status))
            throw new Error(`The Logs Insights query ended: ${r.status}.`);
          await new Promise((ok) => setTimeout(ok, Number(process.env.FACTORY_AWS_POLL_MS) || 1500));
        }
        throw new Error('The Logs Insights query took too long.');
      });
      checks.push({
        name,
        before,
        after,
        noise: 5,
        link: `${cw}#logsV2:logs-insights`,
      });
    } catch (e) {
      checks.push(missing(name, short(e)));
    }
  }
  // Cost per day: Cost Explorer counts whole days, so only from the 24 h window on.
  if (o.cost) {
    if (w.hours < 24)
      checks.push(missing('Cost per day', 'Cost Explorer counts whole days: read from the 24 h window on.'));
    else
      try {
        const [after, before] = await pair(async (a, b) => {
          const out = (await aws(
            o,
            'us-east-1',
            [
              'ce',
              'get-cost-and-usage',
              '--time-period',
              `Start=${day(a)},End=${day(b)}`,
              '--granularity',
              'DAILY',
              '--metrics',
              'UnblendedCost',
            ],
            ms,
          )) as { ResultsByTime?: { Total?: { UnblendedCost?: { Amount?: string } } }[] } | null;
          const days = out?.ResultsByTime ?? [];
          const sum = days.reduce((x, d) => x + Number(d.Total?.UnblendedCost?.Amount ?? 0), 0);
          return days.length ? Math.round((sum / days.length) * 100) / 100 : null;
        });
        checks.push({
          name: 'Cost per day',
          before,
          after,
          unit: ' USD',
          noise: 1,
          link: 'https://us-east-1.console.aws.amazon.com/cost-management/home#/cost-explorer',
        });
      } catch (e) {
        checks.push(missing('Cost per day', short(e)));
      }
  }
  if (o.budget)
    try {
      const me = (await aws(o, o.region, ['sts', 'get-caller-identity'], ms)) as { Account?: string } | null;
      const out = (await aws(
        o,
        'us-east-1',
        ['budgets', 'describe-budget', '--account-id', me?.Account ?? '', '--budget-name', o.budget],
        ms,
      )) as {
        Budget?: {
          BudgetLimit?: { Amount?: string };
          CalculatedSpend?: { ActualSpend?: { Amount?: string }; ForecastedSpend?: { Amount?: string } };
        };
      } | null;
      const b = out?.Budget;
      const limit = Number(b?.BudgetLimit?.Amount ?? NaN);
      const forecast = Number(b?.CalculatedSpend?.ForecastedSpend?.Amount ?? NaN);
      checks.push({
        name: `Budget ${o.budget} forecast`,
        before: null,
        after: Number.isFinite(forecast) ? Math.round(forecast * 100) / 100 : null,
        unit: ' USD',
        ...(Number.isFinite(limit) ? { max: limit } : {}),
        note: Number.isFinite(limit) ? `The budget is ${String(limit)} USD this month.` : '',
        link: 'https://us-east-1.console.aws.amazon.com/billing/home#/budgets',
      });
    } catch (e) {
      checks.push(missing(`Budget ${o.budget} forecast`, short(e)));
    }
  return result(s, checks, [{ title: 'CloudWatch', url: cw }]);
}

// ---------- Anthropic ----------

async function anthropic(s: Source, o: AnthropicOpts, w: Window): Promise<SourceResult> {
  const key = process.env[o.keyEnv];
  if (!key) return result(s, [], [], `Set ${o.keyEnv} (an Admin API key) in the board's environment.`);
  const headers = { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION, 'anthropic-beta': ANALYTICS_BETA };
  const total = async (what: 'cost' | 'usage', [from, to]: readonly [string, string]) => {
    let a = 0,
      b = 0,
      page = '',
      refreshed: string | null = null;
    for (let i = 0; i < 20; i++) {
      const r = await fetch(anthropicUrl(o, what, from, to, page), {
        headers,
        signal: AbortSignal.timeout(Math.max(5, s.timeout - 5) * 1000),
      });
      if (!r.ok) throw new Error(`The Anthropic API answered ${String(r.status)}.`);
      const body = (await r.json()) as { has_more?: boolean; next_page?: string; data_refreshed_at?: string | null };
      const sum = anthropicSum(what, body);
      a += sum.a;
      b += sum.b;
      refreshed = body.data_refreshed_at ?? refreshed;
      if (!body.has_more || !body.next_page) break;
      page = body.next_page;
    }
    return { a, b, refreshed };
  };
  const range = anthropicRange(w);
  const link = 'https://platform.claude.com/spending/cost';
  try {
    const [ca, cb, ua, ub] = await Promise.all([
      total('cost', range.after),
      total('cost', range.before),
      total('usage', range.after),
      total('usage', range.before),
    ]);
    if (!ca.refreshed && !ua.refreshed)
      return result(
        s,
        [],
        [{ title: 'Console cost', url: link }],
        'No data has landed yet: the Console counts 4 to 24 hours late.',
      );
    const late =
      ca.refreshed && Date.parse(ca.refreshed) < w.to ? `Counted up to ${ca.refreshed}; the rest lands later.` : '';
    const money = (x: number) => Math.round(x * 100) / 100;
    return result(
      s,
      [
        {
          name: 'Model cost',
          before: money(cb.a),
          after: money(ca.a),
          unit: ' USD',
          noise: 1,
          ...(o.maxUsd ? { max: o.maxUsd } : {}),
          link,
          ...(late ? { note: late } : {}),
        },
        { name: 'Model tokens', before: ub.a, after: ua.a, rise: 2, noise: 100_000 },
        { name: 'Model requests', before: ub.b, after: ua.b, rise: 2, noise: 100 },
      ],
      [{ title: 'Console cost', url: link }],
    );
  } catch (e) {
    return result(s, [], [], short(e));
  }
}

/** Reads a built-in source; never throws, and a slow one is unchecked once its timeout passes. */
export async function readBuiltin(s: Source, w: Window, files: string[]): Promise<SourceResult> {
  const read =
    s.kind === 'posthog'
      ? posthog(s, s.options as PosthogOpts, w, files)
      : s.kind === 'aws'
        ? awsSource(s, s.options as AwsOpts, w, files)
        : anthropic(s, s.options as AnthropicOpts, w);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<SourceResult>((ok) => {
    timer = setTimeout(() => ok(result(s, [], [], `It didn't answer in ${String(s.timeout)} s.`)), s.timeout * 1000);
  });
  try {
    return await Promise.race([read.catch((e: unknown) => result(s, [], [], short(e))), late]);
  } finally {
    clearTimeout(timer);
  }
}
