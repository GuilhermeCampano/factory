// The board in a real browser, on fakes: open a card, answer a stop by keyboard alone, and an axe scan of
// every page at desktop and phone widths (WCAG 2.1 A and AA). Run with `npm run e2e`.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { factory } from '../test/fakes/factory.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const highImpactPlan = {
  status: 'ready',
  summary: 'Split a payout between partners.',
  impact: 'high',
  impactReason: 'money moves',
};
const rest = {
  builder: [{ status: 'built', summary: 'Built it.', pr: 3 }],
  reviewer: [{ status: 'clean', summary: 'No blockers.' }],
  verifier: [
    {
      status: 'pass',
      summary: 'Every case passed.',
      evidence: 'H1 passed.',
      cases: [{ id: 'H1', kind: 'happy', text: 'the split adds up', result: 'pass', proof: 'Seen.' }],
    },
  ],
};
const issues = [
  { number: 1, title: 'PAY-01: Split payouts', labels: [] },
  { number: 2, title: 'PAY-02: Refunds', labels: ['P1'] },
  { number: 5, title: 'PAY: Payments', labels: ['epic'], body: 'The brief: docs/epics/pay.md' },
];

// WCAG 2.1 A and AA on what the page shows now.
async function expectNoAxeViolations(page) {
  // Settled colours only: a tab or station fading in reads as low contrast halfway through its transition.
  await page.evaluate(() =>
    Promise.all(
      globalThis.document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}

// A board with one card stopped on "approve the plan".
async function stoppedBoard() {
  const f = await factory({ planner: [highImpactPlan], ...rest }, { issues });
  await f.run();
  await f.stopped('approve the plan');
  return f;
}

test('a stop is answered by keyboard alone', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'keyboard journeys are for desktop');
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    await expect(page.locator('#turncount')).toHaveText('1');
    await page.keyboard.press('y'); // Your turn opens with the cursor on the first thing waiting for you
    await expect(page.locator('#nav-d1')).toBeFocused();
    await page.keyboard.press('Enter');
    const side = page.locator('#side');
    await expect(side).toBeVisible();
    await expect(side).toContainText('approve the plan');
    // Tab to the recommended option: pressing it sends it.
    const approve = side.getByRole('button', { name: /^a\) approve/ });
    for (let i = 0; i < 12 && !(await approve.evaluate((el) => el === el.ownerDocument.activeElement)); i++)
      await page.keyboard.press('Tab');
    await expect(approve).toBeFocused();
    await page.keyboard.press('Enter');
    await f.until('merge');
    const send = side.getByRole('button', { name: /^a\) approve/ });
    await expect(send).toHaveCount(0); // the stop is gone from the open card
  } finally {
    f.close();
  }
});

// An option is a button that sends itself; the box under it only adds words, and replanning needs them.
test('an option sends itself, with any words added', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    await page.goto(`${f.url}#/card/1`);
    const side = page.locator('#side');
    await expect(side).toContainText('approve the plan');
    await expect(side.getByRole('button', { name: 'Send the answer' })).toHaveCount(0);
    await expect(side.locator('#own')).toHaveValue('');
    // Replan with no notes: nothing is sent, and the notes box asks for them.
    await side.getByRole('button', { name: /^b\) replan with my notes/ }).click();
    await expect(side.getByRole('alert')).toContainText('Write your notes below first');
    await expect(side.locator('#own')).toBeFocused();
    expect(
      f
        .ghState()
        .issues.find((i) => i.number === 1)
        .comments.some((c) => /^approve/.test(c.body)),
    ).toBe(false);
    // Words, then approve: one answer, the choice first.
    await side.locator('#own').fill('Keep the old payout file too.');
    await side.getByRole('button', { name: /^a\) approve/ }).click();
    await f.until('merge');
    const said = f
      .ghState()
      .issues.find((i) => i.number === 1)
      .comments.map((c) => c.body);
    expect(said.filter((x) => x.startsWith('approve\n\nKeep the old payout file too.\n'))).toHaveLength(1);
  } finally {
    f.close();
  }
});

// Several questions: pick one per question (each starts on its recommended option), then send them together.
test('several questions are sent together, and words alone can replace the choices', async ({ page }) => {
  const asks = {
    status: 'questions',
    summary: 'Two things first.',
    questions: [
      { text: 'Round to?', options: ['cents', 'whole units'], recommended: 0 },
      { text: 'Who sees it?', options: ['owners', 'everyone'], recommended: 0 },
    ],
  };
  const f = await factory({ planner: [asks, asks, highImpactPlan], ...rest }, { issues });
  try {
    await f.run();
    await f.stopped('plan questions');
    await page.goto(`${f.url}#/card/1`);
    const side = page.locator('#side');
    await expect(side.getByRole('radio', { checked: true })).toHaveCount(2);
    await side
      .getByRole('radiogroup', { name: 'Question 2' })
      .getByRole('radio', { name: /^b\) everyone/ })
      .click();
    await side.locator('#own').fill('Show the total too.');
    await side.getByRole('button', { name: 'Send my choices' }).click();
    const said = () =>
      f
        .ghState()
        .issues.find((i) => i.number === 1)
        .comments.map((c) => c.body);
    await expect.poll(() => said().filter((x) => x.startsWith('1a 2b\n\nShow the total too.\n')).length).toBe(1);
    // Asked again: this time the words alone answer.
    await f.until((c) => c.waiting?.title === 'plan questions' && !c.working && c.timeline.length === 2);
    await page.reload();
    await side.locator('#own').fill('Ask the accountant first.');
    await side.getByRole('button', { name: 'Send only my words' }).click();
    await expect.poll(() => said().filter((x) => x.startsWith('Ask the accountant first.\n')).length).toBe(1);
  } finally {
    f.close();
  }
});

