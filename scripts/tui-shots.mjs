// `node scripts/tui-shots.mjs`: the terminal board's screenshots in docs/screenshots, drawn from the busy-board sample
// (test/fakes/busy-board.mjs) by the same functions `factory board --watch` draws with, then photographed in Chromium.
// Run `npx tsc` first. Needs Playwright's Chromium (`npx playwright install chromium` once).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { renderBoard, screen } from '../dist/tui.js';
import { busyBoard, watchedBoard } from '../test/fakes/busy-board.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const shots = path.join(root, 'docs/screenshots');
// DejaVu Sans Mono, as most Linux terminals: it has the box and braille characters at the same width as letters.
// A fixed clock, so the header's time doesn't change the images from one run to the next.
const now = new Date('2026-12-26T10:42:00').getTime();
const live = { live: true, at: now };
const base = {
  board: busyBoard,
  source: live,
  width: 100,
  height: 34,
  color: true,
  port: 4400,
  selected: 9,
  frame: 0,
  now,
};
const card = {
  ...busyBoard.cards.find((c) => c.code === 'BOOK-06'),
  epic: { code: 'BOOK', title: 'Online bookstore' },
  branch: 'feature/book-06-search-by-author',
  spec: 'docs/specs/book-06-search-by-author.md',
  tasks: [
    { done: true, text: '1 the search route' },
    { done: true, text: '2 partial names' },
  ],
  qa: [
    { id: 'H1', text: 'a full name finds the book', check: 'e2e', done: true },
    { id: 'E1', text: 'no match says so', check: 'e2e', done: false },
  ],
};
const log = [
  { at: now - 120_000, kind: 'tool', agent: 'verifier', text: 'Bash', about: 'Start the dev stack' },
  { at: now - 60_000, kind: 'tool', agent: 'verifier', text: 'Bash', about: 'Run the e2e tests' },
];

// The Deploy screen on a Saolora-shaped repo: CI not run on main yet, an API change waiting, Terraform as commands.
const HEAD = '4deac97c0ffee0000000000000000000000000000';
const envAt = (over) => ({
  name: 'production',
  sha: '0de4239aaaa',
  at: now - 2 * 86400e3,
  next: HEAD.slice(0, 7),
  source: HEAD,
  pending: [
    { sha: 'b1', pr: 512, code: 'AIS-15', title: 'Note line in the lookup answer', subject: '' },
    { sha: 'b2', pr: 515, code: 'AIS-16', title: 'Senses picked by the model', subject: '' },
  ],
  migrations: [],
  running: null,
  failed: null,
  kept: '',
  rollback: { live: 'd9', from: '0de4239aaaa', to: '7179a92bbbb' },
  lineStop: null,
  ...over,
});
const deploy = {
  view: {
    base: 'main',
    targets: [
      { id: 'api', name: 'API (Lambda)', envs: [envAt({})], busy: false, afterNote: '' },
      {
        id: 'web',
        name: 'Web (CloudFront)',
        envs: [envAt({ sha: HEAD, pending: [], rollback: null, at: now - 86400e3 })],
        busy: false,
        afterNote: '',
      },
    ],
  },
  ci: { base: 'main', sha: HEAD, state: 'none', checks: [], running: false, via: 'local' },
  commands: [
    { name: 'plan', run: 'scripts/tf.sh plan', about: 'Terraform plan (asks your MFA code)' },
    {
      name: 'apply',
      run: 'scripts/tf.sh apply',
      about: 'apply the saved Terraform plan',
      confirm: 'Apply the saved plan to production?',
    },
  ],
  row: 0,
};

