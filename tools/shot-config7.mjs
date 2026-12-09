/** Check visual de config.html «Pantalla» (aislado :3135). */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const PORT = 3135, BASE = `http://127.0.0.1:${PORT}`, ADMIN = 'check-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-cfg-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const DOCS = '/tmp';
const server = spawn(process.execPath, ['src/server.js'], { cwd: SERVER_DIR, env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' }, stdio: ['ignore','ignore','pipe'] });
server.stderr.on('data', d => process.stderr.write('[srv] ' + d));
for (let i = 0; i < 120; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 1400 }, locale: 'es-AR' });
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto(BASE + '/config.html', { waitUntil: 'domcontentloaded' });
await page.fill('#tokenInput', ADMIN);
await page.click('#loginForm button[type=submit], #loginForm button');
// esperar a que el panel cargue los grupos
await page.waitForSelector('text=Pantalla', { timeout: 8000 });
const info = await page.evaluate(() => {
  const groups = [...document.querySelectorAll('h2, .group-title, legend, .card')].map(e => e.textContent.trim()).filter(Boolean);
  const labels = [...document.querySelectorAll('.field-label')].map(e => e.textContent.trim());
  const badges = [...document.querySelectorAll('.struct-badge')].map(e => e.textContent.trim());
  return { groups: groups.slice(0, 40), labels: labels.filter(l => /pantalla|youtube|volumen|video|ancho|elevaci|altura|desfase|móvil|render/i.test(l)), badges };
});
console.log(JSON.stringify(info, null, 2));
// scroll a la sección Pantalla (card exacta, no los campos «Pantalla con pista sonando»)
const card = page.locator('.card', { has: page.locator('h2', { hasText: 'Pantalla' }) }).filter({ has: page.locator('text=rooms.venue.screen.youtubeId') }).first();
await card.scrollIntoViewIfNeeded();
await page.waitForTimeout(400);
await card.screenshot({ path: path.join(DOCS, 'shot-admin-screen.png') });
console.log('screenshot → /tmp/shot-admin-screen.png');
await browser.close();
server.kill('SIGTERM');
process.exit(0);