// A live update used to rebuild every card, so the one under the mouse dropped and lifted again (a flicker on each
// update). Preact patches the board in place: every row stays the same element, and so does what you typed.
test('a live update patches the board in place, and keeps a half-written message', async ({ page }) => {
  const f = await stoppedBoard();
  // The server tells the board to read itself again (as after any change), and the board does.
  const update = async () => {
    const read = page.waitForResponse((r) => r.url().endsWith('/api/board'));
    await page.evaluate(() =>
      fetch('/api/auto', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"on":false}' }),
    );
    await read;
    await page.waitForTimeout(100); // drawn
  };
  try {
    await page.goto(f.url);
    const rows = page.locator('#pipes .row');
    await expect(page.locator('#nav-c2')).toBeVisible();
    const count = await rows.count();
    expect(count).toBeGreaterThan(1);
    await page.locator('#nav-c2').hover();
    await rows.evaluateAll((els) => els.forEach((el) => (el.dataset.seen = 'before')));
    await update();
    await expect(rows).toHaveCount(count);
    expect(await rows.evaluateAll((els) => els.filter((el) => el.dataset.seen !== 'before').length)).toBe(0);
    expect(await page.locator('#nav-c2').evaluate((a) => a.matches(':hover'))).toBe(true);

    // The side menu too: a message half written to the Planner stays through an update.
    await page.goto(f.url + '/#/card/1');
    const side = page.locator('#side');
    await side.getByRole('button', { name: 'Show the session, plan and evidence' }).click();
    await side.locator('#msg').fill('keep the old heading');
    await update();
    await expect(side.locator('#msg')).toHaveValue('keep the old heading');
    await expect(side.locator('#msg')).toBeFocused();
  } finally {
    f.close();
  }
});

test('a row opens in place, its card opens from there, and Esc closes it', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    await page.locator('#nav-c2').click();
    await expect(page.locator('#nav-c2')).toHaveAttribute('aria-expanded', 'true');
    await page.locator('[data-n="2"]').getByRole('link', { name: 'Open the card' }).click();
    const side = page.locator('#side');
    await expect(side).toBeVisible();
    await expect(side).toContainText('Refunds');
    await page.keyboard.press('Escape');
    await expect(side).toBeHidden();
    await expect(page).toHaveURL(/#\/$/);
  } finally {
    f.close();
  }
});

test('every page passes an axe scan', async ({ page }) => {
  const f = await factory({ planner: [{ ...highImpactPlan, impact: 'low' }], ...rest }, { issues });
  try {
    await f.run();
    await f.until('merge');
    const pages = [
      ['board', '/#/'],
      ['a card', '/#/card/1'],
      ['an agent', '/#/agent/planner'],
      ['epics', '/#/epics'],
      ['an epic', '/#/epic/5'],
      ['settings', '/#/settings'],
      ['settings: crew', '/#/settings/crew'],
      ['settings: checks', '/#/settings/checks'],
      ['settings: limits', '/#/settings/limits'],
      ['settings: this device', '/#/settings/device'],
      ['activity', '/#/activity'],
      ['your turn', '/#/turn'],
      ['shortcuts', '/#/keys'],
      ['how it works', '/#/how'],
      ['evidence', '/evidence?n=1'],
    ];
    for (const [name, path] of pages) {
      await page.goto(f.url + path);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(400); // the side panel slides in
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      const found = violations.map(
        (v) =>
          `${v.id} (${v.nodes.length}): ${v.nodes
            .slice(0, 3)
            .map((n) => n.target.join(' '))
            .join(' | ')}`,
      );
      expect.soft(found, `${name}: axe violations`).toEqual([]);
    }
  } finally {
    f.close();
  }
});

