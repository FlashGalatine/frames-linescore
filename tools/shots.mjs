// Regenerates the README's screenshots from the real panel and theme, against the mock.
//   npm run shots              writes a fresh temporary folder
//   npm run shots -- --docs    replaces the four tracked images

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { browserMock } from './browser-mock.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { base: BASE, ws: WS_PORT, start, newPage } = browserMock(7477, 8083);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--docs')) throw new Error('Usage: npm run shots [-- --docs]');

let browser;
const stopMock = await start();
try {
  const output = args.length ? join(ROOT, 'docs') : await mkdtemp(join(tmpdir(), 'frames-shots-'));
  const cmd = async (command, value = '') => {
    const response = await fetch(`${BASE}/mock/cmd?command=${encodeURIComponent(command)}&value=${encodeURIComponent(value)}&source=panel`, { redirect: 'error' });
    if (!response.ok || !(await response.json()).ok) throw new Error(`Mock command failed: ${command}`);
    await sleep(60);
  };
  await cmd('preset', 'sfl');
  await cmd('t1name', 'Team East Coast');
  await cmd('t2name', 'Team West Coast');
  await cmd('t1win');
  await cmd('t1win');

  for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel, headless: true }); break; } catch {} }
  if (!browser) browser = await chromium.launch({ headless: true });

  const board = `${BASE}/frames-themes/ballpark/panels/board-1200x260.html?sbport=${WS_PORT}`;
  for (const [skin, name] of [['', 'ballpark'], ['crosley', 'ballpark-crosley'], ['led', 'ballpark-led']]) {
    const page = await newPage(browser, { viewport: { width: 1200, height: 260 }, deviceScaleFactor: 1 });
    await page.goto(skin ? `${board}&skin=${skin}` : board, { waitUntil: 'load' });
    await page.waitForSelector('.bp-name');
    await sleep(200);
    await page.locator('#board').screenshot({ path: join(output, name + '.png') });
    await page.close();
  }

  const panel = await newPage(browser, { viewport: { width: 460, height: 1000 } });
  await panel.goto(`${BASE}/frames-shared/control.html?sbport=${WS_PORT}`, { waitUntil: 'load' });
  await panel.waitForFunction(() => document.getElementById('t1name')?.value === 'Team East Coast');
  await sleep(200);
  await panel.screenshot({ path: join(output, 'control-panel.png'), fullPage: true });
  console.log(`Wrote four Frames screenshots to ${output}`);
} finally {
  try { await browser?.close(); } finally { await stopMock(); }
}
