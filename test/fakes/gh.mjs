#!/usr/bin/env node
// A fake `gh` for the pipeline tests. State lives in $FAKE_GH/state.json: the issues, their comments and labels,
// and each PR's state and body. Every call is appended to $FAKE_GH/calls.jsonl.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.FAKE_GH;
const file = path.join(dir, 'state.json');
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
else if (cmd === 'api') {
  // An issue's events (who added which label); every other endpoint answers an empty list.
  const m = /issues\/(\d+)\/events/.exec(sub);
  out(m ? (s.issues.find((i) => i.number === Number(m[1]))?.events ?? []) : []);
} else if (cmd === 'issue' && sub === 'list')
  out(
    s.issues.map(({ number, title, labels, body, author }) => ({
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
  if (a.includes('--add-label')) i.labels = [...new Set([...i.labels, opt('--add-label')])];
  if (a.includes('--remove-label')) i.labels = i.labels.filter((l) => l !== opt('--remove-label'));
  save();
} else if (cmd === 'issue' && sub === 'view') out({ comments: issue().comments });
else if (cmd === 'pr') {
  const pr = (s.prs[id] ||= { state: 'OPEN', body: 'The builder wrote this.', ready: false });
  if (sub === 'view' && a.includes('-q')) out(pr.body);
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
} else {
  process.stderr.write(`fake gh: no answer for ${a.join(' ')}\n`);
  process.exit(1);
}