test('the header, the Menu and the keys reach every page', async ({ page }, info) => {
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    const phone = info.project.name === 'phone';
    const pages = page.locator(phone ? 'nav.tabbar' : 'header nav.menu');
    for (const name of ['Board', 'Epics', 'Activity']) await expect(pages.getByRole('link', { name })).toBeVisible();
    await expect(page.locator('#turn')).toBeVisible();
    await expect(page.locator('#turncount')).toHaveText('1');
    if (phone) {
      await expect(page.locator('#auto')).toBeHidden();
      await page.locator('#menutab').click();
    } else {
      await expect(page.getByRole('switch', { name: 'Auto' })).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('m');
    }
    const menu = page.locator('#launcher');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.tile.on')).toHaveAttribute('data-k', 'you'); // something waits, so the cursor starts there
    await expect(menu.locator('.tile')).toHaveCount(13);
    if (phone) return;
    await page.keyboard.press('ArrowRight');
    await expect(menu.locator('.tile.on')).toHaveAttribute('data-k', 'activity');
    await expect(menu.locator('.tile.on')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await expect(page).toHaveURL(/#\/activity$/);
    await expect(page.locator('#page h2')).toHaveText('Activity');
    await expect(page.locator('header nav.menu [aria-current="page"]')).toHaveText('Activity');
    await page.keyboard.press('4');
    await expect(page.locator('#page .phead h2')).toHaveText('Deploy');
    await expect(page.locator('header nav.menu [aria-current="page"]')).toHaveText('Deploy');
    await page.keyboard.press('2');
    await expect(page.locator('#page .phead h2')).toHaveText('Epics'); // the Deploy page has two h2s until Epics lands
    await page.keyboard.press('?');
    await expect(page.locator('#side')).toContainText('Shortcuts');
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/#\/epics$/); // the side menu closes back to the page it slid over
    await page.keyboard.press('1');
    await expect(page).toHaveURL(/#\/$/);
    await page.keyboard.press('t');
    await expect(page.locator('html')).toHaveClass(/dark/);
  } finally {
    f.close();
  }
});

test('a GitHub error says how to fix it, and the board loads once gh works', async ({ page }) => {
  const f = await factory(
    {},
    { issues, gh: { failing: 'To get started with GitHub CLI, please run:  gh auth login' } },
  );
  try {
    await page.goto(f.url);
    const note = page.locator('#boardnote');
    await expect(note.getByRole('alert')).toContainText('GitHub didn’t let Factory read me/app');
    await expect(note).toContainText('gh auth login');
    await expect(page.locator('#pipes')).toBeHidden();
    await expect(page.locator('#keyhints')).toContainText('Try again');
    await expectNoAxeViolations(page);
    f.setGh((s) => delete s.failing);
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('#nav-c1')).toBeVisible();
    await expect(note).toBeHidden();
  } finally {
    f.close();
  }
});

test('an empty repo says how to add work', async ({ page }) => {
  const f = await factory({}, { issues: [] });
  try {
    await page.goto(f.url);
    const note = page.locator('#boardnote');
    await expect(note).toContainText('No issues for the crew yet');
    await expect(note.getByRole('link', { name: 'New issue on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/me/app/issues/new',
    );
    await expect(note).toContainText('/factory:idea');
    await expectNoAxeViolations(page);
  } finally {
    f.close();
  }
});

test('a lost connection shows a banner and reconnects by itself', async ({ page }) => {
  const f = await factory({}, { issues });
  try {
    await page.goto(f.url);
    await expect(page.locator('#nav-c1')).toBeVisible();
    await f.down();
    const banner = page.locator('#offline');
    await expect(banner).toContainText('Lost the connection to the factory server');
    await expect(page.locator('body')).toHaveClass(/offline/);
    await f.up();
    await expect(banner).toBeHidden({ timeout: 15_000 }); // the first retry comes after 4 seconds
    await expect(page.locator('body')).not.toHaveClass(/offline/);
    await expect(page.locator('#nav-c1')).toBeVisible();
  } finally {
    f.close();
  }
});

test('an epic opens on its product brief, and its tabs show the UX, the architecture, the stories and the decisions', async ({
  page,
}, info) => {
  const examples = path.join(import.meta.dirname, '../test/fakes/examples.mjs');
  const f = await factory(
    {},
    {
      issues: [
        {
          number: 18,
          title: 'PAY: Payments',
          labels: ['epic'],
          body: 'Brief: docs/epics/pay.md',
          subIssues: [
            { number: 19, title: 'PAY-01: Card charge', state: 'OPEN' },
            { number: 20, title: 'PAY-02: Refunds', state: 'OPEN' },
          ],
        },
        { number: 19, title: 'PAY-01: Card charge', labels: [] },
        { number: 20, title: 'PAY-02: Refunds', labels: [], body: 'Depends on: #19' },
      ],
      seed: [`node ${JSON.stringify(examples)} .`],
    },
  );
  try {
    await page.goto(`${f.url}/#/epic/18`);
    const doc = page.locator('#page .pdoc');
    await expect(page.locator('#page h2').first()).toContainText('Payments');
    await expect(page.locator('#page .lede')).toContainText('Sellers get paid on time');
    await expect(page.getByRole('tab', { name: /Product brief/ })).toHaveAttribute('aria-selected', 'true');
    await expect(doc).toContainText('FR-14 A buyer can pay by card at checkout.');
    await expect(doc).not.toContainText('FR-1 A buyer can browse'); // another epic's requirement
    await expectNoAxeViolations(page);
    const next = async () => (info.project.name === 'phone' ? null : page.keyboard.press('ArrowRight'));
    const open = async (name) => {
      if (info.project.name === 'phone') await page.getByRole('tab', { name }).click();
      else await next();
      await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
    };
    await open(/UX/);
    // One card per screen with every state its stories must show, then the journey.
    const screens = doc.locator('.screen');
    await expect(screens).toHaveCount(4);
    await expect(screens.first().locator('h4')).toHaveText('Checkout');
    await expect(screens.first()).toContainText('PAY-01');
    await expect(screens.first().locator('.state')).toContainText(['Normal', 'Paying', 'Card declined', 'Paid']);
    await expect(screens.first().locator('.state.na').first()).toContainText('Empty (cannot happen)');
    await expect(screens.first().getByRole('link', { name: 'Open the mockup ↗ of Checkout' })).toHaveAttribute(
      'href',
      'https://claude.ai/artifact/…#checkout',
    );
    await expect(screens.nth(1).getByRole('link', { name: /Open the mockup/ })).toHaveAttribute(
      'href',
      'https://claude.ai/artifact/…',
    ); // no Mockup line: the epic's mockups
    const journey = doc.locator('ol.journey li');
    await expect(journey).toHaveCount(5);
    await expect(journey.first()).toContainText('Buyer');
    await expect(doc).toContainText('UX-8 A refund taken from a payout');
    await expect(page.locator('#help')).toContainText('4 screens, 23 states.');
    await expectNoAxeViolations(page);
    if (info.project.name === 'phone') {
      // The tabs stay on one row, and Progress comes after the tab.
      const tops = await page.locator('.etabs .tb').evaluateAll((tbs) => tbs.map((t) => t.offsetTop));
      expect(new Set(tops).size).toBe(1);
      const [tabY, sideY] = await Promise.all([
        doc.evaluate((e) => e.getBoundingClientRect().top),
        page.locator('.epside').evaluate((e) => e.getBoundingClientRect().top),
      ]);
      expect(sideY).toBeGreaterThan(tabY);
    }
    await open(/Architecture/);
    // The diagram with a legend of its marks, Enlarge, then the data table and the contracts.
    await expect(doc.locator('.legend li')).toHaveText(['New', 'Changes', 'Outside service', 'Data']);
    await expect(doc.locator('.diagram pre.mermaid svg')).toBeVisible();
    await expect(doc.locator('table.datat tbody th')).toHaveText(['payouts', 'payout_splits']);
    await expect(doc.locator('.contracts .verb')).toHaveText(['POST', 'PUT', 'EVENT']);
    await expect(doc.locator('.contracts code').first()).toHaveText('/api/refunds');
    await expect(doc).toContainText('AD-10: A payout is written to the ledger before it is sent');
    await expect(doc.getByRole('link', { name: 'architecture.md ↗' }).first()).toHaveAttribute(
      'href',
      'https://github.com/me/app/blob/main/docs/product/architecture.md#ad-10-a-payout-is-written-to-the-ledger-before-it-is-sent',
    );
    await expectNoAxeViolations(page);
    const enlarge = doc.getByRole('button', { name: 'Enlarge the diagram' });
    await enlarge.click();
    const big = page.getByRole('dialog', { name: 'The diagram, enlarged' });
    await expect(big).toBeVisible();
    await expect(big.locator('svg#zoomed')).toBeVisible();
    await page.keyboard.press('+');
    await expect(big.locator('svg#zoomed')).toHaveAttribute('style', /scale\(1\.25\)/);
    await page.keyboard.press('ArrowLeft');
    await expect(big.locator('svg#zoomed')).toHaveAttribute('style', /translate\(40px, 0px\)/);
    await page.keyboard.press('0');
    await expect(big.locator('svg#zoomed')).toHaveAttribute('style', /scale\(1\)/);
    await expectNoAxeViolations(page);
    // Esc closes it and stays on the epic, with focus back on Enlarge.
    await page.keyboard.press('Escape');
    await expect(big).toHaveCount(0);
    await expect(page).toHaveURL(/#\/epic\/18$/);
    await expect(enlarge).toBeFocused();
    await open(/Stories/);
    const rows = doc.locator('table.stories tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText('PAY-02');
    await expect(rows.nth(1)).toContainText('FR-15, FR-16');
    await expect(rows.nth(1).locator('td').nth(2)).toContainText('PAY-01');
    await expect(doc.locator('pre.mermaid')).toHaveAttribute('data-graph', /s19 --> s20/);
    // Mermaid comes with the factory, so the graph draws with no network.
    await expect(doc.locator('pre.mermaid svg')).toBeVisible();
    await open(/Decisions/);
    await expect(doc).toContainText('D2 How often?');
  } finally {
    f.close();
  }
});

test('Settings checks a change before saving it, and saves the crew’s model and effort to factory.local.json', async ({
  page,
}, info) => {
  const phone = info.project.name === 'phone';
  const f = await factory({}, { issues });
  try {
    await page.goto(f.url + '/#/settings');
    if (phone) {
      // The phone lists the sections first.
      await expect(page.locator('.slist')).toBeVisible();
      await page.locator('.slist a', { hasText: 'Budget and limits' }).click();
    } else await page.locator('.snav a', { hasText: 'Budget and limits' }).click();
    await expect(page.locator('#sec-title')).toHaveText('Budget and limits');
    const bar = page.locator('#setbar');
    await expect(bar).toBeHidden();
    // A value the schema refuses: the field and the bar say what to fix, and nothing is written.
    await page.getByLabel('Fix rounds').fill('12');
    await expect(bar).toContainText('1 unsaved change: 12 fix rounds');
    await bar.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByLabel('Fix rounds')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[id="e-maxFixRounds"]')).toHaveText('A whole number from 0 to 9.');
    await expect(bar).toContainText('Fix 1 field to save');
    expect(f.config().maxFixRounds).toBe(2);
    await page.getByLabel('Fix rounds').fill('3');
    await expect(bar).toContainText('1 unsaved change: 3 fix rounds');
    // The crew: change the Builder's model and effort; the draft survives moving between sections.
    await page.goto(f.url + '/#/settings/crew');
    await page.getByLabel('Builder model').selectOption('sonnet');
    await page.getByLabel('Builder effort').selectOption('high');
    await expect(page.locator('[id="e-crew.builder.model"]')).toHaveText('Opus 5.6 in agents/builder.md');
    await expect(bar).toContainText('3 unsaved changes');
    await expect(bar).toContainText('3 fix rounds, Builder uses Sonnet, newest, Builder uses high effort');
    // The cost of the crew change: no story has run yet, so there is nothing to estimate from.
    await expect(bar.locator('#setcost')).toHaveText('No past stories to estimate the cost from yet');
    await expectNoAxeViolations(page);
    await bar.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('#toast')).toContainText('Saved.');
    await expect(bar).toBeHidden();
    // The project's field to factory.json, this machine's crew choice to factory.local.json.
    expect(f.config()).toMatchObject({ maxFixRounds: 3 });
    expect(f.config().crew).toBeUndefined();
    expect(f.localConfig()).toEqual({ crew: { builder: { model: 'sonnet', effort: 'high' } } });
    // Reloaded, the page reads what was saved.
    await page.reload();
    await expect(page.getByLabel('Builder model')).toHaveValue('sonnet');
    // Discard drops a draft without writing anything.
    await page.getByLabel('Planner effort').selectOption('low');
    await bar.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByLabel('Planner effort')).toHaveValue('high');
    expect(f.localConfig().crew.planner).toBeUndefined();
  } finally {
    f.close();
  }
});

test('Activity lists what happened, and its filters narrow it and live in the address', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    await f.answer('approve');
    await f.until('merge');
    await page.goto(f.url + '/#/activity');
    const feed = page.locator('.feed');
    await expect(feed).toContainText('Asked you to approve the plan.');
    await expect(feed).toContainText('You approved the plan.');
    await expect(feed).toContainText('Proved every case.');
    await expect(page.locator('.daysep').first()).toHaveText('Today');
    // Your decisions: only what you did, and the filter is in the address so it survives a reload.
    await page.locator('#act-k-decision').click();
    await expect(page).toHaveURL(/#\/activity\?kind=decision$/);
    await expect(page.locator('#act-k-decision')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#act-k-decision')).toBeFocused();
    await expect(feed).toContainText('You approved the plan.');
    await expect(feed).not.toContainText('Asked you to approve');
    await page.reload();
    await expect(page.locator('#act-k-decision')).toHaveAttribute('aria-pressed', 'true');
    // Nothing deployed yet: the empty state says when deploys show up.
    await page.locator('#act-k-deploy').click();
    await expect(page.locator('.empty')).toContainText('Deploys show up here once the factory ships merged work.');
    // Everything, then one person.
    await page.locator('#act-k-all').click();
    await page.locator('#act-who').selectOption('verifier');
    await expect(page).toHaveURL(/who=verifier/);
    await expect(page.locator('.frow')).toHaveCount(1);
    await expect(feed).toContainText('Proved every case.');
    await page.waitForTimeout(400); // the page fades in after a filter change
    await expectNoAxeViolations(page);
    // A row's ticket opens its card.
    await page.locator('.frow a.ticket').click();
    await expect(page).toHaveURL(/#\/card\/1$/);
  } finally {
    f.close();
  }
});

test('a card stays short (code, one-line title, progress) and its screenshots open full size from the card', async ({
  page,
}) => {
  const f = await stoppedBoard();
  try {
    const dir = path.join(f.proj, '.factory/evidence/1');
    fs.mkdirSync(dir, { recursive: true });
    const shots = path.join(import.meta.dirname, '../test/fakes/shots');
    ['catalogue-phone.png', 'checkout-declined.png'].forEach((name, i) => {
      fs.copyFileSync(path.join(shots, name), path.join(dir, name));
      const at = new Date(Date.now() - (2 - i) * 60e3);
      fs.utimesSync(path.join(dir, name), at, at);
    });
    await page.goto(f.url);
    const card = page.locator('[data-n="1"]');
    // Only the code, the title on one line (whole in its tooltip) and the progress: what the agent does shows once open.
    await expect(card.locator('.pp-ptitle strong')).toHaveCSS('white-space', 'nowrap');
    await expect(card.locator('.pp-ptitle strong')).toHaveAttribute('title', /.+/);
    await expect(card.locator('img')).toHaveCount(0);
    await expect(card).not.toContainText('last:');
    await page.goto(f.url + '/#/card/1');
    const side = page.locator('#side');
    await side.getByRole('button', { name: 'Show the session, plan and evidence' }).click();
    await expect(side.locator('.strip img')).toHaveCount(2);
    await expect(side).toContainText('Proof, newest first · 2 screenshots');
    await expectNoAxeViolations(page);
    await side.locator('.strip .shotbtn').first().click();
    const box = page.getByRole('dialog', { name: 'Screenshot' });
    await expect(box).toBeVisible();
    await expect(box).toContainText('1 of 2 · checkout-declined.png');
    await page.keyboard.press('ArrowRight');
    await expect(box).toContainText('2 of 2 · catalogue-phone.png');
    await expect(box.locator('img.lbimg')).toHaveAttribute('src', /catalogue-phone\.png/);
    await expectNoAxeViolations(page);
    // Esc closes the screenshot and leaves the card open.
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(side).toBeVisible();
  } finally {
    f.close();
  }
});

test('every line of the card under the cursor stays readable', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    await expect(page.locator('[data-n="1"] .pp-ptitle')).toBeVisible();
    for (const n of await page.locator('#pipes .row a[id^="nav-c"]').evaluateAll((as) => as.map((a) => a.id))) {
      // The cursor is drawn by class, so it shows on a phone too, where nothing has focus.
      await page.evaluate((id) => {
        globalThis.document.querySelectorAll('.row.on').forEach((r) => r.classList.remove('on'));
        globalThis.document.getElementById(id).closest('.row').classList.add('on');
      }, n);
      const { violations } = await new AxeBuilder({ page }).include(`#${n}`).withRules(['color-contrast']).analyze();
      expect(violations.flatMap((v) => v.nodes.map((x) => `${n}: ${x.failureSummary}`))).toEqual([]);
    }
  } finally {
    f.close();
  }
});

test('Working opens on what needs you, and a click there opens the card in the side menu', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    const work = page.locator('section.pp-pgroup[aria-label="Working"]');
    await expect(work.locator('.pp-band.pp-need')).toHaveText(/Needs you · 1/);
    await expect(page.locator('#turn .lbl')).toHaveText('Need you');
    const mine = work.locator('.pp-desk a').first();
    await expect(mine).not.toHaveAttribute('aria-expanded', /.*/);
    await mine.click();
    await expect(page).toHaveURL(/#\/card\/\d+$/);
    await expect(page.locator('#side')).toBeVisible();
  } finally {
    f.close();
  }
});

test('↑↓ go from row to row, and Enter opens the row under the cursor: one that needs you in the side menu', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'phone', 'keyboard journeys are for desktop');
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    const at = () => page.evaluate(() => globalThis.document.activeElement?.id);
    const rows = await page.locator('#pipes a[id^="nav-c"]').evaluateAll((as) => as.map((a) => a.id));
    expect(rows.length).toBeGreaterThan(1);
    await page.locator(`#${rows[0]}`).focus();
    await page.keyboard.press('ArrowDown');
    expect(await at()).toBe(rows[1]);
    await page.keyboard.press('ArrowUp');
    expect(await at()).toBe(rows[0]);
    await expect(page.locator('.row.on a[id^="nav-"]')).toHaveAttribute('id', rows[0]);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`#/card/${rows[0].slice(5)}$`));
    await expect(page.locator('#side')).toBeVisible();
  } finally {
    f.close();
  }
});

