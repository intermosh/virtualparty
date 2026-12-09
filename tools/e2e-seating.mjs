/** E2E — sillones: el avatar se sienta/levanta; ocupa el asiento; persiste tras reinicio.
 *  Uso: node tools/e2e-seating.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';
import { fileURLToPath } from 'node:url';

const PORT = 23000 + Math.floor(Math.random() * 3000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'seat-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-seating-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };

const startServer = () => {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1', RESTART_NOTICE_MS: '1500' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  return child;
};
const waitHealth = async () => { for (let i = 0; i < 120; i++) { try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {} await wait(250); } return false; };
const adminApi = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: JSON.stringify(body) }).then(r => r.json());

let server = startServer();
if (!(await waitHealth())) throw new Error('el servidor no arrancó');
const gen = await adminApi('/admin/codes/generate', { count: 2, role: 'attendee', maxUses: 1, prefix: 'SEAT' });
const [codeA, codeB] = gen.codes.map(c => c.code);

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const mkPage = async name => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log(`   [${name} pageerror]`, String(e).slice(0, 200)));
  return page;
};
const pageA = await mkPage('A'), pageB = await mkPage('B');

const enterParty = async (page, name) => {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', name);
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
  // 0.9.3: acercarse a la boletería y re-apuntar (0.9.5: abre de lejos, cerca se ve mejor)
  await walkNear(page, await engineTile(page, 'boothTile'));
  pt = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
  });
  await page.mouse.click(pt.x, pt.y);
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 5000 });
  await page.fill('#redeemInput', code);
  await page.click('#redeemSubmit');
  await page.waitForSelector('#redeemOverlay[hidden]', { timeout: 8000 }).catch(() => {});
};

try {
  await enterParty(pageA, 'SillonUno');
  await enterParty(pageB, 'SillonDos');
  await redeem(pageA, codeA);
  await redeem(pageB, codeB);
  await pageA.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  await wait(1200);

  // sillones sembrados por la migración (venue fresco)
  const seats = await pageA.evaluate(() => window.__vpp?.engine?.seatDebug?.seats?.() || []);
  check('el venue tiene sillones sembrados', seats.length >= 3, JSON.stringify(seats));
  // el seed trae los sillones fuera de la grilla: plantar uno junto al spawn vía admin
  const adminJson = (pp, body, method = 'GET') => fetch(BASE + pp, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: body ? JSON.stringify(body) : undefined }).then(r => r.json());
  const lay = await adminJson('/admin/room-layout/venue');
  const putLay = await adminJson('/admin/room-layout/venue', { layout: { ...lay.layout, decoration: [...lay.layout.decoration, { spriteId: 'armchair', x: 12, y: 18 }] } }, 'PUT');
  check('admin planta sillón junto al spawn (12,18)', putLay?.ok === true);
  await pageA.waitForFunction(() => (window.__vpp?.engine?.seatDebug?.seats?.() || []).some(ss => ss.x === 12 && ss.y === 18), null, { timeout: 8000 });
  const seats2 = await pageA.evaluate(() => window.__vpp?.engine?.seatDebug?.seats?.() || []);
  const chair = seats2.find(ss => ss.x === 12 && ss.y === 18);
  check('el juego reconstruye con el sillón plantado', !!chair, JSON.stringify(chair || {}));

  // botón 🪑 visible al estar cerca
  await pageA.waitForSelector('#actSit:not([hidden])', { timeout: 6000 });
  check('A ve el botón «Sentarse» junto al sillón', true, (await pageA.textContent('#actSit')).trim());

  // A se sienta
  await pageA.evaluate(([x, y]) => window.__vpp.engine.seatDebug.sit(x, y), [chair.x, chair.y]);
  await pageA.waitForFunction(() => !!window.__vpp?.engine?.seatDebug?.getSeat?.(), null, { timeout: 5000 });
  const seatA = await pageA.evaluate(() => window.__vpp.engine.seatDebug.getSeat());
  check('A queda sentado en el sillón', !!seatA && seatA.x === chair.x && seatA.y === chair.y, JSON.stringify(seatA || {}));
  await pageA.waitForFunction(() => /Levantarse/.test(document.querySelector('#actSit')?.textContent || ''), null, { timeout: 4000 }).catch(() => {});
  check('el botón pasa a «Levantarse»', /Levantarse/.test(await pageA.textContent('#actSit')), (await pageA.textContent('#actSit')).trim());

  // el otro lo ve sentado sobre el sillón
  await wait(800);
  const remoteOfA = await pageB.evaluate(name => (window.__vpp?.engine?.getRemoteList?.() || []).find(r => r.name === name) || null, 'SillonUno');
  check('B ve a A sentado sobre el sillón', !!remoteOfA && Math.abs(remoteOfA.x - chair.x) < 0.05 && Math.abs(remoteOfA.y - chair.y) < 0.05, JSON.stringify(remoteOfA || {}));

  // B intenta el mismo sillón → ocupado
  await pageB.evaluate(([x, y]) => window.__vpp.engine.seatDebug.sit(x, y), [chair.x, chair.y]);
  await wait(700);
  const seatB = await pageB.evaluate(() => window.__vpp.engine.seatDebug.getSeat());
  check('B no puede ocupar el sillón de A', !seatB);

  // reinicio del servidor → A sigue sentado (seat persistido en sessions.json)
  const exitPromise = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  await Promise.race([exitPromise, wait(10000)]);
  server = startServer();
  if (!(await waitHealth())) throw new Error('el servidor no volvió');
  await wait(2500);
  const seatAAfter = await pageA.evaluate(() => window.__vpp?.engine?.seatDebug?.getSeat?.() || null);
  check('tras reinicio, A sigue sentado', !!seatAAfter && seatAAfter.x === chair.x && seatAAfter.y === chair.y, JSON.stringify(seatAAfter || {}));
  await wait(1000);
  const remoteAAfter = await pageB.evaluate(name => (window.__vpp?.engine?.getRemoteList?.() || []).find(r => r.name === name) || null, 'SillonUno');
  check('B sigue viendo a A sobre el sillón', !!remoteAAfter && Math.abs(remoteAAfter.x - chair.x) < 0.05 && Math.abs(remoteAAfter.y - chair.y) < 0.05, JSON.stringify(remoteAAfter || {}));

  // A se levanta → el botón vuelve a «Sentarse» y B puede ocuparlo
  await pageA.evaluate(() => window.__vpp.engine.seatDebug.stand());
  await pageA.waitForFunction(() => !window.__vpp?.engine?.seatDebug?.getSeat?.(), null, { timeout: 5000 });
  check('A se levantó', true);
  await pageB.evaluate(([x, y]) => window.__vpp.engine.seatDebug.sit(x, y), [chair.x, chair.y]);
  await pageB.waitForFunction(() => !!window.__vpp?.engine?.seatDebug?.getSeat?.(), null, { timeout: 5000 });
  check('B se sienta tras levantarse A', true);
  await pageB.evaluate(() => window.__vpp.engine.seatDebug.stand());

  await browser.close();
} finally {
  try { server.kill('SIGKILL'); } catch {}
}
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
process.exit(failed.length ? 1 : 0);
