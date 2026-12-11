// Browser check for "Import from chess.com" (desktop and a phone-sized viewport).
// Uses the real chess.com public API, so it needs network access.
//
//   npm i --no-save playwright-core && npx playwright-core install chromium
//   BASE_URL=http://localhost:4173/chess-frontend/ xvfb-run -a node e2e/import-from-chesscom.mjs
//   (BASE_URL defaults to the live site; SHOTS_DIR sets where screenshots go)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = process.env.BASE_URL ?? 'https://abhi1kush.github.io/chess-frontend/';
const SHOTS_DIR = process.env.SHOTS_DIR ?? './e2e-shots';
const PUBLIC_USERNAME = 'hikaru';
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const checkResults = [];
function check(condition, description, detail = '') {
  checkResults.push(Boolean(condition));
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${description}${condition || !detail ? '' : `  -> ${detail}`}`);
}

async function fetchPublicGames() {
  const archivesResponse = await fetch(`https://api.chess.com/pub/player/${PUBLIC_USERNAME}/games/archives`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  const { archives } = await archivesResponse.json();
  const monthResponse = await fetch(archives[archives.length - 1], { headers: { 'User-Agent': 'Mozilla/5.0' } });
  return (await monthResponse.json()).games;
}

async function readFinalPlacement(page) {
  return page.evaluate(() => {
    const rows = [];
    for (let rank = 8; rank >= 1; rank -= 1) {
      let row = '';
      let empty = 0;
      for (const file of 'abcdefgh') {
        const piece = document.querySelector(`[data-square="${file}${rank}"] [data-piece]`)?.getAttribute('data-piece');
        if (!piece) { empty += 1; continue; }
        if (empty) { row += empty; empty = 0; }
        row += piece[0] === 'w' ? piece[1].toUpperCase() : piece[1].toLowerCase();
      }
      rows.push(row + (empty || ''));
    }
    return rows.join('/');
  });
}

