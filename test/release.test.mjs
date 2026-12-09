// Releases: `factory --version` prints package.json's version, and every version has a CHANGELOG entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { entry } from '../scripts/changelog.mjs';

const root = path.join(import.meta.dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('factory --version prints the version and starts nothing', () => {
  for (const flag of ['--version', '-v'])
    assert.equal(
      execFileSync(process.execPath, [path.join(root, 'dist/server.js'), flag])
        .toString()
        .trim(),
      version,
    );
});

test("package.json's version has a CHANGELOG entry, used as the release notes", () => {
  const text = entry(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), version);
  assert.ok(text, `CHANGELOG.md needs "## [${version}] - <date>"`);
  assert.match(text, /### /);
  const cli = execFileSync(process.execPath, [path.join(root, 'scripts/changelog.mjs'), `v${version}`]).toString();
  assert.equal(cli.trim(), text);
});

test('an entry ends at the next version, and a missing one is refused', () => {
  const log = '# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2027-01-01\n\n- B\n\n## [0.1.0] - 2026-12-09\n\n- A\n';
  assert.equal(entry(log, '0.2.0'), '- B');
  assert.equal(entry(log, '0.1.0'), '- A');
  assert.equal(entry(log, '0.3.0'), null);
  assert.equal(entry(log, '0.1.00'), null);
  assert.throws(
    () => execFileSync(process.execPath, [path.join(root, 'scripts/changelog.mjs'), 'v9.9.9'], { stdio: 'pipe' }),
    /Command failed/,
  );
});
