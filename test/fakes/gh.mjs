#!/usr/bin/env node
// A fake `gh` for the pipeline tests. State lives in $FAKE_GH/state.json: the issues, their comments and labels,
// and each PR's state and body. Every call is appended to $FAKE_GH/calls.jsonl.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const dir = process.env.FAKE_GH;
const file = path.join(dir, 'state.json');
// The factory may call gh for several cards at once, as the real gh allows: each call holds a lock from its read to
// its exit, so two calls never write over each other's change.
const lock = path.join(dir, 'state.lock');
for (let i = 0; ; i++) {
  try {
    fs.mkdirSync(lock);
    break;
  } catch (e) {
    if (e.code !== 'EEXIST' || i > 2000) throw e;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}
process.on('exit', () => fs.rmSync(lock, { recursive: true, force: true }));
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(a) + '\n');
const opt = (k) => a[a.indexOf(k) + 1];
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
// Written to a temp file and renamed, so a test never reads it half written.
const save = () => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(s, null, 2));
  fs.renameSync(file + '.tmp', file);
};
const [cmd, sub, id] = a;
const issue = () => s.issues.find((i) => i.number === Number(id));

if (cmd === 'repo') out(s.repo);
else if (cmd === 'label') out('');
else if (
  cmd === 'api' &&
  sub === 'graphql' &&
  /projectV2|ProjectV2|issue\(number: \$n\) \{ id \}/.test(a.find((x) => x.startsWith('query=')) ?? '')
) {
  // OPS-06: `project` scripts a Project { owner, number, id, fields: [{ id, name, options? }], items: {} }; the fake
  // answers its fields, adds items and records each field value written as items[itemId][fieldName].
  const q = a.find((x) => x.startsWith('query=')).slice(6);
  const v = (k) => a.find((x) => x.startsWith(`${k}=`))?.slice(k.length + 1);
  const p = s.project;
  if (q.includes('repositoryOwner')) {
    const hit = p && p.owner === v('owner') && p.number === Number(v('number'));
    out({ data: { repositoryOwner: { projectV2: hit ? { id: p.id, fields: { nodes: p.fields } } : null } } });
  } else if (q.includes('issue(number: $n) { id }')) {
    const has = s.issues.some((i) => i.number === Number(v('n')));
    out({ data: { repository: { issue: has ? { id: `I_${v('n')}` } : null } } });
  } else if (q.includes('workflows(first')) {
    out({ data: { node: { workflows: { nodes: p.workflows ?? [] } } } });
  } else if (q.includes('addProjectV2ItemById')) {
    const id = `PVTI_${v('c')}`;
    p.items[id] ??= { content: v('c') };
    save();
    out({ data: { addProjectV2ItemById: { item: { id } } } });
  } else if (q.includes('updateProjectV2ItemFieldValue')) {
    const f = p.fields.find((x) => x.id === v('f'));
    const opt = /singleSelectOptionId: "([^"]+)"/.exec(q)?.[1];
    const iter = /iterationId: "([^"]+)"/.exec(q)?.[1];
    const text = /text: ("(?:[^"\\]|\\.)*")/.exec(q)?.[1];
    // An iteration is recorded by its title, as the Project shows it.
    const iterations = f.configuration ? [...f.configuration.iterations, ...f.configuration.completedIterations] : [];
    p.items[v('i')][f.name] = opt
      ? f.options.find((o) => o.id === opt).name
      : iter
        ? iterations.find((x) => x.id === iter).title
        : JSON.parse(text);
    save();
    out({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: v('i') } } } });
  } else if (q.includes('clearProjectV2ItemFieldValue')) {
    const f = p.fields.find((x) => x.id === v('f'));
    delete p.items[v('i')][f.name];
    save();
    out({ data: { clearProjectV2ItemFieldValue: { projectV2Item: { id: v('i') } } } });
  } else out({ errors: [{ message: 'fake gh: unknown Project query' }] });
} else if (cmd === 'api' && sub === 'graphql') {
  // The loop's one query per tick (src/snapshot.ts): answers the issues page and every c<n>/p<n> alias in the query.
  // `failing`: what gh says when it can't read the repo (signed out, no network), until a test clears it.
  if (s.failing) {
    process.stderr.write(`${s.failing}\n`);
    process.exit(1);
  }
  if (s.rateLimited > 0) {
    s.rateLimited--;
    save();
    process.stderr.write('gh: API rate limit exceeded for user ID 1. (HTTP 403)\n');
    process.exit(1);
  }
  const q = a.find((x) => x.startsWith('query=')) ?? '';
  const after = a.find((x) => x.startsWith('after='));
  const size = s.pageSize ?? 100;
  const start = after ? Number(after.slice(6)) : 0;
  // Only open issues, as the real query asks (`states: OPEN`); `closed: true` marks a closed one.
  const openIssues = s.issues.filter((i) => !i.closed);
  const page = openIssues.slice(start, start + size);
  const repository = {
    issues: {
      pageInfo: { hasNextPage: start + size < openIssues.length, endCursor: String(start + size) },
      nodes: page.map(({ number, title, labels, body, author, events = [], subIssues = [] }) => ({
        number,
        title,
        body,
        url: `https://github.com/${s.repo}/issues/${number}`,
        author: { login: author ?? s.repo.split('/')[0] },
        labels: { nodes: labels.map((name) => ({ name })) },
        timelineItems: {
          nodes: events.filter((e) => e.event === 'labeled').map((e) => ({ label: e.label, actor: e.actor })),
        },
        subIssues: { nodes: subIssues },
      })),
    },
  };
  for (const [, n] of q.matchAll(/\bc(\d+): issue\(/g)) {
    const i = s.issues.find((x) => x.number === Number(n));
    repository[`c${n}`] = i ? { comments: { nodes: i.comments } } : null;
  }
  for (const [, n] of q.matchAll(/\bp(\d+): pullRequest\(/g)) {
    const pr = (s.prs[n] ||= { state: 'OPEN', body: 'The builder wrote this.', ready: false });
    repository[`p${n}`] = {
      state: pr.state,
      additions: 10,
      deletions: 2,
      changedFiles: 3,
      mergeable: pr.mergeable ?? 'MERGEABLE',
      commits: {
        nodes: [
          {
            commit: {
              oid: pr.head ?? 'head1',
              statusCheckRollup: { contexts: { nodes: pr.checks ?? [{ name: 'check', conclusion: 'SUCCESS' }] } },
            },
          },
        ],
      },
    };
  }
  save();
  out({
    data: {
      rateLimit: {
        remaining: s.rateRemaining ?? 5000,
        resetAt: s.resetAt ?? new Date(Date.now() + 3600e3).toISOString(),
      },
      repository,
    },
  });
} else if (cmd === 'issue' && sub === 'list')
  out(
    s.issues
      .filter((i) => !i.closed)
      .map(({ number, title, labels, body, author }) => ({
        number,
        title,
        labels: labels.map((name) => ({ name })),
        body,
        author: { login: author ?? s.repo.split('/')[0] },
        url: `https://github.com/${s.repo}/issues/${number}`,
      })),
  );
else if (cmd === 'issue' && sub === 'comment') {
  issue().comments.push({
    body: opt('--body'),
    createdAt: new Date().toISOString(),
    author: { login: s.repo.split('/')[0] },
  });
  save();
} else if (cmd === 'issue' && sub === 'edit') {
  const i = issue();
  const added = a.flatMap((x, k) => (x === '--add-label' ? [a[k + 1]] : []));
  if (added.length) i.labels = [...new Set([...i.labels, ...added])];
  if (a.includes('--remove-label')) i.labels = i.labels.filter((l) => l !== opt('--remove-label'));
  save();
} else if (cmd === 'issue' && sub === 'view') out({ comments: issue().comments });
else if (cmd === 'issue' && (sub === 'close' || sub === 'reopen')) {
  // Closes (with `--reason` and an optional `--comment`) or reopens an issue; a parent's sub-issue list follows.
  const i = issue();
  i.closed = sub === 'close';
  if (i.closed) i.closeReason = opt('--reason') ?? 'completed';
  if (a.includes('--comment'))
    i.comments.push({
      body: opt('--comment'),
      createdAt: new Date().toISOString(),
      author: { login: s.repo.split('/')[0] },
    });
  for (const p of s.issues)
    for (const x of p.subIssues ?? []) if (x.number === i.number) x.state = i.closed ? 'CLOSED' : 'OPEN';
  save();
} else if (cmd === 'pr') {
  const pr = (s.prs[id] ||= { state: 'OPEN', body: 'The builder wrote this.', ready: false });
  if (sub === 'view' && a.includes('isDraft')) out(String(!pr.ready));
  else if (sub === 'view' && a.includes('-q')) out(pr.body);
  else if (sub === 'view')
    out({
      state: pr.state,
      additions: 10,
      deletions: 2,
      changedFiles: 3,
      statusCheckRollup: [{ name: 'check', conclusion: 'SUCCESS' }],
    });
  else if (sub === 'edit') pr.body = opt('--body');
  else if (sub === 'ready') pr.ready = true;
  save();
} else if (cmd === 'issue' && sub === 'create') {
  // A new issue, numbered after the highest one; prints its URL as gh does.
  const n = Math.max(0, ...s.issues.map((i) => i.number)) + 1;
  const labels = a.flatMap((x, k) => (x === '--label' ? [a[k + 1]] : []));
  s.issues.push({ number: n, title: opt('--title'), body: opt('--body'), labels, comments: [] });
  save();
  out(`https://github.com/${s.repo}/issues/${n}\n`);
} else if (cmd === 'api' && /^repos\/[^/]+\/[^/]+\/issues\/\d+$/.test(sub)) {
  // An issue's database id (`--jq .id`): the fake's is its number plus 1000.
  out(String(Number(sub.split('/').pop()) + 1000));
} else if (cmd === 'api' && a.some((x) => /\/sub_issues$/.test(x))) {
  // Adds a sub-issue (`-F sub_issue_id=<id>`) to the issue in the path.
  const p = a.find((x) => /\/sub_issues$/.test(x));
  const parent = s.issues.find((i) => i.number === Number(p.split('/').at(-2)));
  const child = s.issues.find((i) => i.number === Number(opt('-F').split('=')[1]) - 1000);
  parent.subIssues = [...(parent.subIssues ?? []), { number: child.number, title: child.title, state: 'OPEN' }];
  save();
  out('{}');
} else if (cmd === 'api' && a.some((x) => /\/actions\/workflows\/[^/]+\/dispatches$/.test(x))) {
  // A workflow_dispatch: `workflows[<file>]` scripts it ({ conclusion, run, polls }): `run` is a shell command the fake
  // runs at once with $REF (to commit to the branch, as a baselines refresh does); the run reads `in_progress` for
  // `polls` reads, then `completed`.
  const file = decodeURIComponent(
    a
      .find((x) => x.endsWith('/dispatches'))
      .split('/')
      .at(-2),
  );
  const ref = a.find((x) => x.startsWith('ref='))?.slice(4) ?? '';
  const w = s.workflows?.[file];
  if (!w) {
    process.stderr.write(`HTTP 404: workflow ${file} not found\n`);
    process.exit(1);
  }
  if (w.run) execSync(w.run, { env: { ...process.env, REF: ref }, stdio: 'ignore', shell: '/bin/sh' });
  s.runs = [
    ...(s.runs ?? []),
    {
      id: (s.runs?.length ?? 0) + 1,
      workflow: file,
      branch: ref,
      polls: w.polls ?? 0,
      // `conclusions` scripts one run after another (first dispatch, second, ...), then `conclusion` takes over.
      conclusion: w.conclusions?.shift() ?? w.conclusion ?? 'success',
      jobs: w.jobs ?? ['deploy'],
      inputs: Object.fromEntries(
        a.filter((x) => /^inputs\[/.test(x)).map((x) => [x.slice(7, x.indexOf(']')), x.slice(x.indexOf('=') + 1)]),
      ),
      created_at: new Date().toISOString(),
      html_url: `https://github.com/${s.repo}/actions/runs/${(s.runs?.length ?? 0) + 1}`,
    },
  ];
  save();
  out('');
} else if (cmd === 'api' && /\/actions\/workflows\/[^/]+\/runs\?/.test(sub)) {
  const file = decodeURIComponent(sub.split('/actions/workflows/')[1].split('/')[0]);
  const branch = decodeURIComponent(/branch=([^&]+)/.exec(sub)?.[1] ?? '');
  const runs = (s.runs ?? []).filter((r) => r.workflow === file && r.branch === branch);
  const seen = runs.map((r) => ({
    id: r.id,
    status: r.polls > 0 ? 'in_progress' : 'completed',
    conclusion: r.polls > 0 ? null : r.conclusion,
    created_at: r.created_at,
    html_url: r.html_url,
  }));
  for (const r of runs) if (r.polls > 0) r.polls--;
  save();
  out({ workflow_runs: seen });
} else if (cmd === 'api' && a.some((x) => /\/actions\/runs\/\d+\/cancel$/.test(x))) {
  const id = Number(
    a
      .find((x) => x.endsWith('/cancel'))
      .split('/actions/runs/')[1]
      .split('/')[0],
  );
  const r = (s.runs ?? []).find((x) => x.id === id);
  if (r) Object.assign(r, { polls: 0, conclusion: 'cancelled', cancelled: true });
  save();
  out('');
} else if (cmd === 'api' && /\/actions\/runs\/\d+(\/jobs)?$/.test(sub)) {
  // One run (a deploy follows it until it ends), or its jobs: both read the run's `polls` like the list does.
  const r = (s.runs ?? []).find((x) => x.id === Number(sub.split('/actions/runs/')[1].split('/')[0]));
  const status = r.polls > 0 ? 'in_progress' : 'completed',
    conclusion = r.polls > 0 ? null : r.conclusion;
  if (sub.endsWith('/jobs')) out({ jobs: (r.jobs ?? []).map((name) => ({ name, status, conclusion })) });
  else {
    if (r.polls > 0) r.polls--;
    save();
    out({ id: r.id, status, conclusion, created_at: r.created_at, html_url: r.html_url });
  }
} else if (
  cmd === 'api' &&
  /^repos\/[^/]+\/[^/]+\/statuses\/[0-9a-f]+$/.test(a.find((x) => x.includes('/statuses/')) ?? '')
) {
  // Local CI posts a commit status: kept by SHA, newest first like the API, and shown in the rollup of each PR on it.
  const sha = a.find((x) => x.includes('/statuses/')).split('/statuses/')[1];
  const v = (k) => a.find((x) => x.startsWith(`${k}=`))?.slice(k.length + 1);
  const status = { context: v('context'), state: v('state'), description: v('description') ?? '' };
  ((s.statuses ??= {})[sha] ??= []).unshift(status);
  for (const pr of Object.values(s.prs))
    if (pr.head === sha)
      (pr.checks ??= []).push({
        context: status.context,
        state: status.state.toUpperCase(),
        targetUrl: '',
        createdAt: new Date().toISOString(),
      });
  save();
  out(status);
} else if (cmd === 'api' && /\/commits\/[0-9a-f]+\/check-runs/.test(sub)) {
  // A commit's check runs (CI on the base branch's head, src/mainci.ts): `checkRuns[<sha>]` scripts them.
  out({ check_runs: (s.checkRuns ?? {})[sub.split('/commits/')[1].split('/')[0]] ?? [] });
} else if (cmd === 'api' && /\/commits\/[0-9a-f]+\/statuses/.test(sub)) {
  out((s.statuses ?? {})[sub.split('/commits/')[1].split('/')[0]] ?? []);
} else {
  process.stderr.write(`fake gh: no answer for ${a.join(' ')}\n`);
  process.exit(1);
}