test('the Menu keeps its size from tile to tile, and the page keys work in it', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'keyboard journeys are for desktop');
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    await expect(page.locator('#pipes .row').first()).toBeVisible();
    await page.keyboard.press('m');
    const menu = page.locator('#launcher');
    await expect(menu).toBeVisible();
    const boxes = new Set();
    for (let i = 0; i < 12; i++) {
      const b = await menu.boundingBox();
      boxes.add([b.x, b.y, b.width, b.height].map(Math.round).join());
      await page.keyboard.press('ArrowRight');
    }
    expect([...boxes]).toHaveLength(1);
    await page.keyboard.press('3');
    await expect(menu).toBeHidden();
    await expect(page).toHaveURL(/#\/activity$/);
    await page.keyboard.press('?');
    await expect(page.locator('#side .shortcuts')).toContainText('Move an Inbox card up or down the queue');
  } finally {
    f.close();
  }
});

test('the help line keeps its height while it is blank between two sentences', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'the key bar is for wider screens');
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    await page.locator('#nav-c2').focus();
    const help = page.locator('#help');
    await expect(help).not.toHaveText(/^\s*$/);
    const full = (await help.boundingBox()).height;
    // Retyping starts from a blank line (a lone space), which used to fold the line to nothing and jump the bar.
    const blank = await help.evaluate((el) => {
      const was = el.textContent;
      el.textContent = ' ';
      const hgt = el.getBoundingClientRect().height;
      el.textContent = was;
      return hgt;
    });
    expect(blank).toBe(full);
  } finally {
    f.close();
  }
});

