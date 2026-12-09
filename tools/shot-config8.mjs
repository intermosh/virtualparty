/** Check visual de config.html «Acciones» (aislado :3138). */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const PORT = 3138, BASE = `http://127.0.0.1:${PORT}`, ADMIN = 'check-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-cfg8-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const DOCS = '/tmp';
const server = spawn(process.execPath, ['src/server.js'], { cwd: SERVER_DIR, env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' }, stdio: ['ignore','ignore','pipe'] });
for (let i = 0; i < 120; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 1400 }, locale: 'es-AR' });
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto(BASE + '/config.html', { waitUntil: 'domcontentloaded' });
await page.fill('#tokenInput', ADMIN);
await page.click('#loginForm button[type=submit], #loginForm button');
await page.waitForSelector('text=Acciones', { timeout: 8000 });
const info = await page.evaluate(() => {
  const texts = [...document.querySelectorAll('.field-label, h2')].map(e => e.textContent.trim());
  return { acciones: texts.filter(t => /Acci|Ícono|bailar|Ráfaga|Micrófono/i.test(t)) };
});
console.log(JSON.stringify(info, null, 2));
const card = page.locator('.card', { has: page.locator('h2', { hasText: 'Acciones' }) }).first();
await card.scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await card.screenshot({ path: path.join(DOCS, 'shot-admin-actions.png') });
console.log('screenshot → /tmp/shot-admin-actions.png');
await browser.close();
server.kill('SIGTERM');
process.exit(0);
