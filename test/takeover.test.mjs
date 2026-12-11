// Taking a card's agent session over in Claude Code: one command per agent, blocked while it works or once the
// worktree is gone; and the board serves it on the card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shellWord, takeOvers } from '../dist/takeover.js';
import { factory } from './fakes/factory.mjs';

test('a word the shell would split or expand is quoted, a plain one is not', () => {
  assert.equal(shellWord('/home/me/app/.factory/worktrees/pay-01-x'), '/home/me/app/.factory/worktrees/pay-01-x');
  assert.equal(shellWord('/Users/Gui Campano/app'), "'/Users/Gui Campano/app'");
  assert.equal(shellWord("it's $HOME"), "'it'\\''s $HOME'");
});

test('each agent with a session gets its command, in the crew’s order', () => {
  const card = { worktree: '/w/my card', sessions: { builder: 'b-1', planner: 'p-1' } };
  const list = takeOvers(card, (a) => a === 'builder', true);
  assert.deepEqual(
    list.map((t) => [t.agent, t.command, t.blocked]),
    [
      ['planner', "cd '/w/my card' && claude --resume p-1", null],
      ['builder', "cd '/w/my card' && claude --resume b-1", 'running'],
    ],
  );
  assert.deepEqual(
    takeOvers(card, () => false, false).map((t) => t.blocked),
    ['gone', 'gone'],
  );
  assert.deepEqual(
    takeOvers({ worktree: '/w', sessions: {} }, () => false, true),
    [],
  );
});

test('the card lists the Planner’s session to take over once it has one', async (t) => {
  const plan = { text: 'Plan ready.', questions: [{ text: 'Which list?', options: ['a', 'b'], recommended: 0 }] };
  const f = await factory({ planner: [plan] });
  t.after(f.close);
  await f.run();
  await f.stopped();
  const card = await f.api('GET', '/api/card?n=1');
  assert.equal(card.takeOver.length, 1);
  const [p] = card.takeOver;
  assert.equal(p.agent, 'planner');
  assert.equal(p.blocked, null, 'the Planner is waiting on the owner, not working');
  assert.match(p.command, new RegExp(`^cd \\S+ && claude --resume ${p.session}$`));
});
