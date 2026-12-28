// Installing and updating the factory in a repo (src/update.ts, templates/factory.sh): `factory init` pins a release,
// `factory update` moves the pin with the settings, the plugin and the wrapper, and the wrapper runs the new release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseTags, pickRelease, initCli, updateCli, WRAPPER_MARK } from '../dist/update.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const T = 't'.repeat(40).replace(/t/g, 'd');
const TAGS = [
  `${A}\trefs/tags/v1.3.0`,
  `${T}\trefs/tags/v1.10.0`,
  `${C}\trefs/tags/v1.10.0^{}`,
  `${B}\trefs/tags/v1.4.0`,
  `${A}\trefs/tags/not-a-release`,
].join('\n');

test('releases: semver order, an annotated tag at its commit, other tags left out', () => {
  assert.deepEqual(parseTags(TAGS), [
    { tag: 'v1.10.0', sha: C },
    { tag: 'v1.4.0', sha: B },
    { tag: 'v1.3.0', sha: A },
  ]);
  const all = parseTags(TAGS);
  assert.equal(pickRelease(all)?.tag, 'v1.10.0');
  assert.equal(pickRelease(all, '1.4.0')?.sha, B);
  assert.equal(pickRelease(all, 'v9.9.9'), null);
});

function repo(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-update-'));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  return root;
}

/** A fake `claude` that records its calls and installs the commit the marketplace was added at, unless `sticky`. */
function deps(root, { sticky = false, missing = false } = {}) {
  const calls = [];
  const pluginsFile = path.join(root, '.claude-home', 'installed_plugins.json');
  let added = null;
  const record = (sha) => {
    fs.mkdirSync(path.dirname(pluginsFile), { recursive: true });
    fs.writeFileSync(
      pluginsFile,
      JSON.stringify({
        plugins: {
          'factory@software-factory': [{ scope: 'project', projectPath: path.resolve(root), gitCommitSha: sha }],
        },
      }),
    );
  };
  return {
    calls,
    pluginsFile,
    lsRemote: () => TAGS,
    template: () => `#!/usr/bin/env bash\n# ${WRAPPER_MARK}; new\n`,
    run: (cmd, args) => {
      if (missing) return { code: 127, out: '', err: '' };
      calls.push(args.join(' '));
      // Like the real CLI, every call rewrites the settings' key order.
      const sf = path.join(root, '.claude/settings.json');
      const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
      fs.writeFileSync(sf, JSON.stringify(Object.fromEntries(Object.entries(s).reverse())));
      if (args[2] === 'add') added = args[3].split('#')[1];
      if (args[1] === 'update' && !sticky) record(added);
      if (args[1] === 'install') record(added);
      return { code: 0, out: '', err: '' };
    },
  };
}

test('init pins the factory`s own release: pin, wrapper, gitignore, settings, plugin', () => {
  const root = repo({ '.gitignore': 'node_modules/' });
  const d = deps(root);
  const r = initCli([], root, d, '1.4.0');
  assert.equal(r.code, 0, r.err.join('\n'));
  assert.equal(fs.readFileSync(path.join(root, '.factory-version'), 'utf8'), `${B}\n`);
  assert.match(fs.readFileSync(path.join(root, 'scripts/factory.sh'), 'utf8'), /new/);
  assert.ok(fs.statSync(path.join(root, 'scripts/factory.sh')).mode & 0o100, 'the wrapper is executable');
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), 'node_modules/\n.factory-bin/\n');
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.extraKnownMarketplaces['software-factory'].source.ref, B);
  assert.equal(settings.enabledPlugins['factory@software-factory'], true);
  assert.deepEqual(d.calls, [
    `plugin marketplace add GuilhermeCampano/factory#${B} --scope project`,
    'plugin update factory@software-factory --scope project',
  ]);
  assert.match(r.out.join('\n'), /Pinned the factory at v1\.4\.0/);
});

test('init refuses to move a pin that is there: that is update`s job', () => {
  const root = repo({ '.factory-version': `${A}\n` });
  const r = initCli(['--no-plugin'], root, deps(root), '1.4.0');
  assert.equal(r.code, 2);
  assert.match(r.err[0], /already pins v1\.3\.0: use `scripts\/factory\.sh update`/);
});

