// The board's states from the server's side: a GitHub read that fails is reported (and the factory keeps running),
// the next read clears it, and an empty repo is told apart from one not read yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factory } from './fakes/factory.mjs';

const SIGNED_OUT = 'To get started with GitHub CLI, please run:  gh auth login';

test('a GitHub read that fails is on the board, and Try again clears it once gh works', async () => {
  const f = await factory({}, { issues: [{ number: 1, title: 'A', labels: [] }], gh: { failing: SIGNED_OUT } });
  try {
    const b = await f.api('GET', '/api/board');
    assert.equal(b.loaded, false);
    assert.equal(b.loadError.auth, true);
    assert.match(b.loadError.text, /gh auth login/);
    assert.deepEqual(b.cards, []);
    const still = await f.api('POST', '/api/refresh', {});
    assert.equal(still.error, 'GitHub still didn’t answer.');
    f.setGh((s) => delete s.failing);
    assert.deepEqual(await f.api('POST', '/api/refresh', {}), { ok: true });
    const after = await f.api('GET', '/api/board');
    assert.equal(after.loadError, null);
    assert.equal(after.loaded, true);
    assert.deepEqual(
      after.cards.map((c) => c.number),
      [1],
    );
  } finally {
    f.close();
  }
});

test('a network error is not taken for a sign-in problem', async () => {
  const f = await factory({}, { issues: [], gh: { failing: 'error connecting to api.github.com' } });
  try {
    const b = await f.api('GET', '/api/board');
    assert.equal(b.loadError.auth, false);
  } finally {
    f.close();
  }
});

test('a repo with no issues is loaded and empty', async () => {
  const f = await factory({}, { issues: [] });
  try {
    const b = await f.api('GET', '/api/board');
    assert.equal(b.loaded, true);
    assert.equal(b.loadError, null);
    assert.deepEqual(b.cards, []);
  } finally {
    f.close();
  }
});
