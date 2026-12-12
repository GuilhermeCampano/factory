#!/usr/bin/env node
// A fake AWS CLI for the `s3` publisher's tests: `aws s3 cp <file> s3://<bucket>/<key> [flags]` copies the file to
// $FAKE_AWS/<bucket>/<key> and appends the call to $FAKE_AWS/calls.jsonl. FAKE_AWS_FAIL=1 fails like a denied write.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const root = process.env.FAKE_AWS;
fs.appendFileSync(path.join(root, 'calls.jsonl'), `${JSON.stringify(args)}\n`);
if (process.env.FAKE_AWS_FAIL) {
  process.stderr.write(
    'upload failed: An error occurred (AccessDenied) when calling the PutObject operation: Access Denied\n',
  );
  process.exit(1);
}
const [service, verb, from, to] = args;
const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(to ?? '');
if (service !== 's3' || verb !== 'cp' || !m) {
  process.stderr.write(`fake aws: unexpected ${args.join(' ')}\n`);
  process.exit(2);
}
const dest = path.join(root, m[1], m[2]);
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.copyFileSync(from, dest);
