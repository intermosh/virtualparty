/** E2E de navegador (Playwright) — etapa 8: acciones de avatar + micrófono de staff.
 *  Servidor aislado propio (puerto aleatorio). Drivers Chromium headless.
 *  Uso: node tools/e2e-stage8.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e2e-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e8-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const DOCS = '/tmp';
const suffix = Date.now().toString(36).slice(-4);
const NAME_A = 'Baila' + suffix, NAME_B = 'Logia' + suffix, NAME_G = 'Calle' + suffix;

let server = null;
const startServer = async () => {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return; } catch { /* aún no */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('el servidor de pruebas no arrancó');
};
const stopServer = async () => {
  if (!server) return;
  const exited = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);
  if (server && server.exitCode === null) server.kill('SIGKILL');
  server = null;
};
const results = [];
const ok = (name, cond) => { results.push([name, !!cond]); console.log(`${cond ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const admin = (pathname, body, method = 'POST') => fetch(BASE + pathname, {
  method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const gen = async (role, n = 1) => (await (await admin('/admin/codes/generate', { count: n, role, maxUses: n, prefix: role.slice(0, 4).toUpperCase() })).json()).codes.map(c => c.code);

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const mkPage = async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 200)));
  return { context, page };
};
const fillCreator = async (page, name) => {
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
  if (!pt) throw new Error('no se pudo clickear la ventanita ENTRADAS');
  await page.mouse.click(pt.x, pt.y);
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 4000 });
  await page.fill('#redeemInput', code);
  await page.click('#redeemSubmit');
  await page.waitForSelector('#redeemOverlay[hidden]', { timeout: 8000 }).catch(() => {});
  await wait(800);
};
const getActions = page => page.evaluate(() => (window.__vpp?.engine?.getActions?.() || []).map(a => a.action));
const micClickPoint = page => page.evaluate(() => {
  const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
  const p = window.__vpp?.engine?.micStandScreen?.();
  return r && p ? { x: r.x + p.x, y: r.y + p.y } : null;
});
const clickMicStand = async page => {
  // 0.9.3: el mic exige proximidad — caminar hasta quedar cerca
  await walkNear(page, await engineTile(page, 'micStandTile'));
  const pt = await micClickPoint(page);
  if (!pt) return false;
  await page.mouse.click(pt.x, pt.y);
  return true;
};
const toastText = page => page.evaluate(() => ({ t: document.querySelector('#toast')?.textContent || '', hidden: !!document.querySelector('#toast')?.hidden }));

try {
  await startServer();
  const [attCode] = await gen('attendee');
  const [artCode] = await gen('artist');

  // ── A = attendee (venue) · B = artist (venue) · G = guest (calle) ──
  const A = await mkPage();
  await fillCreator(A.page, NAME_A);
  await redeem(A.page, attCode);
  const B = await mkPage();
  await fillCreator(B.page, NAME_B);
  await redeem(B.page, artCode);
  const G = await mkPage();
  await fillCreator(G.page, NAME_G);

  // ── botones visibles para todos (venue y calle) ──
  ok('venue: botones 💃/🦘/👋 visibles', await A.page.isVisible('#actDance') && await A.page.isVisible('#actJump') && await A.page.isVisible('#actWave'));
  ok('calle: botones 💃/👋 visibles (todos pueden accionar)', await G.page.isVisible('#actDance') && await G.page.isVisible('#actWave'));

  // ── A baila → B ve la acción activa en el remoto ──
  await A.page.click('#actDance');
  await B.page.waitForFunction(() => {
    const acts = window.__vpp?.engine?.getActions?.() || [];
    return acts.some(a => a.action === 'dance' && a.key !== 'self');
  }, null, { timeout: 5000 }).catch(() => {});
  ok('A baila → B lo ve activo (frames de dance)', (await getActions(B.page)).includes('dance'));
  // esperar el eco del servidor (A reacciona a su propio room.action), igual que para B
  await A.page.waitForFunction(() => {
    const acts = window.__vpp?.engine?.getActions?.() || [];
    return acts.some(a => a.action === 'dance');
  }, null, { timeout: 3000 }).catch(() => {});
  ok('A ve su propia acción', (await getActions(A.page)).includes('dance'));

  // ── 🦘 saltar: botón, aria-pressed, toggle off ──
  await wait(1000); // que el bucket se relaje
  await A.page.click('#actJump'); // reemplaza a dance (una acción a la vez)
  await B.page.waitForFunction(() => {
    const acts = window.__vpp?.engine?.getActions?.() || [];
    return acts.some(a => a.action === 'jump' && a.key !== 'self');
  }, null, { timeout: 5000 }).catch(() => {});
  ok('A salta → B lo ve activo', (await getActions(B.page)).includes('jump'));
  ok('🦘 botón propio queda marcado (aria-pressed=true)', (await A.page.getAttribute('#actJump', 'aria-pressed')) === 'true');
  await wait(1000);
  await A.page.click('#actJump'); // segundo tap → salto termina
  await B.page.waitForFunction(() => {
    const acts = window.__vpp?.engine?.getActions?.() || [];
    return !acts.some(a => a.action === 'jump');
  }, null, { timeout: 5000 }).catch(() => {});
  ok('🦘 segundo tap → toggle OFF (B deja de verlo)', !(await getActions(B.page)).includes('jump'));
  // el eco propio puede llegar unos ms después que el de B: esperar el estado local
  await A.page.waitForFunction(() => document.querySelector('#actJump')?.getAttribute('aria-pressed') === 'false', null, { timeout: 3000 }).catch(() => {});
  ok('🦘 botón propio desmarcado (aria-pressed=false)', (await A.page.getAttribute('#actJump', 'aria-pressed')) === 'false');

  // ── teclado W → saludar (A) ──
  await wait(1000); // que el bucket se relaje
  await A.page.keyboard.press('w');
  await B.page.waitForFunction(() => {
    const acts = window.__vpp?.engine?.getActions?.() || [];
    return acts.some(a => a.action === 'wave');
  }, null, { timeout: 5000 }).catch(() => {});
  ok('tecla W → wave visible en B', (await getActions(B.page)).includes('wave'));

  // ── click derecho en el canvas → bailar (contextmenu) ──
  await wait(1000);
  await A.page.mouse.click(640, 500, { button: 'right' });
  await B.page.waitForFunction(() => {
    const acts = window.__vpp?.engine?.getActions?.() || [];
    return acts.some(a => a.action === 'dance');
  }, null, { timeout: 5000 }).catch(() => {});
  ok('click derecho en el juego → dance visible en B', (await getActions(B.page)).includes('dance'));

  // ── attendee toca el stand del micrófono → rechazado con toast ──
  const micA = await clickMicStand(A.page);
  await wait(600);
  const toastA = await toastText(A.page);
  ok('attendee toca el mic stand → toast «Solo el staff»', micA && toastA.t.includes('staff') && !toastA.hidden);
  ok('attendee no abre el popover del micrófono', await A.page.isHidden('#micPopover'));
  // 0.9.3: A se corre a la entrada para no tapar el stand cuando B lo toque (el tap pega en avatares primero)
  await A.page.evaluate(() => window.__vpp?.engine?.debugWalkTo?.(12, 12));
  await wait(2500);

  // ── artist toca el stand → popover visible ──
  const micB = await clickMicStand(B.page);
  await B.page.waitForSelector('#micPopover:not([hidden])', { timeout: 4000 }).catch(() => {});
  ok('artist toca el mic stand → popover de micrófono', micB && await B.page.isVisible('#micPopover'));

  // ── ¡Brindis! → banner en A y en B ──
  await B.page.click('#brindisBtn');
  await A.page.waitForSelector('#staffBanner:not([hidden])', { timeout: 4000 }).catch(() => {});
  await B.page.waitForSelector('#staffBanner:not([hidden])', { timeout: 4000 }).catch(() => {});
  const bannerA = await A.page.evaluate(() => ({ t: document.querySelector('#staffBannerText')?.textContent || '', shown: !document.querySelector('#staffBanner')?.hidden }));
  const bannerB = await B.page.evaluate(() => ({ t: document.querySelector('#staffBannerText')?.textContent || '', shown: !document.querySelector('#staffBanner')?.hidden }));
  ok('¡Brindis! → banner visible en attendee (A)', bannerA.shown && bannerA.t.includes('Brindis'));
  ok('¡Brindis! → banner visible en artist (B, emisor)', bannerB.shown && bannerB.t.includes('Brindis'));
  ok('popover se cierra tras anunciar', await B.page.isHidden('#micPopover'));

  // ── anuncio con texto propio ──
  await clickMicStand(B.page);
  await B.page.waitForSelector('#micPopover:not([hidden])', { timeout: 3000 });
  await B.page.fill('#announceInput', '¡Sube el bajo!');
  await B.page.click('#announceSend');
  await wait(700);
  const bannerA2 = await A.page.evaluate(() => document.querySelector('#staffBannerText')?.textContent || '');
  ok('anuncio propio → banner en A con el texto', bannerA2.includes('Sube el bajo'));

  // ── actions.enabled=false en vivo → botones se ocultan (config.updated) ──
  await admin('/admin/config', { actions: { enabled: false } }, 'PUT');
  await A.page.locator('#actDance').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  ok('enabled=false → los botones se ocultan en vivo', await A.page.isHidden('#actDance') && await A.page.isHidden('#actWave'));
  await admin('/admin/config', { actions: { enabled: true } }, 'PUT');
  await A.page.locator('#actDance').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  ok('enabled=true → los botones vuelven', await A.page.isVisible('#actDance'));

  // ── calle: el stand no existe (botón de mic no aparece; no popover) ──
  ok('calle: sin stand de micrófono', await G.page.evaluate(() => !window.__vpp?.engine?.micStandTile));

  // ── screenshot de documentación (venue: banner limpio + stand) ──
  await B.page.keyboard.press('Escape');
  await wait(4000); // que expire el toast de A
  await clickMicStand(B.page);
  await B.page.waitForSelector('#micPopover:not([hidden])', { timeout: 3000 });
  await B.page.fill('#announceInput', '¡Nos vemos en la pista! 🪩');
  await B.page.click('#announceSend');
  await A.page.waitForSelector('#staffBanner:not([hidden])', { timeout: 4000 }).catch(() => {});
  await A.page.waitForTimeout(350);
  await A.page.screenshot({ path: path.join(DOCS, 'shot-actions.png') }).catch(() => {});
  console.log('   screenshot → /tmp/shot-actions.png');

  await A.context.close(); await B.context.close(); await G.context.close();
  await browser.close();
} catch (e) {
  console.error('FATAL:', e);
  results.push(['e2e completo sin excepciones', false]);
  try { await browser.close(); } catch {}
}
await stopServer().catch(() => {});
fs.rmSync(STORAGE, { recursive: true, force: true });

const failed = results.filter(([, v]) => !v);
console.log(`\n══════════ E2E etapa 8: ${results.length - failed.length}/${results.length} OK ══════════`);
process.exit(failed.length ? 1 : 0);
