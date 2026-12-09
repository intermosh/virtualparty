/** Capturas del salón (LEDs + pared de dots) y botón 🪑 ocupado. Uso: node tools/shot-venue.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 26000 + Math.floor(Math.random() * 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'venue-shot-admin';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-venue-shot-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));
const out = p => `/tmp/${p}`;

const server = spawn(process.execPath, ['src/server.js'], {
  cwd: SERVER_DIR,
  env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
const waitHealth = async () => { for (let i = 0; i < 120; i++) { try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {} await wait(250); } return false; };
const adminApi = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: JSON.stringify(body) }).then(r => r.json());

let failed = null;
try {
  if (!(await waitHealth())) throw new Error('el servidor no arrancó');
  const gen = await adminApi('/admin/codes/generate', { count: 2, role: 'attendee', maxUses: 1, prefix: 'SHOT' });
  const [codeA, codeB] = gen.codes.map(c => c.code);

  const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
  const mkPage = async () => (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR', deviceScaleFactor: 1.5 })).newPage();
  const pageA = await mkPage(), pageB = await mkPage();

  const enterParty = async (page, name) => {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
    await page.fill('#nameInput', name);
    await page.click('#avatarGrid button');
    await page.click('#creatorSubmit');
    await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  };
  const redeem = async (page, code) => {
    let pt = null;
    for (let i = 0; i < 40 && !pt; i++) {
      pt = await page.evaluate(() => {
        const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
        const b = window.__vpp?.engine?.getBoothScreen?.();
        return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
      });
      if (!pt) await wait(200);
    }
    await page.mouse.click(pt.x, pt.y);
    await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 5000 });
    await page.fill('#redeemInput', code);
    await page.click('#redeemSubmit');
    await page.waitForSelector('#redeemOverlay[hidden]', { timeout: 8000 }).catch(() => {});
  };

  await enterParty(pageA, 'FotoA');
  await enterParty(pageB, 'FotoB');
  await redeem(pageA, codeA);
  await redeem(pageB, codeB);
  await wait(1500);

  // A se sienta en el sillón del spawn
  const seats = await pageA.evaluate(() => window.__vpp?.engine?.seatDebug?.seats?.() || []);
  const chair = seats.find(s => s.x === 12 && s.y === 11) || seats[0];
  await pageA.evaluate(([x, y]) => window.__vpp.engine.seatDebug.sit(x, y), [chair.x, chair.y]);
  await wait(1800);

  // capturas del salón (A sentado, B al lado)
  await pageB.screenshot({ path: out('shot-venue-leds-1.png') });
  await wait(650);
  await pageB.screenshot({ path: out('shot-venue-leds-2.png') });
  await wait(650);
  await pageB.screenshot({ path: out('shot-venue-leds-3.png') });

  // B junto al sillón ocupado: el botón debe verse deshabilitado
  const btn = pageB.locator('#actSit');
  const label = (await btn.textContent()).trim();
  const disabled = await btn.isDisabled();
  console.log('botón 🪑 para B:', JSON.stringify(label), 'disabled =', disabled);
  await pageB.locator('#actSit').click({ force: true }).catch(() => {});
  const seatB = await pageB.evaluate(() => window.__vpp?.engine?.seatDebug?.getSeat?.() || null);
  console.log('B sentado tras click forzado (debe ser null):', JSON.stringify(seatB));
  await pageB.locator('#actSit').scrollIntoViewIfNeeded().catch(() => {});
  // captura recortada del HUD (botón) — coordenadas fijas esquina inferior derecha
  await pageB.screenshot({ path: out('shot-venue-sit-occupied.png'), clip: { x: 1000, y: 420, width: 280, height: 380 } });

  await browser.close();
} catch (e) {
  failed = e;
} finally {
  try { server.kill('SIGKILL'); } catch {}
}
if (failed) { console.error('ERROR:', failed); process.exit(1); }
console.log('capturas en /tmp/');
