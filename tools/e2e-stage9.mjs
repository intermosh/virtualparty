/** E2E de navegador (Playwright) — etapa 9: editores de sala/objetos + live-apply.
 *  Servidor aislado propio (puerto aleatorio, storage temporal).
 *  Uso: node tools/e2e-stage9.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e2e-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e9-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const DOCS = '/tmp';
// el pool semilla vive en el repo y crece con las etapas — no hardcodear el conteo
const SEED_POOL_LEN = JSON.parse(fs.readFileSync(new URL('../client/assets/objects-pool.json', import.meta.url), 'utf8')).objects.length;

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
const adminGet = pathname => fetch(BASE + pathname, { headers: { Authorization: 'Bearer ' + ADMIN } }).then(r => r.json());

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const mkPage = async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, locale: 'es-AR' });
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
const loginAdmin = async (page, url) => {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginView:not([hidden])', { timeout: 8000 });
  await page.fill('#tokenInput', ADMIN);
  await page.click('#loginBtn');
  await page.waitForSelector('#panelView:not([hidden])', { timeout: 8000 });
};

try {
  await startServer();
  const [attCode] = await gen('attendee');

  // ═══ EDITOR DE SALA ═══
  console.log('— editor de sala —');
  const ED = await mkPage();
  await loginAdmin(ED.page, '/editor.html');
  await ED.page.waitForSelector('#roomCanvas', { timeout: 8000 });
  await ED.page.evaluate(() => window.scrollTo(0, 0));
  await wait(600);

  checkLayoutState();
  async function checkLayoutState() {
    ok('editor: tabs de sala visibles (venue/street)', await ED.page.isVisible('#roomTabs [data-room="venue"]') && await ED.page.isVisible('#roomTabs [data-room="street"]'));
    ok('editor: grilla venue 24×20 cargada', (await ED.page.inputValue('#gridCols')) === '24' && (await ED.page.inputValue('#gridRows')) === '20');
    ok('editor: tema cargado (floor_dark)', (await ED.page.inputValue('#themeFloorSprite')) === 'floor_dark');
    ok('editor: pool visible (≥6 objetos)', (await ED.page.$$('#poolGrid .pool-item')).length >= 6);
    ok('editor: canvas tiene contenido (buildWorld corrió)', await ED.page.evaluate(() => {
      const c = document.querySelector('#roomCanvas');
      if (!c || c.width < 10) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let nonZero = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 8) nonZero++;
      return nonZero > 500;
    }));
  }
  await ED.page.screenshot({ path: path.join(DOCS, 'shot-editor-sala.png') });

  // ═══ JUEGO (venue) para probar live-apply ═══
  console.log('— live-apply —');
  const G = await mkPage();
  await fillCreator(G.page, 'Viva' + Date.now().toString(36).slice(-4));
  await redeem(G.page, attCode);
  const wallBefore = await G.page.evaluate(() => window.__vpp?.engine?.world?.theme?.wallColor);
  ok('juego: venue cargado con tema base (wallColor #171731)', wallBefore === '#171731');

  // editar el tema en el editor → guardar → el juego reconstruye SOLO
  await ED.page.evaluate(() => {
    const el = document.querySelector('#themeWallColor');
    el.value = '#163a5f';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await wait(200);
  ok('editor: marcar cambios sin guardar tras editar', (await ED.page.textContent('#dirtyPill')).includes('sin guardar'));
  await ED.page.click('#saveBtn');
  await ED.page.waitForFunction(() => (document.querySelector('#saveStatus')?.textContent || '').includes('✓'), null, { timeout: 8000 });
  ok('editor: guardado OK (status ✓)', true);

  let wallAfter = wallBefore;
  for (let i = 0; i < 30 && wallAfter !== '#163a5f'; i++) {
    await wait(200);
    wallAfter = await G.page.evaluate(() => window.__vpp?.engine?.world?.theme?.wallColor);
  }
  ok('LIVE-APPLY: el juego reconstruyó la sala tras guardar (wallColor #163a5f)', wallAfter === '#163a5f');

  // ═══ EDITOR DE OBJETOS ═══
  console.log('— editor de objetos —');
  const OJ = await mkPage();
  OJ.page.on('dialog', d => d.accept()); // confirmar borrado/vaciar
  await loginAdmin(OJ.page, '/objetos.html');
  await OJ.page.waitForSelector('#pixelCanvas', { timeout: 8000 });
  await wait(500);

  const initialCount = (await OJ.page.$$('#objList .obj-item')).length;
  ok(`objetos: lista inicial con ${SEED_POOL_LEN} objetos`, initialCount === SEED_POOL_LEN);
  await OJ.page.evaluate(() => window.scrollTo(0, 0));
  await wait(150);
  await OJ.page.screenshot({ path: path.join(DOCS, 'shot-objetos.png') });

  // crear objeto nuevo
  await OJ.page.click('#newBtn');
  const newId = await OJ.page.inputValue('#objId');
  ok('objetos: «Nuevo» crea objeto editable (id objeto*)', newId.startsWith('objeto'));
  await OJ.page.fill('#objName', 'Objeto E2E');
  await wait(150);
  await OJ.page.click('#saveBtn');
  await OJ.page.waitForFunction(() => (document.querySelector('#saveStatus')?.textContent || '').includes('✓'), null, { timeout: 8000 });
  const poolAfterSave = await adminGet('/admin/objects-pool');
  ok('objetos: guardar pool → el servidor tiene el objeto nuevo', poolAfterSave?.pool?.objects?.some(o => o.name === 'Objeto E2E'));

  // pintar un píxel (clic en el centro del canvas) y volver a guardar
  // (el panel es más alto que el viewport: llevar el canvas a la vista primero)
  await OJ.page.locator('#pixelCanvas').scrollIntoViewIfNeeded();
  await wait(150);
  const box = await OJ.page.locator('#pixelCanvas').boundingBox();
  await OJ.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  ok('objetos: pintar píxel marca cambios sin guardar', (await OJ.page.textContent('#dirtyPill')).includes('sin guardar'));
  await OJ.page.click('#saveBtn');
  await OJ.page.waitForFunction(() => (document.querySelector('#saveStatus')?.textContent || '').includes('✓'), null, { timeout: 8000 });

  // borrar el objeto de prueba y restaurar el pool
  await OJ.page.click('#delBtn');
  await wait(150);
  await OJ.page.click('#saveBtn');
  await OJ.page.waitForFunction(() => (document.querySelector('#saveStatus')?.textContent || '').includes('✓'), null, { timeout: 8000 });
  const poolRestored = await adminGet('/admin/objects-pool');
  ok(`objetos: borrar + guardar → pool restaurado (${SEED_POOL_LEN} objetos, sin «Objeto E2E»)`,
    poolRestored?.pool?.objects?.length === SEED_POOL_LEN && !poolRestored.pool.objects.some(o => o.name === 'Objeto E2E'));
  const failed = results.filter(([, pass]) => !pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) {
    console.log('FALLARON:\n' + failed.map(([n]) => ' - ' + n).join('\n'));
    process.exitCode = 1;
  } else {
    console.log('E2E etapa 9: OK 🎪');
  }
} finally {
  await stopServer();
  await browser.close();
}
