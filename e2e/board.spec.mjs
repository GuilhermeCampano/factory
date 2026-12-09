// The board in a real browser, on fakes: open a card, answer a stop by keyboard alone, and an axe scan of
// every page at desktop and phone widths (WCAG 2.1 A and AA). Run with `npm run e2e`.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { factory } from '../test/fakes/factory.mjs';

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
    // Tab to the recommended answer, which fills the answer box, then on to Send.
    const send = side.getByRole('button', { name: 'Send the answer' });
    for (let i = 0; i < 12 && !(await send.evaluate((el) => el === el.ownerDocument.activeElement)); i++)
      await page.keyboard.press('Tab');
    await expect(send).toBeFocused();
    await expect(side.locator('textarea')).toHaveValue('approve');
    await page.keyboard.press('Enter');
    await f.until('merge');
    await expect(send).toHaveCount(0); // the stop is gone from the open card
  } finally {
    f.close();
  }
});

test('a card opens from the board and Esc closes it', async ({ page }) => {
  const f = await stoppedBoard();
  try {
    await page.goto(f.url);
    await page.locator('#nav-c2').click();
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
      ['activity', '/#/activity'],
      ['your turn', '/#/turn'],
      ['shortcuts', '/#/keys'],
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
    await expect(menu.locator('.tile')).toHaveCount(11);
    if (phone) return;
    await page.keyboard.press('ArrowRight');
    await expect(menu.locator('.tile.on')).toHaveAttribute('data-k', 'activity');
    await expect(menu.locator('.tile.on')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await expect(page).toHaveURL(/#\/activity$/);
    await expect(page.locator('#page h2')).toHaveText('Activity');
    await expect(page.locator('header nav.menu [aria-current="page"]')).toHaveText('Activity');
    await page.keyboard.press('2');
    await expect(page.locator('#page h2')).toHaveText('Epics');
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