test('update moves the pin to the latest release, reinstalls a plugin that stays behind, and keeps the settings bytes', () => {
  const settings = JSON.stringify({ model: 'opus', extraKnownMarketplaces: {}, enabledPlugins: {} }, null, 2) + '\n';
  const root = repo({
    '.factory-version': `${A}\n`,
    '.claude/settings.json': settings,
    'scripts/factory.sh': `# ${WRAPPER_MARK}; old\n`,
    'factory.json': JSON.stringify({ repo: 'o/r' }),
  });
  const d = deps(root, { sticky: true });
  const r = updateCli([], root, { ...d, pluginsFile: d.pluginsFile });
  assert.equal(fs.readFileSync(path.join(root, '.factory-version'), 'utf8'), `${C}\n`);
  assert.deepEqual(
    d.calls,
    [
      `marketplace add GuilhermeCampano/factory#${C} --scope project`,
      'update factory@software-factory --scope project',
      'uninstall factory@software-factory --scope project --keep-data',
      'install factory@software-factory --scope project',
    ].map((c) => `plugin ${c}`),
  );
  const out = r.out.join('\n');
  assert.match(out, /Moved the pin from v1\.3\.0 to v1\.10\.0/);
  assert.match(out, /Updated scripts\/factory\.sh/);
  assert.match(out, new RegExp(`plugin at ${C.slice(0, 7)}`));
  assert.match(out, /Next: commit \.factory-version, \.claude\/settings\.json, scripts\/factory\.sh, \.gitignore,/);
  const again = updateCli([], root, { ...d, pluginsFile: d.pluginsFile }).out.join('\n');
  assert.match(again, /The pin is already v1\.10\.0/);
  assert.match(again, /Nothing to commit/);
  const after = fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8');
  assert.ok(after.startsWith('{\n  "model": "opus"'), 'the CLI`s key order is put back');
  assert.equal(JSON.parse(after).extraKnownMarketplaces['software-factory'].source.ref, C);
});

test('update keeps a wrapper the repo wrote itself, and says what to do without Claude Code', () => {
  const root = repo({
    '.factory-version': `${A}\n`,
    'scripts/factory.sh': '# ours\n',
    'factory.json': JSON.stringify({ repo: 'o/r' }),
  });
  const r = updateCli(['v1.4.0'], root, deps(root, { missing: true }));
  assert.equal(fs.readFileSync(path.join(root, 'scripts/factory.sh'), 'utf8'), '# ours\n');
  const out = r.out.join('\n');
  assert.match(out, /Kept your own scripts\/factory\.sh/);
  assert.match(out, /Claude Code is not installed here/);
  assert.equal(fs.readFileSync(path.join(root, '.factory-version'), 'utf8'), `${B}\n`);
});

test('update --check says when a newer release is out', () => {
  const root = repo({ '.factory-version': `${B}\n` });
  const r = updateCli(['--check'], root, deps(root));
  assert.equal(r.code, 1);
  assert.match(r.out[0], /v1\.10\.0 is out; this repo pins v1\.4\.0/);
  fs.writeFileSync(path.join(root, '.factory-version'), `${C}\n`);
  assert.equal(updateCli(['--check'], root, deps(root)).code, 0);
});

test('update refuses an unknown release and a short --ref', () => {
  const root = repo({ '.factory-version': `${A}\n` });
  assert.equal(updateCli(['v9.0.0'], root, deps(root)).code, 2);
  assert.equal(updateCli(['--ref', 'abc'], root, deps(root)).code, 2);
});

test('the wrapper`s update runs the release it moves to, and refuses one from before update existed', () => {
  const root = repo({ '.factory-version': `${A}\n` });
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync('templates/factory.sh', path.join(root, 'scripts/factory.sh'));
  const bin = path.join(root, 'fakebin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'tags'), `${TAGS}\n`);
  fs.writeFileSync(
    path.join(bin, 'git'),
    [
      '#!/usr/bin/env bash',
      `if [[ "$3" == --refs ]]; then grep -v '\\^{}' "${bin}/tags"; exit; fi`,
      `for p in "\${@:4}"; do awk -v p="$p" '$2 == p' "${bin}/tags"; done`,
    ].join('\n'),
    { mode: 0o755 },
  );
  // A fake npm "installs" a factory that prints the commit it is and its arguments.
  fs.writeFileSync(
    path.join(bin, 'npm'),
    `#!/usr/bin/env bash\nref="\${@: -1}"; mkdir -p node_modules/.bin; printf '#!/usr/bin/env bash\\necho "ran %s $*"\\n' "\${ref##*#}" > node_modules/.bin/factory; chmod +x node_modules/.bin/factory\n`,
    { mode: 0o755 },
  );
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  delete env.FACTORY_BIN;
  delete env.FACTORY_REF;
  const latest = spawnSync('scripts/factory.sh', ['update'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(latest.stdout.trim(), `ran ${C} update`, latest.stderr);
  const old = spawnSync('scripts/factory.sh', ['update', 'v1.3.0'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(old.status, 2);
  assert.match(old.stderr, /v1\.3\.0 has no update command/);
});