test('the header lights the page you are on, Epics back to Board too, and its hover pill never sits under it', async ({
  page,
}, info) => {
  test.skip(info.project.name === 'phone', 'the phone uses the tab bar');
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    const lit = () => page.locator('.menu a[aria-current]');
    await page.locator('.menu a[data-nav="epics"]').click();
    await expect(lit()).toHaveAttribute('data-nav', 'epics');
    await page.locator('.menu a[data-nav="board"]').click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(lit()).toHaveAttribute('data-nav', 'board');
    // The pointer is still on Board, now the page you are on: no faint second pill under the ink one.
    await expect(page.locator('.menu .navhov')).toHaveCSS('opacity', '0');
  } finally {
    f.close();
  }
});

test('a click on empty space puts the cursor away, and an arrow key brings it back', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'a phone draws no cursor');
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    await page.locator('#nav-c2').click();
    await expect(page.locator('.row.on a[id^="nav-"]')).toHaveAttribute('id', 'nav-c2');
    // The board's empty space beside the rows is nothing to click on.
    const pipes = await page.locator('#pipes').boundingBox();
    await page.mouse.click(pipes.x - 40, pipes.y + 40);
    await expect(page.locator('.row.on')).toHaveCount(0);
    // A live update draws the board again: the cursor stays away.
    await page.evaluate(() => globalThis.dispatchEvent(new Event('resize')));
    await expect(page.locator('.row.on')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.row.on')).toHaveCount(1);
  } finally {
    f.close();
  }
});

