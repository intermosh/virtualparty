/** E2E — updates 0.9.5: radio de proximidad editable (config `interaction.radius`,
 *  en vivo + campo en /config.html) con boletería y pared EXCEPTUADOS (abren de
 *  lejos), micrófono y arcades con radio; y pinch de 2 dedos en mobile (in/out).
 *  Uso: node tools/e2e-095.mjs (CHROME_EXE opcional; si no, headless shell) */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';

const PORT = 25000 + Math.floor(Math.random() * 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e095-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-095-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };

const server = spawn(process.execPath, ['src/server.js'], {
  cwd: SERVER_DIR,
  env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const waitHealth = async () => { for (let i = 0; i < 120; i++) { try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {} await wait(250); } return false; };
const adminPut = body => fetch(BASE + '/admin/config', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: JSON.stringify(body) }).then(r => r.json());
const adminApi = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: JSON.stringify(body) }).then(r => r.json());

try {
  if (!(await waitHealth())) throw new Error('el servidor no arrancó');
  const gen = await adminApi('/admin/codes/generate', { count: 1, role: 'attendee', maxUses: 1, prefix: 'E95' });
  const [code] = gen.codes.map(c => c.code);
  const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });

  // ═══ desktop calle: radio editable + boletería exceptuada ═══
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await ctxA.newPage();
  page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 200)));
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', 'RadioE2E');
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  await engineTile(page, 'boothTile'); // engine listo
  const radius = () => page.evaluate(() => window.__vpp?.engine?.debugRadius?.());
  const distTo = obj => page.evaluate(o => {
    const s = window.__vpp?.engine?.getSelfTile?.();
    return Math.max(Math.abs(Math.round(s.x) - o.x), Math.abs(Math.round(s.y) - o.y));
  }, obj);
  const inCanvas = pt => page.evaluate(p => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    return !!r && !!p && p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
  }, pt);
  const toast = () => page.evaluate(() => document.querySelector('#toast')?.textContent || '');
  check('radio default = 2', (await radius()) === 2);
  const boothTile = await engineTile(page, 'boothTile');
  const distBooth = await distTo(boothTile);
  check('el spawn queda lejos de la boletería (d>1)', distBooth > 1, 'd=' + distBooth);

  // radio 1: la boletería igual abre de lejos (exceptuada)
  await adminPut({ interaction: { radius: 1 } });
  await page.waitForFunction(() => window.__vpp?.engine?.debugRadius?.() === 1, null, { timeout: 8000 });
  check('PUT radius=1 aplica en vivo', (await radius()) === 1);
  const boothPt = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return { x: r.x + b.x, y: r.y + b.y };
  });
  await page.mouse.click(boothPt.x, boothPt.y);
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 5000 }).catch(() => {});
  check('con radio 1 la boletería abre de lejos (exceptuada)', await page.isVisible('#redeemOverlay'));
  check('con radio 1 la boletería no pide cercanía', !/acerc/i.test(await toast()), (await toast()).slice(0, 50) || '(sin toast)');
  await page.fill('#redeemInput', code);
  await page.click('#redeemSubmit');
  await wait(1500);
  check('canje entra al salón', (await page.getAttribute('#gameExit', 'aria-label')) === 'Salir a la calle');

  // ═══ desktop salón: pared exceptuada + mic con radio ═══
  // pared: acercarse pero quedar lejos para radio 1 (d 2..4)
  const wallTile = await engineTile(page, 'wallTile');
  await walkNear(page, wallTile, { radius: 3 });
  const distW = await distTo(wallTile);
  check('setup pared: quedó lejos (d>1 para radio 1)', distW > 1, 'd=' + distW);
  const wallPt = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const s = window.__vpp?.engine?.wallDebug?.().screen;
    return s ? { x: r.x + s.x, y: r.y + s.y } : null;
  });
  check('punto de la pared visible en pantalla', await inCanvas(wallPt), JSON.stringify(wallPt));
  await page.mouse.click(wallPt.x, wallPt.y);
  await page.waitForSelector('#wallOverlay:not([hidden])', { timeout: 5000 }).catch(() => {});
  check('la pared abre de lejos (exceptuada)', await page.isVisible('#wallOverlay'));
  await page.click('#wallClose');
  await page.waitForFunction(() => document.querySelector('#wallOverlay')?.hidden === true, null, { timeout: 4000 });

  // mic: quedar a d>=2 (retroceder si el spawn/walk lo dejó pegado)
  const micTile = await engineTile(page, 'micStandTile');
  let distM = await distTo(micTile);
  for (let i = 0; i < 3 && distM < 2; i++) {
    await page.evaluate(o => {
      const e = window.__vpp?.engine;
      const s = e?.getSelfTile?.();
      const dx = Math.sign(Math.round(s.x) - o.x) || 1, dy = Math.sign(Math.round(s.y) - o.y) || 1;
      const nx = Math.min((e?.getCols?.() || 99) - 1, Math.max(0, Math.round(s.x) + dx * 2));
      const ny = Math.min((e?.getRows?.() || 99) - 1, Math.max(0, Math.round(s.y) + dy * 2));
      e?.debugWalkTo?.(nx, ny);
    }, micTile);
    await wait(1500);
    distM = await distTo(micTile);
  }
  check('setup mic: quedó a d>=2 (lejos para radio 1)', distM >= 2, 'd=' + distM);
  const micPt = async () => await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const s = window.__vpp?.engine?.micStandScreen?.();
    return s ? { x: r.x + s.x, y: r.y + s.y } : null;
  });
  const micPt1 = await micPt();
  check('punto del mic visible en pantalla', await inCanvas(micPt1), JSON.stringify(micPt1));
  await page.mouse.click(micPt1.x, micPt1.y);
  await wait(500);
  check('con radio 1 el mic de lejos no abre', await page.isHidden('#micPopover'));
  check('con radio 1 el mic avisa cercanía', /acerc/i.test(await toast()), (await toast()).slice(0, 50));

  // ═══ /config.html: el campo existe y muestra el valor vivo ═══
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const cfg = await ctxC.newPage();
  await cfg.goto(BASE + '/config.html', { waitUntil: 'domcontentloaded' });
  await cfg.waitForSelector('#loginView:not([hidden])', { timeout: 8000 });
  await cfg.fill('#tokenInput', ADMIN);
  await cfg.click('#loginBtn');
  await cfg.waitForSelector('input[data-path="interaction.radius"]', { timeout: 8000 });
  check('el editor muestra interaction.radius', await cfg.isVisible('input[data-path="interaction.radius"]'));
  check('el editor muestra el valor vivo (1)', (await cfg.inputValue('input[data-path="interaction.radius"]')) === '1');
  await ctxC.close();

  // radio 8: el mic a media distancia pasa el gate (con radio 1 estaría bloqueado)
  await adminPut({ interaction: { radius: 8 } });
  await page.waitForFunction(() => window.__vpp?.engine?.debugRadius?.() === 8, null, { timeout: 8000 });
  await walkNear(page, micTile, { radius: 5 });
  const distM8 = await distTo(micTile);
  check('setup mic radio 8: quedó a d 2..8', distM8 > 1 && distM8 <= 8, 'd=' + distM8);
  const micPt2 = await micPt();
  await page.mouse.click(micPt2.x, micPt2.y);
  await wait(500);
  check('con radio 8 el mic pasa el gate (toast staff)', /staff/i.test(await toast()), (await toast()).slice(0, 60));
  await ctxA.close();

  // ═══ mobile: pinch de 2 dedos (zoom in + zoom out) ═══
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'es-AR' });
  const m = await ctxM.newPage();
  m.on('pageerror', e => console.log('   [pageerror-m]', String(e).slice(0, 200)));
  await m.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await m.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await m.fill('#nameInput', 'PinchE2E');
  await m.tap('#creatorSubmit');
  await m.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  await engineTile(m, 'boothTile');
  const zoom = () => m.evaluate(() => window.__vpp?.engine?.getZoom?.());
  const cdp = await ctxM.newCDPSession(m);
  const mc = await m.locator('#gameCanvas').boundingBox();
  const cx = mc.x + mc.width / 2, cy = mc.y + mc.height / 2;
  const z0 = await zoom();
  // separar dedos → zoom in
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 30, y: cy, id: 1 }, { x: cx + 30, y: cy, id: 2 }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 30 - i * 13, y: cy, id: 1 }, { x: cx + 30 + i * 13, y: cy, id: 2 }] });
    await wait(40);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(400);
  const z1 = await zoom();
  check('mobile: separar 2 dedos → zoom in', z1 > z0 + 0.3, `${z0}→${z1}`);
  // juntar dedos → zoom out
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 110, y: cy, id: 1 }, { x: cx + 110, y: cy, id: 2 }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 110 + i * 13, y: cy, id: 1 }, { x: cx + 110 - i * 13, y: cy, id: 2 }] });
    await wait(40);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(400);
  const z2 = await zoom();
  check('mobile: juntar 2 dedos → zoom out', z2 < z1 - 0.3, `${z1}→${z2}`);

  await browser.close();
} finally {
  try { server.kill('SIGKILL'); } catch {}
}
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
for (const [n] of failed) console.log(' - FALLÓ:', n);
process.exitCode = failed.length ? 1 : 0;
