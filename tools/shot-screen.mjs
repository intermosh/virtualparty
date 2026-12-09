/** Capturas — pantalla gigante (bisel de concierto, 16:9). Uso: node tools/shot-screen.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 28500 + Math.floor(Math.random() * 1200);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'screen-shot-admin';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-screen-'));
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
const adminApi = (p, body, method = 'POST') => fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: body !== undefined ? JSON.stringify(body) : undefined }).then(r => r.json());

let failed = null;
try {
  if (!(await waitHealth())) throw new Error('el servidor no arrancó');
  // encender la pantalla con el video de prod, 16:9, apoyada en el piso
  const cfgRes = await adminApi('/admin/config', {
    rooms: { venue: { screen: {
      enabled: true, youtubeId: 'ImDJUCoWOkY',
      offsetTiles: 5, scalePct: 100,
      volume: 0, mobile: 'auto',
    } } },
  }, 'PUT');
  console.log('pantalla configurada:', JSON.stringify(cfgRes));
  const gen = await adminApi('/admin/codes/generate', { count: 1, role: 'attendee', maxUses: 1, prefix: 'SHOT' });
  const code = gen.codes[0].code;

  const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 820 }, locale: 'es-AR', deviceScaleFactor: 1.5 })).newPage();
  page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 200)));
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', 'DirectorShot');
  await page.click('#avatarGrid button');
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  // canjear el código en la ventanita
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
  await wait(2500);
  await page.screenshot({ path: out('shot-screen-1.png') });
  await wait(2500);
  await page.screenshot({ path: out('shot-screen-2.png') });
  // estado de la overlay
  const st = await page.evaluate(() => window.__vpp?.screen?.getState?.() || null);
  console.log('screen state:', JSON.stringify(st));
  const geo = await page.evaluate(() => {
    const eng = window.__vpp?.engine;
    const overlay = document.querySelector('#bigScreen');
    const r = eng?.surfaceScreenRect ? eng.surfaceScreenRect() : null;
    const br = overlay ? overlay.getBoundingClientRect() : null;
    const cs = eng?.camera?.getState ? eng.camera.getState() : null;
    return { rect: r, overlay: br && { x: br.x, y: br.y, w: br.width, h: br.height }, zoom: cs?.zoom, canvasRect: document.querySelector('#gameCanvas')?.getBoundingClientRect()?.toJSON() };
  });
  console.log('geo:', JSON.stringify(geo));
  await browser.close();
} catch (e) {
  failed = e;
} finally {
  try { server.kill('SIGKILL'); } catch {}
}
if (failed) { console.error('ERROR:', failed); process.exit(1); }
console.log('capturas en /tmp/');