async function runScenario(browser, { name, contextOptions }) {
  console.log(`\n== ${name} ==`);
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto(`${BASE_URL}#/analysis`, { waitUntil: 'networkidle' });

  const importButton = page.getByRole('button', { name: 'Import from chess.com' });
  const uploadLabel = page.getByLabel('Upload PGN');
  const pasteButton = page.getByRole('button', { name: 'Paste PGN' });
  check(await importButton.isVisible(), 'import button is visible next to Upload / Paste');
  const importBox = await importButton.boundingBox();
  const viewport = page.viewportSize();
  check(importBox && importBox.x >= 0 && importBox.x + importBox.width <= viewport.width, 'import button fits inside the screen', JSON.stringify(importBox));
  const pasteBox = await pasteButton.boundingBox();
  check(Math.abs(importBox.y - pasteBox.y) < 4 && importBox.x > pasteBox.x, 'import button sits in the same row, right after Paste PGN');
  void uploadLabel;
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}-toolbar.png`) });

  // First open: no saved username, nothing is fetched yet.
  await importButton.click();
  const dialog = page.getByRole('dialog', { name: 'Import from chess.com' });
  await dialog.waitFor();
  const usernameInput = dialog.getByLabel('chess.com username');
  check((await usernameInput.inputValue()) === '', 'username is empty on first use');

  // Unknown user.
  await usernameInput.fill('zz-no-such-user-98765');
  await dialog.getByRole('button', { name: 'Show games' }).click();
  await dialog.getByText(/No chess\.com user named/).waitFor({ timeout: 20000 });
  check(true, 'unknown user: friendly message');

  // Real user.
  await usernameInput.fill(PUBLIC_USERNAME);
  await dialog.getByRole('button', { name: 'Show games' }).click();
  const rows = dialog.locator('.chesscom-game-row');
  await rows.first().waitFor({ timeout: 30000 });
  const rowCount = await rows.count();
  check(rowCount >= 1 && rowCount <= 20, `game list shows recent games (${rowCount})`);
  const firstRowText = (await rows.first().innerText()).replace(/\s+/g, ' ');
  check(/vs .+\(\d+\)/.test(firstRowText) && /(Win|Loss|Draw)/.test(firstRowText) && /(Bullet|Blitz|Rapid|Daily)/.test(firstRowText),
    'row shows opponent with rating, result and time class', firstRowText);
  check(await rows.first().locator('.chesscom-game-side').count() === 1, 'row shows which colour you played');
  const rowBox = await rows.first().boundingBox();
  check(rowBox.height >= 44, 'rows are touch-sized (>= 44px tall)', String(rowBox.height));
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}-list.png`) });

  // Newest first: the first row is the newest game in the API.
  const publicGames = await fetchPublicGames();
  const loadableGames = publicGames.filter((game) => game.rules === 'chess').sort((first, second) => second.end_time - first.end_time);

  // Tap the newest standard-chess game and verify it loads through the app's loader.
  const targetGame = loadableGames[0];
  const targetOpponent = targetGame.white.username.toLowerCase() === PUBLIC_USERNAME ? targetGame.black.username : targetGame.white.username;
  const targetRow = rows.filter({ hasText: `vs ${targetOpponent}` }).first();
  if (await targetRow.count() === 0) {
    check(false, `could not find the expected game vs ${targetOpponent} in the list (archive moved on?)`);
  } else {
    await targetRow.click();
    await dialog.waitFor({ state: 'detached', timeout: 10000 });
    check(true, 'dialog closes after choosing a game');
    const plyCount = (targetGame.pgn.match(/\{\[%clk[^}]*\}/g) ?? []).length;
    await page.waitForFunction((white) => document.querySelector('.white-player-name')?.textContent?.trim() === white, targetGame.white.username, { timeout: 15000 });
    const summary = await page.evaluate(() => ({
      white: document.querySelector('.white-player-name')?.textContent?.trim(),
      black: document.querySelector('.black-player-name')?.textContent?.trim(),
      rowCount: [...document.querySelectorAll('table.move-history-table tr')].filter((row) => /^\d+\./.test(row.textContent.trim())).length,
      toast: document.querySelector('.pgn-upload-toast')?.textContent ?? null,
    }));
    check(summary.white === targetGame.white.username && summary.black === targetGame.black.username, `players loaded: ${summary.white} vs ${summary.black}`);
    check(summary.rowCount === Math.ceil(plyCount / 2), `move list has ${Math.ceil(plyCount / 2)} rows`, String(summary.rowCount));
    await page.locator('button[aria-label="Latest"]:visible').first().click();
    await page.waitForTimeout(600);
    const placement = await readFinalPlacement(page);
    check(placement === targetGame.fen.split(' ')[0], 'final position matches chess.com', `${placement} vs ${targetGame.fen.split(' ')[0]}`);
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}-loaded.png`) });
  }

  // Remembered username.
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Import from chess.com' }).click();
  const reopened = page.getByRole('dialog', { name: 'Import from chess.com' });
  check((await reopened.getByLabel('chess.com username').inputValue()) === PUBLIC_USERNAME, 'username is remembered and prefilled');
  await reopened.locator('.chesscom-game-row').first().waitFor({ timeout: 30000 });
  check(true, 'games load automatically when a username is remembered');

  // Refresh button re-reads the archive.
  let archiveRequests = 0;
  page.on('request', (request) => { if (request.url().includes('/games/archives')) archiveRequests += 1; });
  await reopened.getByRole('button', { name: 'Refresh games' }).click();
  await page.waitForTimeout(500);
  await reopened.locator('.chesscom-game-row').first().waitFor({ timeout: 30000 });
  check(archiveRequests === 1, 'refresh asks chess.com again');
  await page.keyboard.press('Escape');
  check(await reopened.count() === 0, 'Escape closes the dialog');

  // Network error and empty history (simulated by intercepting the API).
  await page.route('https://api.chess.com/**', (route) => route.abort());
  await page.getByRole('button', { name: 'Import from chess.com' }).click();
  await page.getByRole('dialog').getByText(/Couldn't reach chess\.com/).waitFor({ timeout: 15000 });
  check(true, 'network error: friendly message');
  await page.keyboard.press('Escape');
  await page.unroute('https://api.chess.com/**');
  await page.route('https://api.chess.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ archives: [] }) }));
  await page.getByRole('button', { name: 'Import from chess.com' }).click();
  await page.getByRole('dialog').getByText('No games found for this user yet.').waitFor({ timeout: 15000 });
  check(true, 'no games: friendly message');

  check(pageErrors.length === 0, 'no uncaught page errors', pageErrors.join(' | '));
  await context.close();
}

// Headed: chess.com's CDN refuses requests from the headless shell. On a server use xvfb-run.
const browser = await chromium.launch({ headless: false });
try {
  await runScenario(browser, { name: 'desktop', contextOptions: { viewport: { width: 1440, height: 900 } } });
  await runScenario(browser, {
    name: 'mobile',
    contextOptions: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  });
} finally {
  await browser.close();
}
const passed = checkResults.filter(Boolean).length;
console.log(`\n${passed}/${checkResults.length} checks passed`);
process.exit(passed === checkResults.length ? 0 : 1);
