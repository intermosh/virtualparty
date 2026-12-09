/** E2E — editores admin: /editor.html (sala) y /objetos.html (pool pixel-art),
 *  pantalla gigante desde el card del editor + live-apply en el juego.
 *  Uso: node tools/e2e-editors.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';
import { fileURLToPath } from 'node:url';

const PORT = 29500 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'editors-admin-token-e2e';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-editors-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));
const out = p => `/tmp/${p}`;
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };

const server = spawn(process.execPath, ['src/server.js'], {
  cwd: SERVER_DIR,
  env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
const waitHealth = async () => { for (let i = 0; i < 120; i++) { try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {} await wait(250); } return false; };
const adminApi = (p, body, method = 'POST') => fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: body !== undefined ? JSON.stringify(body) : undefined }).then(r => r.json());

const login = async (page, url, badFirst = true) => {
  await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#loginView:not([hidden])', { timeout: 8000 });
  if (badFirst) {
    await page.fill('#tokenInput', 'token-que-no-existe-000');
    await page.click('#loginBtn');
    await page.waitForSelector('#loginError:not([hidden])', { timeout: 4000 });
  }
  await page.fill('#tokenInput', ADMIN);
  await page.click('#loginBtn');
  await page.waitForSelector('#panelView:not([hidden])', { timeout: 8000 });
};
const enterAndRedeem = async (page, code, name) => {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', name);
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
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

let failed = null;
const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  if (!(await waitHealth())) throw new Error('el servidor no arrancó');
  // sanity: ambos editores se sirven
  for (const path_ of ['/editor.html', '/objetos.html']) {
    const r = await fetch(BASE + path_);
    check(`${path_} se sirve (200)`, r.status === 200, 'status=' + r.status);
  }
  const gen = await adminApi('/admin/codes/generate', { count: 1, role: 'attendee', maxUses: 1, prefix: 'EDIT' });
  const code = gen.codes[0].code;

  // ══════════ JUEGO abierto primero (para probar live-apply) ══════════
  const game = await (await browser.newContext({ viewport: { width: 1440, height: 800 }, locale: 'es-AR' })).newPage();
  game.on('pageerror', e => console.log('   [game pageerror]', String(e).slice(0, 160)));
  await enterAndRedeem(game, code, 'EditorE2E');
  await wait(1200);
  const screenHiddenBefore = await game.evaluate(() => document.querySelector('#bigScreen')?.hidden);
  check('pantalla oculta antes de encenderla (sin video)', screenHiddenBefore === true);

  // ══════════ EDITOR DE SALA ══════════
  const ed = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-AR' })).newPage();
  ed.on('pageerror', e => console.log('   [editor pageerror]', String(e).slice(0, 200)));
  await login(ed, '/editor.html');
  check('editor: login ok (token malo rechazado, bueno aceptado)', true);
  await ed.waitForSelector('#roomCanvas', { timeout: 6000 });
  const poolCountBefore = await ed.locator('#poolGrid .pool-item').count();
  check('editor: el pool se lista', poolCountBefore > 0, `${poolCountBefore} objetos`);

  // tabs de sala cambian sin romper
  await ed.click('#roomTabs .tab[data-room="street"]');
  await wait(400);
  await ed.click('#roomTabs .tab[data-room="venue"]');
  await wait(400);
  check('editor: cambia calle ↔ salón', true);

  // card de pantalla visible solo en venue con controles 16:9
  check('editor: card «Pantalla» visible en venue', await ed.isVisible('#screenCard'));
  await ed.fill('#screenYoutube', 'https://www.youtube.com/watch?v=ImDJUCoWOkY');
  await ed.$eval('#screenScale', el => { el.value = '50'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await wait(300);
  const readout = await ed.textContent('#screenReadout');
  check('editor: readout muestra 16:9 y 1.5× el muro al 50 %', /16:9/.test(readout || '') && /1[.,]5× el muro/.test(readout || ''), (readout || '').trim());
  const scaleVal = await ed.inputValue('#screenScale');
  check('editor: el slider de tamaño quedó en 50', Number(scaleVal) === 50, `scale=${scaleVal}`);

  // guardar pantalla → live-apply en el juego abierto
  await ed.click('#screenSaveBtn');
  await ed.waitForFunction(() => /Guardada/.test(document.querySelector('#screenStatus')?.textContent || ''), null, { timeout: 8000 });
  const apiScreen = (await (await fetch(BASE + '/api/config')).json()).rooms.venue.screen;
  check('editor: pantalla guardada en config (id normalizado)', apiScreen.youtubeId === 'ImDJUCoWOkY' && apiScreen.enabled === true && apiScreen.scalePct === 50, `id=${apiScreen.youtubeId} scalePct=${apiScreen.scalePct} offset=${apiScreen.offsetTiles}`);
  await game.waitForFunction(() => {
    const el = document.querySelector('#bigScreen');
    return el && !el.hidden;
  }, null, { timeout: 8000 });
  check('live-apply: la pantalla aparece en el juego SIN refrescar', true);
  await wait(2500);
  await game.screenshot({ path: out('e2e-editors-screen-live.png') });

  // decor: colocar un objeto del pool y guardar la sala
  const decBefore = await adminApi('/admin/room-layout/venue', undefined, 'GET');
  const nBefore = (decBefore?.layout?.decoration || []).length;
  await ed.click('#toolRow [data-tool="decor"]');
  await ed.waitForSelector('#decorCard:not([hidden])', { timeout: 4000 });
  await ed.evaluate(() => window.scrollTo(0, 0));
  await ed.locator('#poolGrid .pool-item').first().click();
  await ed.evaluate(() => window.scrollTo(0, 0)); // por si el click auto-scrolleó: la sala vive arriba
  // elegir una celda libre del venue por API y clickearla en el canvas
  const layoutNow = await adminApi('/admin/room-layout/venue', undefined, 'GET');
  const used = new Set((layoutNow?.layout?.decoration || []).map(d => `${d.x},${d.y}`));
  // todo viewport-relative en UN evaluate, con la página en scroll 0
  const freeCell = await ed.evaluate(([usedArr]) => {
    const usedSet = new Set(usedArr);
    const rect = document.querySelector('#roomCanvas').getBoundingClientRect();
    let best = null, bestD = Infinity;
    for (let y = 0; y < 19; y++) for (let x = 0; x < 23; x++) {
      if (usedSet.has(`${x},${y}`)) continue;
      const p = window.__editorDebug.cellClientPos(x, y);
      const inView = p.x > rect.x + 40 && p.x < rect.x + rect.width - 40 && p.y > rect.y + 40 && p.y < rect.y + rect.height - 40;
      if (!inView) continue;
      const d = Math.hypot(p.x - (rect.x + rect.width / 2), p.y - (rect.y + rect.height / 2));
      if (d < bestD) { bestD = d; best = { x, y }; }
    }
    return best;
  }, [Array.from(used)]);
  if (!freeCell) throw new Error('no hay celda libre visible');
  const cellPos = await ed.evaluate(([x, y]) => window.__editorDebug.cellClientPos(x, y), [freeCell.x, freeCell.y]);
  console.log('   celda elegida:', JSON.stringify(freeCell), '→', JSON.stringify(cellPos));
  await ed.mouse.click(cellPos.x, cellPos.y);
  await wait(300);
  const afterClick = await ed.evaluate(() => ({ placingId: window.__editorDebug?.getState?.()?.placingId, n: window.__editorDebug?.getState?.()?.layout?.decoration?.length, status: document.querySelector('#canvasStatus')?.textContent }));
  console.log('   tras click:', JSON.stringify(afterClick));
  await ed.evaluate(() => window.scrollTo(0, 0)); // la cámara de la sala vive arriba
  await ed.click('#saveBtn');
  await ed.waitForFunction(() => /guardada|✓/i.test(document.querySelector('#saveStatus')?.textContent || ''), null, { timeout: 8000 });
  const decAfter = await adminApi('/admin/room-layout/venue', undefined, 'GET');
  const nAfter = (decAfter?.layout?.decoration || []).length;
  check('editor: decor colocado y sala guardada', nAfter === nBefore + 1, `decor ${nBefore} → ${nAfter}`);
  await ed.evaluate(() => window.scrollTo(0, 0));
  await ed.screenshot({ path: out('e2e-editors-editor.png') });

  // ══════════ EDITOR DE OBJETOS ══════════
  const ob = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-AR' })).newPage();
  ob.on('pageerror', e => console.log('   [objetos pageerror]', String(e).slice(0, 200)));
  await login(ob, '/objetos.html');
  check('objetos: login ok', true);
  await ob.waitForSelector('#objList .obj-item', { timeout: 6000 });
  const poolListCount = await ob.locator('#objList .obj-item').count();
  check('objetos: pool listado con objetos', poolListCount > 0, `${poolListCount}`);

  // dibujar en el canvas de píxeles
  const px = ob.locator('#pixelCanvas');
  const pxBox = await px.boundingBox();
  const before = await px.evaluate(c => c.toDataURL().length);
  await ob.mouse.click(pxBox.x + pxBox.width / 2, pxBox.y + pxBox.height / 2);
  await wait(300);
  const after = await px.evaluate(c => c.toDataURL().length);
  check('objetos: pintar un píxel modifica el canvas', before !== after, `px ${before} → ${after}`);

  // nuevo objeto + guardar pool
  await ob.click('#newBtn');
  await wait(300);
  await ob.fill('#objId', 'e2e_obj');
  await ob.fill('#objName', 'Objeto E2E');
  await ob.click('#saveBtn');
  await ob.waitForFunction(() => /guardad|✓/i.test(document.querySelector('#saveStatus')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const poolNow = await adminApi('/admin/objects-pool', undefined, 'GET');
  const hasNew = !!poolNow?.pool?.objects?.some(o => o.id === 'e2e_obj');
  check('objetos: objeto nuevo persiste en el pool (Storage)', hasNew);
  const poolPub = await (await fetch(BASE + '/assets/objects-pool.json')).json();
  check('objetos: el pool público refleja el objeto nuevo', !!poolPub?.objects?.some(o => o.id === 'e2e_obj'));
  await ob.evaluate(() => window.scrollTo(0, 0));
  await ob.screenshot({ path: out('e2e-editors-objetos.png') });

  await browser.close();
} catch (e) {
  failed = e;
} finally {
  try { server.kill('SIGKILL'); } catch {}
}
if (failed) { console.error('ERROR:', failed); process.exit(1); }
const bad = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - bad.length}/${results.length} checks OK`);
process.exit(bad.length ? 1 : 0);