test('the side menu scrolls in a square box: its slant stays on the still edge', async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'the phone side menu has no slant');
  const f = await stoppedBoard();
  try {
    await page.goto(f.url + '/#/card/1');
    const body = page.locator('#side .sbody');
    await expect(body).toBeVisible();
    // Nothing that scrolls reaches the slant: the scroll box starts right of the slant's widest point (102px).
    const { left, inner } = await body.evaluate((el) => ({
      left: el.getBoundingClientRect().left,
      inner: el.closest('.sidein').getBoundingClientRect().left,
    }));
    expect(left - inner).toBeGreaterThanOrEqual(102);
    await expect(body).toHaveCSS('overflow-y', 'auto');
  } finally {
    f.close();
  }
});

test('the evidence page colours its code, lays out long JSON, and goes back to the card in the same tab', async ({
  page,
}) => {
  const f = await stoppedBoard();
  try {
    const dir = path.join(f.proj, '.factory/evidence/1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'evidence.json'),
      JSON.stringify({
        format: 'factory/evidence@1',
        number: 1,
        title: 'Payout schedule',
        at: new Date().toISOString(),
        round: 1,
        status: 'pass',
        summary: 'Every case passed.',
        score: '1 / 1 passed',
        cases: [
          {
            id: 'B1',
            kind: 'bad',
            text: 'a payout day outside 1 to 28 is refused',
            check: 'api',
            result: 'pass',
            proof: 'Refused.',
            wire: 'PUT /v1/payouts/schedule {"day":31}\n→ 422 Unprocessable Entity {"type":"urn:shop:problem:invalid-day","title":"Pick a day from 1 to 28","status":422} {not json',
          },
        ],
        found: [],
        ran: ['npm test'],
        excerpts: [
          { file: 'src/payouts/schedule.ts:18', snippet: "if (day > 28) return problem('invalid-day');" },
          { file: 'notes.unknown', snippet: 'plain words' },
        ],
      }),
    );
    // The board's own link opens it in this tab.
    await page.goto(`${f.url}/#/card/1`);
    const side = page.locator('#side');
    await side.getByRole('button', { name: 'Show the session, plan and evidence' }).click();
    await side.getByRole('tab', { name: 'Evidence' }).click();
    const open = side.getByRole('link', { name: 'Open the full evidence page' });
    await expect(open).not.toHaveAttribute('target', /.+/);
    await open.click();
    await expect(page).toHaveURL(/\/evidence\?n=1$/);
    const wire = page.locator('#case-B1 pre');
    // The short request body stays on its line; the long answer is laid out one key a line; broken JSON stays text.
    await expect(wire).toContainText('PUT /v1/payouts/schedule {"day":31}');
    await expect(wire).toContainText('{\n  "type": "urn:shop:problem:invalid-day",\n  "title"');
    await expect(wire).toContainText('{not json');
    await expect(wire.locator('.hljs-attr').first()).toHaveText('"day"');
    await expect(wire.locator('.no')).toHaveText('422 Unprocessable Entity');
    const code = page.locator('.code pre code');
    await expect(code.first().locator('.hljs-keyword').first()).toHaveText('if');
    await expect(code.first().locator('.hljs-string')).toHaveText("'invalid-day'");
    await expect(code.nth(1).locator('span')).toHaveCount(0);
    await expect(code.nth(1)).toHaveText('plain words');
    await expectNoAxeViolations(page);
    await page.evaluate(() => {
      globalThis.localStorage.setItem('factory-theme', 'dark');
      globalThis.document.documentElement.classList.add('dark');
    });
    await expectNoAxeViolations(page);
    // Back to the card it came from.
    await page.getByRole('link', { name: '← Back to the board' }).click();
    await expect(page).toHaveURL(/#\/card\/1$/);
    await expect(side).toBeVisible();
  } finally {
    f.close();
  }
});

test('a card copies the command that takes an agent’s session over in Claude Code', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const f = await stoppedBoard();
  try {
    await page.goto(`${f.url}/#/card/1`);
    const side = page.locator('#side');
    await side.getByRole('button', { name: 'Show the session, plan and evidence' }).click();
    const box = side.getByRole('region', { name: 'Take over in Claude Code' });
    await expect(box.locator('.torow')).toHaveCount(1);
    await expect(box.locator('.torow')).toContainText('Planner');
    const { takeOver } = await (await fetch(`${f.url}/api/card?n=1`)).json();
    await box.getByRole('button', { name: 'Copy command to resume the Planner’s session' }).click();
    await expect(page.locator('#toast')).toContainText('take over the Planner’s session');
    expect(await page.evaluate(() => globalThis.navigator.clipboard.readText())).toBe(takeOver[0].command);
    expect(takeOver[0].command).toMatch(/^cd \S+ && claude --resume \S+$/);
    await expectNoAxeViolations(page);
  } finally {
    f.close();
  }
});

