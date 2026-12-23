// The watcher's built-in sources (OPS-11): PostHog, AWS and the Anthropic Console, each read with the owner's own
// credentials. Every query asks only for counts, rates, durations and dollars: the tests pin that no query can read
// or quote what a user wrote, and that a source that can't answer is unchecked, never healthy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  anthropicRange,
  awsMetrics,
  checkOptions,
  logsQuery,
  metricQueries,
  posthogQueries,
  stepValues,
  touched,
} from '../dist/sources.js';
import { readBuiltin } from '../dist/sourcerun.js';
import { checkWatch, judge } from '../dist/watch.js';

const H = 3_600_000;
const T0 = Date.parse('2026-12-10T10:00:00Z');
const win = (hours) => ({ hours, beforeFrom: T0 - hours * H, from: T0, to: T0 + hours * H });
const source = (raw) => {
  const c = checkWatch({ sources: [raw] });
  assert.deepEqual(c.errors, {});
  return c.sources[0];
};

test('built-in sources are checked field by field', () => {
  const e = {};
  checkOptions(
    'posthog',
    { project: 'abc', keyEnv: 'my key', funnels: [{ name: 'x', steps: ['a'] }] },
    (f, m) => (e[f] = m),
  );
  assert.deepEqual(e, {
    project: 'The PostHog project id, a number.',
    keyEnv: 'The name of the variable that holds a personal API key.',
    'funnels.0': 'A funnel has a name and at least two event names.',
  });
  assert.deepEqual(
    checkWatch({ sources: [{ name: 'AWS', kind: 'aws', region: 'Ireland', functions: ['a b'] }] }).errors,
    {
      'sources.0.region': 'An AWS region, like eu-west-1.',
      'sources.0.functions': 'Names and ids only.',
    },
  );
  assert.deepEqual(checkWatch({ sources: [{ name: 'X', kind: 'datadog' }] }).errors, {
    'sources.0.kind': 'A source is a command, posthog, aws or anthropic.',
  });
  // Defaults: Saolora's region and the EU PostHog host.
  assert.equal(source({ name: 'AWS', kind: 'aws' }).options.region, 'eu-west-1');
  assert.equal(source({ name: 'PostHog', kind: 'posthog', project: 123 }).options.host, 'https://eu.posthog.com');
  assert.equal(source({ name: 'Claude', kind: 'anthropic' }).options.keyEnv, 'ANTHROPIC_ADMIN_KEY');
});

