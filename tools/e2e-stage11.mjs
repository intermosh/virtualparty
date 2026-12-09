/** E2E — La Pared + Arcade (etapa 11).
 *  1) venue fresco (seed con migración): decor pared + arcade presentes en el engine
 *  2) tocar La Pared (banda del muro oeste, x=0) abre el popup · escribir publica · la UI avisa
 *  3) el mensaje queda en la pared (wallDebug: count/text) — y un SEGUNDO cliente lo ve al entrar (wall.state)
 *  4) tocar la máquina abre la ventana Arcade sin decoración (iframe del juego demo) · Esc cierra
 *  Uso: node tools/e2e-stage11.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';
import { fileURLToPath } from 'node:url';

const PORT = 21000 + Math.floor(Math.random() * 3000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e2e11-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e11-'));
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
const gen = await adminApi('/admin/codes/generate', { count: 2, role: 'attendee', maxUses: 1, prefix: 'STG11' });
const [codeA, codeB] = gen.codes.map(c => c.code);

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const mkPage = async name => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log(`   [${name} pageerror]`, String(e).slice(0, 300)));
  return page;
};
const pageA = await mkPage('A');
let gameConsoleSeen = false;
pageA.on('console', msg => { if (String(msg.text()).includes('NEON SHIFT ready')) gameConsoleSeen = true; });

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
const canvasPt = (page, getter) => page.evaluate(g => {
  const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
  const p = window.__vpp?.engine?.[g]?.();
  return r && p ? { x: r.x + p.x, y: r.y + p.y } : null;
}, getter);

try {
  await enterParty(pageA, 'ParedUno');
  await redeem(pageA, codeA);
  await wait(1500); // venue montado + engine listo

  // ── 1) decor + interactivos presentes ──
  const wallTile = await pageA.evaluate(() => window.__vpp?.engine?.wallTile || null);
  const arcadeTile = await pageA.evaluate(() => {
    const ds = window.__vpp?.engine?.arcadeDecors?.() || [];
    const d = ds.find(a => a.spriteId === 'arcade') || null;
    return d ? { x: d.x, y: d.y } : null;
  });
  check('el venue tiene «pared» en el muro oeste (x=0)', !!wallTile && wallTile.x === 0 && wallTile.y !== 0, JSON.stringify(wallTile || {}));
  check('el venue tiene «arcade» sobre el piso', !!arcadeTile, JSON.stringify(arcadeTile || {}));

  // ── 2) tocar la pared abre el popup (0.9.3: acercarse primero — proximidad) ──
  await walkNear(pageA, wallTile);
  let wallPt = null;
  for (let i = 0; i < 40 && !wallPt; i++) {
    wallPt = await pageA.evaluate(() => {
      const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
      const d = window.__vpp?.engine?.wallDebug?.();
      return r && d?.screen ? { x: r.x + d.screen.x, y: r.y + d.screen.y } : null;
    });
    if (!wallPt) await wait(200);
  }
  await pageA.mouse.click(wallPt.x, wallPt.y);
  await pageA.waitForSelector('#wallOverlay:not([hidden])', { timeout: 4000 });
  check('tocar la pared abre el popup para escribir', true);
  await pageA.fill('#wallInput', 'BUENAS a la fiesta!');
  const count = await pageA.textContent('#wallCount');
  check('el contador de caracteres avanza (19/60)', (count || '').startsWith('19/'), count);
  await pageA.click('#wallSubmit');
  await pageA.waitForFunction(() => document.querySelector('#wallOverlay')?.hidden === true, null, { timeout: 4000 });
  check('publicar cierra el popup', true);

  // ── 3) el mensaje quedó en la pared (live + debug) ──
  let wallText = '';
  for (let i = 0; i < 40; i++) {
    wallText = await pageA.evaluate(() => window.__vpp?.engine?.wallDebug?.().text || '');
    if (wallText.includes('BUENAS')) break;
    await wait(200);
  }
  check('la pared muestra el mensaje (wall.message)', wallText.includes('BUENAS'), wallText);
  await pageA.screenshot({ path: '/tmp/shot-wall-message.png' });

  // ── 3b) un segundo cliente lo recibe al entrar (wall.state) ──
  const pageB = await mkPage('B');
  await enterParty(pageB, 'ParedDos');
  await redeem(pageB, codeB);
  let bText = '';
  for (let i = 0; i < 60; i++) {
    bText = await pageB.evaluate(() => window.__vpp?.engine?.wallDebug?.().text || '');
    if (bText.includes('BUENAS')) break;
    await wait(250);
  }
  check('B recibe el historial de la pared al entrar (wall.state)', bText.includes('BUENAS'), bText);
  // el spawn quedó pegado al arcade: alejar a B antes de cerrar, si no su avatar
  // residual tapa el tap de §4 (los avatares ganan prioridad sobre los decorados)
  await pageB.evaluate(() => window.__vpp?.engine?.debugWalkTo?.(2, 10));
  await pageB.waitForFunction(() => (window.__vpp?.engine?.getSelfTile?.().x || 99) < 9, null, { timeout: 12000 }).catch(() => {});
  await pageB.close();

  // ── 4) tocar la máquina abre la ventana arcade sin decoración (0.9.3: acercarse — proximidad) ──
  await walkNear(pageA, arcadeTile);
  let arcadePt = null;
  for (let i = 0; i < 40 && !arcadePt; i++) {
    arcadePt = await pageA.evaluate(t => {
      const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
      const pt = window.__vpp?.engine?.arcadeScreenAt?.(t.x, t.y);
      return r && pt ? { x: r.x + pt.x, y: r.y + pt.y } : null;
    }, arcadeTile);
    if (!arcadePt) await wait(200);
  }
  await pageA.mouse.click(arcadePt.x, arcadePt.y);
  await pageA.waitForSelector('#arcadeOverlay:not([hidden])', { timeout: 4000 });
  check('tocar la máquina abre la ventana Arcade', true);
  const frameSrc = await pageA.getAttribute('#arcadeFrame', 'src');
  check('la ventana carga el juego configurado (/games/arcade-demo.html)', frameSrc === '/games/arcade-demo.html', frameSrc);
  // el juego corre dentro del iframe (sandbox allow-scripts, origen opaco):
  // se verifica por la consola que emite el juego al arrancar
  for (let i = 0; i < 40 && !gameConsoleSeen; i++) await wait(200);
  check('el juego NEON SHIFT arranca dentro del iframe (consola)', gameConsoleSeen);
  await pageA.screenshot({ path: '/tmp/shot-arcade.png' });
  await pageA.keyboard.press('Escape');
  await pageA.waitForFunction(() => document.querySelector('#arcadeOverlay')?.hidden === true, null, { timeout: 4000 });
  check('Esc cierra la ventana Arcade', true);

  await pageA.screenshot({ path: '/tmp/shot-stage11.png' });
} finally {
  try { server.kill('SIGKILL'); } catch {}
  await browser.close();
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
if (failed.length) {
  console.log('FALLARON:\n' + failed.map(([n]) => ' - ' + n).join('\n'));
  process.exit(1);
}
console.log('E2E etapa 11: OK 🖊️🕹️');
process.exit(0);
