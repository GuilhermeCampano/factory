// Every page of the board against a screenshot baseline, at phone (390) and desktop (1280) widths, on the
// demo data (test/demo.mjs). Baselines are Linux only, made in the CI container: refresh them with the
// `refresh-baselines` label on the PR, never by hand (another Chromium draws text differently).
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import path from 'node:path';

const PAGES = [
  ['board', '/#/'],
  ['card', '/#/card/9'],
  ['agent', '/#/agent/builder'],
  ['your-turn', '/#/turn'],
  ['epics', '/#/epics'],
  ['epic-brief', '/#/epic/5'],
  ['epic-ux', '/#/epic/5', (page) => page.getByRole('tab', { name: /UX/ }).click()],
  ['epic-architecture', '/#/epic/5', (page) => page.getByRole('tab', { name: /Architecture/ }).click()],
  ['activity', '/#/activity'],
  ['settings-crew', '/#/settings/crew'],
  ['deploy', '/#/deploy'],
  ['deploy-confirm', '/#/deploy', (page) => page.getByRole('button', { name: /to production/ }).click()],
  ['deploy-failed', '/#/deploy/web'],
  ['deploy-edit', '/#/deploy/edit/api'],
  ['deploy-new', '/#/deploy/edit/new-web'],
  ['menu', '/#/', (page) => page.locator('#menubtn:visible, #menutab:visible').click()],
  ['shortcuts', '/#/keys'],
];

// Whatever moves with the clock: times of day, "3 min ago", elapsed and live timers.
const MOVING = ['time', '.tm', '.ago', '.elapsed', '[data-moving]'];

let demo, base;
test.beforeAll(async () => {
  const info = test.info();
  const port = String(21000 + info.workerIndex * 10 + (info.project.name === 'phone' ? 1 : 0));
  base = `http://localhost:${port}`;
  demo = spawn(process.execPath, [path.join(import.meta.dirname, '../test/demo.mjs'), port], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + '/api/board')).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the demo board never started');
});
test.afterAll(() => demo?.kill());

for (const [name, hash, open] of PAGES)
  test(`${name} looks as it did`, async ({ page }) => {
    // A masked time still takes its width, so "07:30" and "18:02", or "9 Dec" and "10 Dec", moved the text after it
    // and the screenshot changed with the hour of the run. Every one gets the same stand-in before the shot, and
    // before `open` too: a click scrolls its button into view, and a date that wraps a line above it ("Live since
    // Dec 24") moved the page behind a dialog by a line from one day to the next.
    const standIn = () =>
      page.locator(MOVING.join(',')).evaluateAll((els) => {
        for (const el of els) el.textContent = '00:00';
      });
    await page.goto(base + hash);
    await page.waitForLoadState('networkidle');
    await standIn();
    if (open) await open(page);
    await page.evaluate('document.fonts.ready');
    await page.waitForTimeout(500); // side panels slide in, Mermaid draws
    await standIn();
    await expect(page).toHaveScreenshot(`${name}.png`, {
      animations: 'disabled',
      caret: 'hide',
      mask: MOVING.map((s) => page.locator(s)),
      maxDiffPixelRatio: 0.002,
    });
  });
