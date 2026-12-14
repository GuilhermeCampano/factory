// The AWS guidance server (src/awsdocs.ts, the `aws-docs` entry of src/crew.ts): read-only, unsigned, no account, and
// listed only by the agents that use it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AWS_DOCS_ARGS, AWS_DOCS_ENV, AWS_DOCS_TOOLS, AWS_PROXY, awsDocsServer } from '../dist/awsdocs.js';

// Same parsing as loadAgent in src/crew.ts (importing crew.js needs a GitHub repo).
const list = (v) =>
  (v || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

const root = path.join(import.meta.dirname, '..');
const agent = (n) => fs.readFileSync(path.join(root, 'agents', `${n}.md`), 'utf8');
const mcpOf = (n) => list(/^mcp:\s*(.*)$/m.exec(agent(n).split('---')[1])?.[1]);

test('the server starts the pinned proxy read-only, unsigned and without telemetry', () => {
  assert.match(AWS_PROXY, /^mcp-proxy-for-aws@\d+\.\d+\.\d+$/, 'pinned, never @latest');
  assert.equal(AWS_DOCS_ARGS[0], AWS_PROXY);
  assert.match(AWS_DOCS_ARGS[1], /^https:\/\/aws-mcp\./);
  for (const flag of ['--skip-auth', '--read-only', '--disable-telemetry'])
    assert.ok(AWS_DOCS_ARGS.includes(flag), flag);
  assert.ok(!AWS_DOCS_ARGS.some((a) => /profile/i.test(a)), 'no profile');
});

test('no credentials reach it, and none of its tools runs in an account', () => {
  assert.deepEqual(Object.keys(AWS_DOCS_ENV).sort(), [
    'AWS_CONFIG_FILE',
    'AWS_EC2_METADATA_DISABLED',
    'AWS_SHARED_CREDENTIALS_FILE',
  ]);
  assert.ok(!Object.keys(AWS_DOCS_ENV).some((k) => /PROFILE|KEY|TOKEN|SECRET/.test(k)));
  assert.equal(AWS_DOCS_ENV.AWS_SHARED_CREDENTIALS_FILE, '/dev/null');
  assert.ok(!AWS_DOCS_TOOLS.some((t) => /run_script|presigned/.test(t)));
  assert.ok(AWS_DOCS_TOOLS.includes('aws___retrieve_skill') && AWS_DOCS_TOOLS.includes('aws___search_documentation'));
});

test('only the Planner and the Reviewer list aws-docs, and it is in the registry', () => {
  assert.deepEqual(mcpOf('planner'), ['aws-docs']);
  assert.deepEqual(mcpOf('reviewer'), ['aws-docs']);
  assert.deepEqual(mcpOf('builder'), []);
  assert.deepEqual(mcpOf('verifier'), ['playwright']);
  assert.match(fs.readFileSync(path.join(root, 'src/crew.ts'), 'utf8'), /'aws-docs': awsDocsServer/);
  const cfg = awsDocsServer();
  assert.equal(cfg.type, 'stdio');
  assert.equal(cfg.command, 'uvx');
  assert.deepEqual(cfg.args, AWS_DOCS_ARGS);
  assert.deepEqual(cfg.env, AWS_DOCS_ENV);
});