test('no query can read user content: PostHog asks for counts, Logs Insights for a count, values go in as placeholders', () => {
  const o = checkOptions(
    'posthog',
    {
      project: 1,
      pages: { 'src/pages/Study*': '/study', 'src/pages/Settings*': "/settings'; DROP" },
      funnels: [{ name: 'Review', steps: ['review_started', 'review_finished'] }],
    },
    () => {},
  );
  const files = ['src/pages/Study.tsx', 'src/pages/Settings.tsx', 'README.md'];
  assert.deepEqual(touched(o.pages, files), ['/study', "/settings'; DROP"]);
  const qs = posthogQueries(o, win(1), files);
  assert.deepEqual(
    qs.map((q) => q.name),
    [
      'Errors',
      'New error issues',
      'Pageviews /study',
      'Bounce /study',
      "Pageviews /settings'; DROP",
      "Bounce /settings'; DROP",
      'Funnel Review',
    ],
  );
  for (const q of qs) {
    // The outer select is aggregates only, so a row is numbers, never an event's fields.
    assert.match(q.query, /^SELECT (countIf|uniqIf)\(/, q.name);
    assert.doesNotMatch(
      q.query,
      /\*|\$exception_(message|list|values)|\$current_url|properties\.(text|selection|\$el_text)/i,
      q.name,
    );
    // What the config or the release names goes in as a placeholder value, never into the text of the query.
    assert.doesNotMatch(q.query, /\/study|DROP|review_/, q.name);
  }
  assert.equal(qs[2].values.p0, '/study');
  assert.equal(qs[0].values.from, '2026-12-10 10:00:00');
  assert.equal(logsQuery([]), 'filter @message like /(?i)(error|exception)/ | stats count() as n');
  assert.equal(
    logsQuery(['POST /v1/sync/push', 'say "hi"']),
    'filter @message like /(?i)(error|exception)/ and (@message like "POST /v1/sync/push" or @message like "say \\"hi\\"") | stats count() as n',
  );
  const ms = awsMetrics(
    checkOptions('aws', { functions: ['api'], apis: ['abc'], distributions: ['E1'], tables: ['t'] }, () => {}),
  );
  assert.deepEqual(
    ms.map((m) => [m.name, m.stat, m.region]),
    [
      ['Lambda errors api', 'Sum', 'eu-west-1'],
      ['Lambda throttles api', 'Sum', 'eu-west-1'],
      ['p95 api', 'p95', 'eu-west-1'],
      ['API 4xx abc', 'Sum', 'eu-west-1'],
      ['API 5xx abc', 'Sum', 'eu-west-1'],
      ['CloudFront 5xx E1', 'Average', 'us-east-1'],
      ['DynamoDB read throttles t', 'Sum', 'eu-west-1'],
      ['DynamoDB write throttles t', 'Sum', 'eu-west-1'],
    ],
  );
  // A fall is the problem for pageviews and funnels, a rise for errors.
  assert.equal(judge({ name: 'p', before: 1000, after: 300, way: 'down', drop: 0.5, noise: 20 }), 'problem');
  assert.equal(judge({ name: 'p', before: 1000, after: 3000, way: 'down', drop: 0.5, noise: 20 }), 'ok');
  assert.deepEqual(anthropicRange({ beforeFrom: T0 - H + 600_000, from: T0 + 600_000, to: T0 + H + 600_000 }), {
    after: ['2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z'],
    before: ['2026-12-10T09:00:00Z', '2026-12-10T10:00:00Z'],
  });
});

async function server(handler) {
  const seen = [];
  const srv = http.createServer(async (q, r) => {
    let body = '';
    for await (const c of q) body += c;
    seen.push({ method: q.method, url: q.url, headers: q.headers, body: body ? JSON.parse(body) : null });
    const [code, out] = handler(q, body ? JSON.parse(body) : null);
    r.writeHead(code, { 'content-type': 'application/json' });
    r.end(JSON.stringify(out));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() };
}

test('PostHog: errors and the changed pages against the hour before; no key is unchecked', async (t) => {
  const ph = await server((q, b) => {
    const name =
      b.query.query.includes('$pageview') && b.query.query.includes('views')
        ? 'bounce'
        : b.query.query.includes('$pageview')
          ? 'views'
          : b.query.query.includes('GROUP BY issue')
            ? 'new'
            : 'errors';
    return [200, { results: [{ errors: [12, 3], new: [2, 0], views: [400, 410], bounce: [0.31, 0.3] }[name]] }];
  });
  t.after(ph.close);
  const s = source({ name: 'PostHog', kind: 'posthog', host: ph.url, project: 7, pages: { 'web/study/**': '/study' } });
  delete process.env.POSTHOG_PERSONAL_API_KEY;
  const none = await readBuiltin(s, win(1), []);
  assert.deepEqual(
    [none.status, none.note],
    ['unchecked', "Set POSTHOG_PERSONAL_API_KEY in the board's environment to read PostHog."],
  );
  assert.equal(ph.seen.length, 0);
  process.env.POSTHOG_PERSONAL_API_KEY = 'phx_test';
  t.after(() => delete process.env.POSTHOG_PERSONAL_API_KEY);
  const r = await readBuiltin(s, win(1), ['web/study/Deck.tsx']);
  assert.equal(r.status, 'problem');
  assert.deepEqual(
    r.checks.map((c) => [c.name, c.before, c.after, c.status]),
    [
      ['Errors', 3, 12, 'problem'],
      ['New error issues', 0, 2, 'problem'],
      ['Pageviews /study', 410, 400, 'ok'],
      ['Bounce /study', 0.3, 0.31, 'ok'],
    ],
  );
  assert.equal(r.checks[0].link, `${ph.url}/project/7/error_tracking`);
  assert.equal(ph.seen[0].url, '/api/projects/7/query/');
  assert.equal(ph.seen[0].headers.authorization, 'Bearer phx_test');
  assert.equal(ph.seen[0].body.query.kind, 'HogQLQuery');
});

test('AWS: alarms, metrics, error lines on the changed routes, cost and budget through the owner’s aws CLI', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-aws-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'calls.jsonl');
  // The fake answers by subcommand; the first window it is asked about (after the release) gets the bigger numbers.
  fs.writeFileSync(
    path.join(dir, 'aws'),
    `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const arg = (k) => (a.includes(k) ? a[a.indexOf(k) + 1] : undefined);
const after = (arg('--start-date') || arg('--start-time') || '').startsWith('2026-12-10T10') || arg('--start-time') === '${String(T0 / 1000)}' || (arg('--time-period') || '').startsWith('Start=2026-12-10');
const cmd = a[0] + ' ' + a[1];
const out = ({
  'cloudwatch describe-alarm-history': () => ({ AlarmHistoryItems: after ? [{ HistorySummary: 'Alarm updated from OK to ALARM' }, { HistorySummary: 'Alarm updated from ALARM to OK' }] : [] }),
  'cloudwatch get-metric-data': () => ({ MetricDataResults: JSON.parse(arg('--metric-data-queries')).map((q) => ({ Id: q.Id, Values: q.MetricStat.Metric.MetricName === 'Errors' ? [after ? 40 : 3] : q.MetricStat.Metric.MetricName === 'Duration' ? [after ? 420 : 400] : [] })) }),
  'logs start-query': () => ({ queryId: after ? 'qa' : 'qb' }),
  'logs get-query-results': () => ({ status: 'Complete', results: [[{ field: 'n', value: arg('--query-id') === 'qa' ? '25' : '4' }]] }),
  'ce get-cost-and-usage': () => ({ ResultsByTime: [{ Total: { UnblendedCost: { Amount: after ? '3.1' : '2.9' } } }] }),
  'sts get-caller-identity': () => ({ Account: '111122223333' }),
  'budgets describe-budget': () => ({ Budget: { BudgetLimit: { Amount: '45' }, CalculatedSpend: { ForecastedSpend: { Amount: '51.2' } } } }),
}[cmd] || (() => null))();
if (!out) { console.error('An error occurred (AccessDenied) when calling ' + cmd); process.exit(254); }
console.log(JSON.stringify(out));
`,
    { mode: 0o755 },
  );
  const PATH = process.env.PATH;
  process.env.PATH = `${dir}:${PATH}`;
  process.env.FACTORY_AWS_POLL_MS = '10';
  t.after(() => (process.env.PATH = PATH));
  const s = source({
    name: 'AWS',
    kind: 'aws',
    profile: 'watch-readonly',
    functions: ['saolora-api'],
    logGroups: ['/aws/lambda/saolora-api'],
    routes: { 'apps/api/src/**/sync/**': 'POST /v1/sync/push' },
    budget: 'monthly',
  });
  const r = await readBuiltin(s, win(24), ['apps/api/src/saolora_api/sync/push.py']);
  assert.equal(r.status, 'problem');
  assert.deepEqual(
    r.checks.map((c) => [c.name, c.before, c.after, c.status]),
    [
      ['Alarms', 0, 1, 'problem'],
      ['Lambda errors saolora-api', 3, 40, 'problem'],
      ['Lambda throttles saolora-api', 0, 0, 'ok'],
      ['p95 saolora-api', 400, 420, 'ok'],
      ['Error log lines on POST /v1/sync/push', 4, 25, 'problem'],
      ['Cost per day', 2.9, 3.1, 'ok'],
      ['Budget monthly forecast', null, 51.2, 'problem'],
    ],
  );
  const calls = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.ok(calls.every((c) => c.includes('--profile') && c[c.indexOf('--profile') + 1] === 'watch-readonly'));
  assert.ok(calls.every((c) => c.includes('--region')));
  // Read-only: every call is a describe, a get, a query or a caller identity.
  assert.ok(
    calls.every((c) => /^(describe-|get-|start-query$)/.test(c[1])),
    JSON.stringify(calls.map((c) => c[1])),
  );
  const q = calls.find((c) => c[1] === 'start-query');
  assert.equal(q[q.indexOf('--query-string') + 1], logsQuery(['POST /v1/sync/push']));
  // A 1 h window can't read Cost Explorer's whole days, and a denied call is unchecked with AWS's reason.
  const s2 = source({ name: 'AWS', kind: 'aws', tables: ['t'] });
  fs.writeFileSync(path.join(dir, 'aws'), '#!/bin/sh\necho "An error occurred (AccessDenied)" >&2\nexit 254\n', {
    mode: 0o755,
  });
  const r2 = await readBuiltin(s2, win(1), []);
  assert.equal(r2.status, 'unchecked');
  assert.deepEqual(
    r2.checks.map((c) => [c.name, c.status, c.note]),
    [
      ['Alarms', 'unchecked', 'An error occurred (AccessDenied)'],
      ['DynamoDB read throttles t', 'unchecked', 'An error occurred (AccessDenied)'],
      ['DynamoDB write throttles t', 'unchecked', 'An error occurred (AccessDenied)'],
      ['Cost per day', 'unchecked', 'Cost Explorer counts whole days: read from the 24 h window on.'],
    ],
  );
});

