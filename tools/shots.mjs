/** Capturas para revisión visual (etapa 5). Uso: node tools/shots.mjs */
import { chromium } from 'playwright-core';
const EXEDIR = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = 'http://127.0.0.1:3000';
const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const out = p => `/tmp/${p}`;

const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR', deviceScaleFactor: 1.5 })).newPage();
// 1) creador
await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
await page.screenshot({ path: out('shot-creator.png') });
// 2) la calle con HUD de chat/burbujas
await page.fill('#nameInput', 'DemoShot');
await page.click('#avatarGrid button');
await page.click('#creatorSubmit');
await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
await page.waitForTimeout(1800);
await page.screenshot({ path: out('shot-street.png') });
await page.close();

// 3) panel admin: grupo Chat + flags de salas
const admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'es-AR', deviceScaleFactor: 1.5 })).newPage();
await admin.goto(BASE + '/config.html', { waitUntil: 'domcontentloaded' });
await admin.fill('#tokenInput', 'vpp-admin-dev');
await admin.click('#loginBtn');
await admin.waitForSelector('#panelView:not([hidden])', { timeout: 8000 });
await admin.waitForTimeout(1200);
const chatGroup = admin.locator('text=Radio de escucha').first();
await chatGroup.scrollIntoViewIfNeeded();
await admin.waitForTimeout(300);
await admin.screenshot({ path: out('shot-admin-chat.png') });
await admin.close();

await browser.close();
console.log('capturas en /tmp/');
