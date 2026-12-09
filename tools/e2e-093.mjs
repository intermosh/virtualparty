/** E2E — updates 0.9.3: botón 🚪 Salir, paneo del salón (mouse + táctil),
 *  arcade genérico en mobile (tap abre la ventana) y proximidad
 *  en los interactivos (negativo: de lejos avisa y no abre).
 *  0.9.4: salir del salón va a la calle (conserva la entrada) y la ventanita
 *  re-admite sin código; en la calle salir vuelve al creador.
 *  0.9.5: boletería y pared exceptuados de proximidad (§2 abre de lejos).
 *  Uso: node tools/e2e-093.mjs (CHROME_EXE opcional; si no, headless shell) */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';
import { fileURLToPath } from 'node:url';

const PORT = 24000 + Math.floor(Math.random() * 2500);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e093-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-093-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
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
const adminApi = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: JSON.stringify(body) }).then(r => r.json());

try {
  if (!(await waitHealth())) throw new Error('el servidor no arrancó');
  const gen = await adminApi('/admin/codes/generate', { count: 2, role: 'attendee', maxUses: 1, prefix: 'E93' });
  const [codeA, codeM] = gen.codes.map(c => c.code);

  const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });

  // ═══ desktop: salir + proximidad + paneo ═══
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await ctxA.newPage();
  page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 200)));
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', 'SalgoYo');
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  await engineTile(page, 'boothTile'); // engine listo

  // ── 1) botón salir visible y arriba de los iconos de acción ──
  check('🚪 salir visible en la calle', await page.isVisible('#gameExit'));
  const boxes = await page.evaluate(() => {
    const r = id => { const b = document.querySelector(id)?.getBoundingClientRect(); return b ? { top: b.top, bottom: b.bottom } : null; };
    return { exit: r('#gameExit'), dance: r('#actDance') };
  });
  check('🚪 salir está arriba de los iconos de acción', !!boxes.exit && !!boxes.dance && boxes.exit.bottom <= boxes.dance.top, JSON.stringify(boxes));
  check('🚪 en la calle dice «Salir de la fiesta»', (await page.getAttribute('#gameExit', 'aria-label')) === 'Salir de la fiesta');

  // ── 2) proximidad: la boletería está exceptuada (0.9.5) y abre de lejos ──
  const boothPt = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
  });
  await page.mouse.click(boothPt.x, boothPt.y);
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 5000 });
  check('boletería de lejos: abre el canje (exceptuada)', await page.isVisible('#redeemOverlay'));
  const toastFar = await page.evaluate(() => document.querySelector('#toast')?.textContent || '');
  check('boletería de lejos: no pide cercanía', !/acerc/i.test(toastFar), toastFar.slice(0, 60) || '(sin toast)');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#redeemOverlay', { state: 'hidden', timeout: 4000 });

  // ── 2.5) invitado en la calle: salir vuelve al creador y limpia ──
  const preExit = await page.evaluate(() => ({ s: sessionStorage.getItem('vpp.session'), p: localStorage.getItem('vpp.profile') }));
  check('antes de salir hay sesión y perfil', !!preExit.s && !!preExit.p);
  await page.click('#gameExit');
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  const postExit = await page.evaluate(() => ({ s: sessionStorage.getItem('vpp.session'), p: localStorage.getItem('vpp.profile') }));
  check('🚪 salir de la calle vuelve al creador', true);
  check('🚪 salir limpió sesión y perfil', postExit.s === null && postExit.p === null, JSON.stringify(postExit));

  // ── reingreso con otro nombre + canje normal (cerca) para seguir ──
  await page.fill('#nameInput', 'VuelvoYo');
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  await walkNear(page, await engineTile(page, 'boothTile'));
  const boothPt2 = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
  });
  await page.mouse.click(boothPt2.x, boothPt2.y);
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 5000 });
  await page.fill('#redeemInput', codeA);
  await page.click('#redeemSubmit');
  await wait(1500);
  check('canje de cerca abre y entra al salón', await page.evaluate(() => !!document.querySelector('#viewStreet:not([hidden])')));
  check('🚪 en el salón dice «Salir a la calle»', (await page.getAttribute('#gameExit', 'aria-label')) === 'Salir a la calle');

  // ── 3) paneo con mouse: arrastra la vista sin mover el avatar ──
  const st = () => page.evaluate(() => ({
    pan: window.__vpp?.engine?.debugPan?.(),
    center: window.__vpp?.engine?.getCenter?.(),
    self: window.__vpp?.engine?.getSelfTile?.(),
  }));
  const before = await st();
  const canvas = await page.locator('#gameCanvas').boundingBox();
  const cx = canvas.x + canvas.width / 2, cy = canvas.y + canvas.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 250, cy - 60, { steps: 15 });
  await page.mouse.up();
  await wait(400);
  const panned = await st();
  const panMoved = panned.pan && (Math.abs(panned.pan.x) > 5 || Math.abs(panned.pan.y) > 5);
  const centerMoved = before.center && panned.center && Math.hypot(panned.center.x - before.center.x, panned.center.y - before.center.y) > 20;
  const selfStill = before.self && panned.self && Math.abs(panned.self.x - before.self.x) < 0.5 && Math.abs(panned.self.y - before.self.y) < 0.5;
  check('arrastrar panea la cámara (pan ≠ 0)', !!panMoved, JSON.stringify(panned.pan));
  check('el paneo mueve la vista', !!centerMoved);
  check('el paneo NO mueve el avatar', !!selfStill);

  // ── caminar reanuda el seguimiento (pan → 0, la cámara sigue al avatar) ──
  await page.evaluate(() => window.__vpp?.engine?.debugWalkTo?.(2, 14));
  await wait(3500);
  const followed = await st();
  const panReset = followed.pan && Math.abs(followed.pan.x) < 0.01 && Math.abs(followed.pan.y) < 0.01;
  const avatarMoved = before.self && followed.self && Math.hypot(followed.self.x - before.self.x, followed.self.y - before.self.y) > 2;
  check('al caminar el paneo se resetea (pan = 0)', !!panReset, JSON.stringify(followed.pan));
  check('al caminar el avatar se movió', !!avatarMoved, JSON.stringify(followed.self));

  // ── 4) salir del salón → a la calle SIN recargar, con la entrada intacta ──
  await page.evaluate(() => { window.__e93mark = 'vivo'; });
  await page.click('#gameExit');
  await page.waitForFunction(() => !!window.__vpp?.engine?.boothTile && !window.__vpp?.engine?.micStandTile, null, { timeout: 8000 });
  check('🚪 salir del salón NO recarga la página', (await page.evaluate(() => window.__e93mark)) === 'vivo');
  check('🚪 salir del salón monta la calle', await page.evaluate(() => !!window.__vpp?.engine?.boothTile && !window.__vpp?.engine?.micStandTile));
  const keptTicket = await page.evaluate(() => ({ s: sessionStorage.getItem('vpp.session'), p: localStorage.getItem('vpp.profile') }));
  check('🚪 salir conserva sesión y perfil', !!keptTicket.s && !!keptTicket.p);
  check('🚪 de vuelta en la calle dice «Salir de la fiesta»', (await page.getAttribute('#gameExit', 'aria-label')) === 'Salir de la fiesta');

  // ── 5) la ventanita re-admite SIN pedir el código ──
  await walkNear(page, await engineTile(page, 'boothTile'));
  const boothPt3 = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
  });
  await page.mouse.click(boothPt3.x, boothPt3.y);
  await page.waitForFunction(() => !!window.__vpp?.engine?.micStandTile, null, { timeout: 8000 });
  check('reingreso: no abre el formulario del código', await page.isHidden('#redeemOverlay'));
  check('reingreso: entra al salón sin código', await page.evaluate(() => !!window.__vpp?.engine?.micStandTile));
  const backToast = await page.evaluate(() => document.querySelector('#toast')?.textContent || '');
  check('reingreso: brindis de bienvenida', /de vuelta/i.test(backToast), backToast.slice(0, 60));
  await ctxA.close();

  // ═══ mobile (táctil): canje + arcade + paneo ═══
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'es-AR' });
  const m = await ctxM.newPage();
  m.on('pageerror', e => console.log('   [pageerror-m]', String(e).slice(0, 200)));
  await m.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await m.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await m.fill('#nameInput', 'MovilE2E');
  await m.tap('#creatorSubmit');
  await m.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  await engineTile(m, 'boothTile');

  // canje con tap
  await walkNear(m, await engineTile(m, 'boothTile'));
  const mBooth = await m.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
  });
  await m.touchscreen.tap(mBooth.x, mBooth.y);
  await m.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 5000 });
  await m.fill('#redeemInput', codeM);
  await m.tap('#redeemSubmit');
  await wait(1500);
  check('mobile: tap en la boletería canjea y entra', await m.evaluate(() => !!document.querySelector('#viewStreet:not([hidden])')));

  // tap en el arcade → abre la ventana
  let decors = null;
  for (let i = 0; i < 40 && !decors; i++) {
    decors = await m.evaluate(() => window.__vpp?.engine?.arcadeDecors?.() || null);
    if (!decors || !decors.length) { decors = null; await wait(200); }
  }
  const cab = (decors || []).find(d => d.spriteId === 'arcade');
  check('mobile: el engine reporta arcade', !!cab);
  await walkNear(m, cab);
  const mArc = await m.evaluate(d => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const sp = window.__vpp.engine.arcadeScreenAt(d.x, d.y);
    return { x: r.x + sp.x, y: r.y + sp.y };
  }, cab);
  await m.touchscreen.tap(mArc.x, mArc.y);
  await m.waitForSelector('#arcadeOverlay:not([hidden])', { timeout: 5000 }).catch(() => {});
  const mSrc = await m.getAttribute('#arcadeFrame', 'src');
  check('mobile: tap en arcade abre la ventana', await m.isVisible('#arcadeOverlay') && /arcade-demo\.html/.test(mSrc || ''), `src=${mSrc}`);

  // (export público: sin juego de ejemplo; la ventana abre igual y se cierra)
  await m.tap('#arcadeClose'); // el foco está en el iframe: Escape no llegaría al window padre
  await m.waitForSelector('#arcadeOverlay', { state: 'hidden', timeout: 4000 });

  // paneo táctil del salón con un dedo
  const mc = await m.locator('#gameCanvas').boundingBox();
  const mx = mc.x + mc.width / 2, my = mc.y + mc.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mx, y: my, id: 1 }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: mx - i * 20, y: my, id: 1 }] });
    await wait(30);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(400);
  const mPan = await m.evaluate(() => window.__vpp?.engine?.debugPan?.());
  check('mobile: arrastrar con un dedo panea el salón', !!mPan && Math.abs(mPan.x) > 5, JSON.stringify(mPan));

  await browser.close();
} finally {
  try { server.kill('SIGKILL'); } catch {}
}
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
for (const [n] of failed) console.log(' - FALLÓ:', n);
process.exitCode = failed.length ? 1 : 0;