const frames = {
  // The live view on a card that waits for you: only its keys in the footer.
  tui: screen(base),
  'tui-help': screen({ ...base, help: true }),
  // The watcher at work: in the header, a flagged release in Needs you, and w open on its releases.
  'tui-watcher': screen({ ...base, board: watchedBoard, frame: 1, watchOpen: true, height: 40 }),
  'tui-settings': screen({
    ...base,
    settings: {
      view: {
        crew: [
          { name: 'planner', model: 'claude-opus-5-6', effort: 'high', limit: 1 },
          { name: 'builder', model: 'claude-opus-5-6', effort: 'medium', limit: 2 },
          { name: 'reviewer', model: 'sonnet', effort: 'medium', limit: 1 },
          { name: 'verifier', model: 'sonnet', effort: 'medium', limit: 1 },
        ],
        maxInFlight: 8,
        dailyBudgetUsd: null,
        cardBudgetUsd: null,
      },
      draft: { 'crew.reviewer.model': 'claude-sonnet-5-6' },
      row: 2,
      col: 0,
      estimate: 'The Reviewer on Sonnet 5.6: about the same per story ($0.31).',
    },
  }),
  'tui-commands': screen({ ...base, palette: { q: 'ope', at: 0 } }),
  'tui-deploy': screen({ ...base, deploy }),
  'tui-apply': screen({
    ...base,
    deploy: {
      ...deploy,
      row: 3,
      confirm: {
        title: 'apply',
        lines: ['scripts/tf.sh apply', '', 'Apply the saved plan to production?'],
        act: { kind: 'cmd', i: 1 },
      },
    },
  }),
  'terminal-card': screen({ ...base, selected: 11, opened: { card, log } }),
  // `factory board` without --watch: printed once, with the legend.
  'terminal-board': renderBoard(busyBoard, { width: 100, color: true, source: live, now }),
};

// The 16 colours the board uses, on a dark terminal.
const FG = { 31: '#ef6b73', 32: '#8fd16a', 33: '#e5c07b', 36: '#56c8d8' };
const TEXT = '#d7dae0';
const BACK = '#1e2127';
// eslint-disable-next-line no-control-regex -- the colour codes the board writes
const SGR = /(\x1b\[[0-9;]*m)/;
// eslint-disable-next-line no-control-regex -- the same, one code
const ONE = /^\x1b\[([0-9;]*)m$/;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function html(line) {
  let st = {};
  let out = '';
  for (const part of line.split(SGR)) {
    const m = ONE.exec(part);
    if (m) {
      for (const c of (m[1] || '0').split(';').map(Number)) {
        if (c === 0) st = {};
        else if (c === 1) st.bold = true;
        else if (c === 2) st.dim = true;
        else if (c === 7) st.inverse = true;
        else if (FG[c]) st.fg = FG[c];
        else if (c === 48) st.bg = '#3a3f4b';
      }
      continue;
    }
    if (!part) continue;
    let fg = st.fg ?? TEXT;
    let bg = st.bg;
    if (st.inverse) [fg, bg] = [BACK, st.fg ?? TEXT];
    const css = `color:${fg};${bg ? `background:${bg};` : ''}${st.bold ? 'font-weight:700;' : ''}${st.dim ? 'opacity:.55;' : ''}`;
    out += `<span style="${css}">${esc(part)}</span>`;
  }
  return out;
}
const page = (lines) => `<!doctype html><meta charset="utf-8"><style>
body { margin: 0; background: ${BACK}; }
pre { margin: 0; padding: 16px 20px; font: 14px/1.45 "DejaVu Sans Mono", Menlo, monospace; color: ${TEXT}; white-space: pre; }
</style><pre>${lines.map(html).join('\n')}</pre>`;

const browser = await chromium.launch();
const tab = await browser.newPage({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 2 });
const tmp = fs.mkdtempSync(path.join(root, '.tui-shots-'));
try {
  for (const [name, lines] of Object.entries(frames)) {
    const file = path.join(tmp, `${name}.html`);
    fs.writeFileSync(file, page(lines));
    await tab.goto(`file://${file}`);
    await tab.locator('pre').screenshot({ path: path.join(shots, `${name}.png`) });
    console.log(`docs/screenshots/${name}.png`);
  }
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