test('Anthropic: model cost, tokens and requests for the window, totals only; no data yet is unchecked', async (t) => {
  let refreshed = '2026-12-10T12:00:00Z';
  const api = await server((q) => {
    const u = new URL(q.url, 'http://x');
    const after = u.searchParams.get('starting_at') === '2026-12-10T10:00:00Z';
    const page = u.searchParams.get('page');
    if (u.pathname.endsWith('/cost'))
      return [
        200,
        page
          ? {
              data: [{ cost: { currency: 'USD', amount: '50.000000' } }],
              has_more: false,
              data_refreshed_at: refreshed,
            }
          : {
              data: [{ cost: { currency: 'USD', amount: after ? '1250.000000' : '300.000000' } }],
              has_more: after,
              next_page: 'p2',
              data_refreshed_at: refreshed,
            },
      ];
    return [
      200,
      {
        data: [{ usage: { total_tokens: after ? 900000 : 400000, requests: after ? 420 : 380 } }],
        has_more: false,
        data_refreshed_at: refreshed,
      },
    ];
  });
  t.after(api.close);
  process.env.ANTHROPIC_ADMIN_KEY = 'sk-ant-admin-test';
  t.after(() => delete process.env.ANTHROPIC_ADMIN_KEY);
  const s = source({ name: 'Claude', kind: 'anthropic', base: api.url, workspaces: ['wrkspc_1'], maxUsd: 20 });
  const r = await readBuiltin(s, win(1), []);
  assert.deepEqual(
    r.checks.map((c) => [c.name, c.before, c.after, c.status]),
    [
      ['Model cost', 3, 13, 'problem'],
      ['Model tokens', 400000, 900000, 'problem'],
      ['Model requests', 380, 420, 'ok'],
    ],
  );
  const first = api.seen[0];
  assert.equal(first.headers['x-api-key'], 'sk-ant-admin-test');
  assert.equal(first.headers['anthropic-beta'], 'analytics-usage-cost-2026-08-24');
  assert.ok(first.url.startsWith('/v1/organizations/analytics/'));
  assert.ok(api.seen.every((x) => new URL(x.url, 'http://x').searchParams.getAll('workspace_ids[]')[0] === 'wrkspc_1'));
  assert.ok(
    api.seen.every((x) => !/group_by/.test(x.url)),
    'totals only: nothing per key, user or request',
  );
  refreshed = null;
  const none = await readBuiltin(s, win(1), []);
  assert.deepEqual(
    [none.status, none.note],
    ['unchecked', 'No data has landed yet: the Console counts 4 to 24 hours late.'],
  );
});

test('each metric is read whole for the window and in about 12 steps for its chart, oldest first', () => {
  const m = {
    id: 'e',
    name: 'Errors',
    namespace: 'AWS/Lambda',
    metric: 'Errors',
    dims: {},
    stat: 'Sum',
    region: 'eu-west-1',
  };
  const H = 3600e3;
  const q = metricQueries([m], { beforeFrom: 0, from: 0, to: 24 * H, hours: 24 });
  assert.deepEqual(
    q.map((x) => [x.Id, x.MetricStat.Period]),
    [
      ['e', 86400],
      ['e_s', 7200],
    ],
  );
  assert.deepEqual(
    stepValues({
      Values: [3, 2, 1],
      Timestamps: ['2026-12-23T03:00:00Z', '2026-12-23T02:00:00Z', '2026-12-23T01:00:00Z'],
    }),
    [1, 2, 3],
  );
  assert.deepEqual(stepValues(undefined), []);
});