test('with a gate, a row shows Gate A and Gate B in its workflow, a card shows the lines the Builder got, and How it works says why', async ({
  page,
}) => {
  const failing = 'for i in $(seq 1 200); do echo "  ok $i"; done; echo "src/a.ts:3:1 error: wrong"; exit 1';
  const f = await factory(
    {
      planner: [{ ...highImpactPlan, impact: 'low' }],
      builder: [{ status: 'built', summary: 'Built it.', pr: 3 }, { hang: true }],
      reviewer: [],
      verifier: [],
    },
    { issues, config: { gate: { checks: [failing], retries: 0, maxRounds: 1 } } },
  );
  try {
    await f.run();
    await f.until((c) => c.gate?.state === 'fail');
    await page.goto(f.url + '/#/');
    const row = page.getByRole('button', { name: /PAY-01/ });
    await expect(row.getByRole('img')).toHaveAttribute('aria-label', /Gate A failed/);
    await row.click();
    await expect(page.getByRole('group', { name: 'Gate A' })).toBeVisible();
    await expect(page.locator('.pp-wf')).toContainText('Gate B');
    await page.goto(f.url + '/#/card/1');
    const box = page.locator('.gbox').first();
    await expect(box).toContainText('Sent to the Builder');
    await expect(box.locator('pre')).toContainText('src/a.ts:3:1 error: wrong');
    await expect(box.locator('pre')).not.toContainText('ok 100');
    await expect(box.getByRole('link', { name: /Full log/ })).toHaveAttribute('href', '/api/gate-log?n=1');
    const log = await (await page.request.get(f.url + '/api/gate-log?n=1')).text();
    expect(log).toContain('ok 100');
    await page.goto(f.url + '/#/how');
    await expect(page.getByRole('heading', { name: 'Why two gates' })).toBeVisible();
    await expectNoAxeViolations(page);
  } finally {
    f.close();
  }
});

test('The board shows a row per card grouped by what it needs, and a row opens in place on its workflow', async ({
  page,
}) => {
  const failing = 'echo "src/a.ts:3:1 error: wrong"; exit 1';
  const f = await factory(
    {
      planner: [{ ...highImpactPlan, impact: 'low' }],
      builder: [{ status: 'built', summary: 'Built it.', pr: 3 }, { hang: true }],
      reviewer: [],
      verifier: [],
    },
    {
      issues,
      config: {
        gate: {
          checks: [
            { run: 'true', name: 'Lint' },
            { run: failing, name: 'Unit tests' },
          ],
          retries: 0,
          maxRounds: 1,
        },
      },
    },
  );
  try {
    await f.run();
    await f.until((c) => c.gate?.state === 'fail');
    await page.goto(f.url + '/#/');
    const row = page.getByRole('button', { name: /PAY-01/ });
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await expect(row.getByRole('img')).toHaveAttribute('aria-label', /Gate A failed/);
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    const graph = page.getByRole('group', { name: 'Gate A' });
    await expect(graph.getByText('Lint')).toBeVisible();
    await expect(graph.getByText('Unit tests')).toBeVisible();
    await expect(page.locator('.pp-pfail pre')).toContainText('src/a.ts:3:1 error: wrong');
    await expect(page.getByRole('link', { name: /Full log/ })).toHaveAttribute('href', '/api/gate-log?n=1');
    await expectNoAxeViolations(page);
  } finally {
    f.close();
  }
});

test('a card Gate A stopped reruns only its failed checks from its card, and passes with no Builder', async ({
  page,
}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rerun-'));
  const f = await factory(
    {
      planner: [{ ...highImpactPlan, impact: 'low' }],
      builder: [
        { status: 'built', summary: 'Built it.', pr: 3 },
        { status: 'fixed', summary: 'Tried.' },
      ],
      reviewer: [{ status: 'clean', summary: 'No blockers.' }],
      verifier: rest.verifier,
    },
    {
      issues,
      env: { GATE_MARK: dir },
      config: {
        gate: {
          checks: [
            { run: 'test -f "$GATE_MARK/up" || { echo "src/api.ts:9:1 error: down"; exit 1; }', name: 'API tests' },
          ],
          retries: 0,
          maxRounds: 1,
        },
      },
    },
  );
  try {
    await f.run();
    await f.stopped('Gate A failed 2 times in a row');
    await page.goto(f.url + '/#/');
    // A row that needs you opens its card in the side menu, where the rerun is.
    await page.getByRole('link', { name: /PAY-01/ }).click();
    const side = page.locator('#side');
    await expect(side.getByText(/Only API tests runs again/)).toBeVisible();
    fs.writeFileSync(path.join(dir, 'up'), '');
    await side.getByRole('button', { name: 'Rerun failed' }).click();
    await f.until('merge');
    expect(f.sessions().filter((s) => s.agent === 'builder').length).toBe(2);
  } finally {
    f.close();
  }
});

