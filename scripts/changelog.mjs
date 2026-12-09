// Prints the CHANGELOG.md entry for one version: `node scripts/changelog.mjs 0.2.0`.
// The release workflow uses it for the release notes, and fails when the entry is missing.
import fs from 'node:fs';
import path from 'node:path';

export function entry(changelog, version) {
  const head = new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\][^\\n]*\\n`, 'm').exec(changelog);
  if (!head) return null;
  const rest = changelog.slice(head.index + head[0].length);
  const next = rest.search(/^## \[/m);
  return (next < 0 ? rest : rest.slice(0, next)).trim() || null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const version = (process.argv[2] || '').replace(/^v/, '');
  const text = entry(fs.readFileSync(path.join(import.meta.dirname, '../CHANGELOG.md'), 'utf8'), version);
  if (!text) {
    console.error(`CHANGELOG.md has no entry for ${version}: add "## [${version}] - <date>" with what changed.`);
    process.exit(1);
  }
  console.log(text);
}