test('the Inbox groups its cards by epic, each with its progress, and a big epic folds', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    // Seven Inbox cards in one epic (7 of 16 merged, 2 in flight), one in a small epic, one with none.
    await page.route('**/api/board', async (route) => {
      const r = await route.fetch();
      const d = await r.json();
      const base = {
        ...d.cards[0],
        column: 'Inbox',
        stage: 'inbox',
        waiting: null,
        working: false,
        waitsFor: [],
        pr: null,
      };
      const card = (number, code, title) => ({ ...base, number, code, title });
      const play = [100, 101, 102, 103, 104, 105, 106];
      d.cards = [
        ...d.cards,
        ...play.map((n, i) => card(n, `PLAY-0${i + 1}`, `Play story ${i + 1}`)),
        card(120, 'PAY-06', 'Receipts by email'),
        card(130, '', 'Bump Node to 24'),
      ];
      const st = (number, column, closed = false) => ({ number, code: '', title: '', column, closed });
      d.epics = [
        {
          number: 90,
          code: 'PLAY',
          title: 'Play mode',
          url: '',
          features: [],
          design: [],
          stories: [
            ...[91, 92, 93, 94, 95, 96, 97].map((n) => st(n, 'Closed', true)),
            st(98, 'Build'),
            st(99, 'Review'),
            ...play.map((n) => st(n, 'Inbox')),
          ],
        },
        {
          number: 110,
          code: 'PAY',
          title: 'Payouts',
          url: '',
          features: [],
          design: [],
          stories: [st(111, 'Done'), st(120, 'Inbox')],
        },
      ];
      await route.fulfill({ response: r, json: d });
    });
    await page.goto(f.url);
    const inbox = page.locator('section.pp-pgroup[aria-label="Inbox"]');
    const epic = (name) => inbox.locator(`section.pp-epic[aria-label="${name}"]`);
    await expect(inbox.locator('section.pp-epic')).toHaveCount(3);
    await expect(epic('Play mode').locator('.pp-epbar')).toHaveAttribute('aria-label', '7 of 16 merged · 2 in flight');
    await expect(epic('Play mode').locator('.pp-prow')).toHaveCount(3);
    await expect(epic('Payouts').locator('.pp-epcount')).toHaveText('1 of 2 merged');
    await expect(epic('No epic').locator('.pp-prow')).not.toHaveCount(0);
    await expect(inbox.locator('.pp-nextup')).toHaveCount(1);
    await epic('Play mode').getByRole('button', { name: '+ 4 more in Play mode' }).click();
    await expect(epic('Play mode').locator('.pp-prow')).toHaveCount(7);
  } finally {
    await f.close();
  }
});

test('the release watch: a strip above the board that W or a click opens into a row per release', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    const H = 3600e3,
      now = Date.now();
    const win = (hours, status, result) => ({ hours, status, ...(result ? { result } : {}), to: now + hours * H });
    await page.route('**/api/board', async (route) => {
      const d = await (await route.fetch()).json();
      d.releases = [
        {
          deployId: 'd1',
          target: 'api',
          targetName: 'API',
          env: 'production',
          sha: '0de4239bf17a',
          release: 9,
          rollback: false,
          at: now - 30 * H,
          ships: [{ code: 'PAY-03', title: 'Payout schedule', n: 8 }],
          windows: [win(1, 'done', 'ok'), win(24, 'done', 'problem'), win(72, 'waiting')],
          state: 'problem',
          partial: false,
          reason: '',
          summary: 'Errors started with PAY-03.',
          checks: [
            {
              source: 'AWS',
              name: 'Lambda errors',
              before: 3,
              after: 41,
              status: 'problem',
              series: { before: [0, 1, 0, 2], after: [3, 5, 6, 4] },
            },
          ],
          links: [],
          next: { hours: 72, to: now + 42 * H },
        },
        {
          deployId: 'd2',
          target: 'web',
          targetName: 'Web',
          env: 'production',
          sha: '71ebacd00000',
          release: 14,
          rollback: false,
          at: now - 0.5 * H,
          ships: [],
          windows: [win(1, 'waiting'), win(24, 'waiting'), win(72, 'waiting')],
          state: 'watching',
          partial: false,
          reason: '',
          summary: '',
          checks: [],
          links: [],
          next: { hours: 1, to: now + 0.5 * H },
        },
      ];
      await route.fulfill({ json: d });
    });
    await page.goto(f.url);
    const head = page.locator('#watch .wshead');
    await expect(head).toContainText('Watching 2 releases');
    await expect(head).toContainText('1 needs you');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#watch .wrow')).toHaveCount(0);
    await page.keyboard.press('w');
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    const rows = page.locator('#watch .wrow');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('API r9');
    await expect(rows.nth(0)).toContainText('Lambda errors 3 → 41');
    await expect(rows.nth(0).locator('.wwins')).toHaveAttribute('aria-label', '1 h calm, 24 h a problem, 72 h waiting');
    // A count draws bars, before in grey and after in red, with the numbers on it.
    const chart = rows.nth(0).locator('svg.wchart.wbars');
    await expect(chart).toHaveAttribute('aria-label', 'Lambda errors, per step: 3 before the release, 41 after');
    await expect(chart.locator('rect.w2')).toHaveCount(4);
    await expect(chart).toContainText('after 41');
    await expect(rows.nth(0).getByRole('link', { name: 'Roll back or keep' })).toHaveAttribute('href', '#/deploy');
    await expect(rows.nth(1)).toContainText('Calm so far');
    await head.click();
    await expect(rows).toHaveCount(0);
  } finally {
    await f.close();
  }
});
