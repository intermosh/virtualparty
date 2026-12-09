/** E2E — 0.9.12: columna de colores rápidos (paint) + botón Backup (.zip con fecha).
 *  Uso: node tools/e2e-0912.mjs (CHROME_EXE opcional; si no, headless shell) */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const PORT = 25000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e912-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-0912-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };

const startServer = () => spawn(process.execPath, ['src/server.js'], {
  cwd: SERVER_DIR,
  env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, UPLOAD_DIR: path.join(STORAGE, 'uploads'), ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const server = startServer();
const waitHealth = async () => { for (let i = 0; i < 120; i++) { try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {} await wait(250); } return false; };
const adminFetch = (pp, opts = {}) => fetch(BASE + pp, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + ADMIN } });
const adminJson = (pp, body, method = 'GET') => adminFetch(pp, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(r => r.json());
const pubJson = pp => fetch(BASE + pp).then(r => r.json());

// fixture PNG RGBA mínimo con CRC32 real
const pngChunk = (type, data) => {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])) >>> 0, 0);
  return Buffer.concat([len, t, data, crc]);
};
const solidPng = (w, h, rgb) => {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.alloc(1 + w * 4, 0);
  for (let x = 0; x < w; x++) { row[1 + x * 4] = rgb[0]; row[1 + x * 4 + 1] = rgb[1]; row[1 + x * 4 + 2] = rgb[2]; row[1 + x * 4 + 3] = 255; }
  const comp = zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => row)));
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', comp), pngChunk('IEND', Buffer.alloc(0))]);
};

if (!(await waitHealth())) throw new Error('el servidor no arrancó');
const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-AR', acceptDownloads: true })).newPage();
page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 250)));
const loginOb = async () => {
  await page.goto(BASE + '/objetos.html', { waitUntil: 'domcontentloaded' });
  const panel = await page.waitForSelector('#panelView:not([hidden])', { timeout: 3000 }).then(() => true).catch(() => false);
  if (panel) return;
  await page.waitForSelector('#loginView:not([hidden])', { timeout: 8000 });
  await page.fill('#tokenInput', ADMIN);
  await page.click('#loginBtn');
  await page.waitForSelector('#panelView:not([hidden])', { timeout: 8000 });
};
const palRows = () => page.$$eval('#paletteList .pal-row', els => els.length);
const brushLabel = () => page.textContent('#brushLabel').then(t => (t || '').trim());
const dirtyPill = () => page.textContent('#dirtyPill').then(t => (t || '').trim());
const selectObj = async id => {
  await page.locator('#objList .obj-item', { hasText: id }).click();
  await page.waitForFunction(exp => (document.querySelector('#objId')?.value || '') === exp, id, { timeout: 4000 });
};
const cellCenter = (cx, cy) => page.evaluate(([cx, cy]) => {
  const cv = document.querySelector('#pixelCanvas');
  const r = cv.getBoundingClientRect();
  const w = Number(document.querySelector('#objWidth').value), h = Number(document.querySelector('#objHeight').value);
  return { x: r.x + r.width * (cx + 0.5) / w, y: r.y + r.height * (cy + 0.5) / h };
}, [cx, cy]);
const cellPixel = (cx, cy) => page.evaluate(([cx, cy]) => {
  const cv = document.querySelector('#pixelCanvas');
  const w = Number(document.querySelector('#objWidth').value), h = Number(document.querySelector('#objHeight').value);
  const d = cv.getContext('2d').getImageData(Math.floor((cx + 0.5) * cv.width / w), Math.floor((cy + 0.5) * cv.height / h), 1, 1).data;
  return [d[0], d[1], d[2], d[3]];
}, [cx, cy]);

try {
  await loginOb();
  await page.waitForSelector('#objList .obj-item', { timeout: 6000 });
  await selectObj('plant');
  check('plant en modo píxel (sin preview PNG)', await page.locator('#pngPreviewWrap:not([hidden])').count() === 0);

  // ── A. columna de colores rápidos ──
  check('columna con 32 cuadraditos', await page.locator('#swatchCol .sw').count() === 32);
  const n0 = await palRows();
  check('paleta seed de plant', n0 === 5, `filas=${n0}`);
  await page.locator('#swatchCol .sw[title="#ffffff"]').click();
  check('clic en color existente cambia el pincel', (await brushLabel()).startsWith('#1 '), await brushLabel());
  check('clic en color existente NO ensucia', (await dirtyPill()) === 'sin cambios', await dirtyPill());
  check('cuadradito activo marcado', await page.locator('#swatchCol .sw.active[title="#ffffff"]').count() === 1);
  await page.locator('#swatchCol .sw[title="#8b5cf6"]').click();
  check('clic en color nuevo lo agrega a la paleta', (await palRows()) === n0 + 1, `filas=${await palRows()}`);
  check('pincel en el color nuevo', (await brushLabel()).startsWith('#5 '), await brushLabel());
  check('agregar color ensucia', (await dirtyPill()) === 'cambios sin guardar', await dirtyPill());

  // pintar de verdad con el color nuevo
  const before = await cellPixel(0, 0);
  const pt = await cellCenter(0, 0);
  await page.mouse.click(pt.x, pt.y);
  await wait(400);
  const after = await cellPixel(0, 0);
  check('pinta la celda con el violeta', after.join(',') === '139,92,246,255', `antes=${before} después=${after}`);
  await page.click('#undoBtn');
  await wait(300);
  check('deshacer revierte el píxel', (await cellPixel(0, 0)).join(',') === before.join(','), `ahora=${await cellPixel(0, 0)}`);
  await page.click('#undoBtn');
  await wait(300);
  check('deshacer quita el color agregado', (await palRows()) === n0, `filas=${await palRows()}`);

  // Paleta existente intacta: su propio «＋ Color» sigue andando
  await page.click('#addColorBtn');
  const rowsAfterAdd = await palRows();
  const lastColor = await page.$$eval('#paletteList input[type=color]', els => els.map(e => e.value.toLowerCase()).pop());
  check('＋ Color de la Paleta intacto', rowsAfterAdd === n0 + 1 && lastColor === '#ffffff', `filas=${rowsAfterAdd} último=${lastColor}`);

  // persistencia: guardar + releer del servidor
  await page.click('#saveBtn');
  await page.waitForFunction(() => /✓/.test(document.querySelector('#saveStatus')?.textContent || ''), null, { timeout: 8000 });
  const pool = await pubJson('/assets/objects-pool.json');
  const plant = pool.objects.find(o => o.id === 'plant');
  check('paleta editada persiste en el servidor', plant?.palette?.length === n0 + 1, `len=${plant?.palette?.length}`);

  // modo PNG: columna apagada
  const upRes = await adminFetch('/admin/objects/image?name=b.png', { method: 'POST', body: solidPng(4, 4, [10, 200, 60]) });
  const up = await upRes.json();
  const doc = (await adminJson('/admin/objects-pool')).pool;
  doc.objects.push({ id: 'png_b', name: 'png b', width: 4, height: 4, layer: 'above_floor', walkable: true, image: up.image.url });
  check('PUT pool con def imagen', (await adminJson('/admin/objects-pool', { pool: doc }, 'PUT'))?.ok === true);
  await loginOb();
  await page.waitForSelector('#objList .obj-item', { timeout: 6000 });
  await selectObj('png_b');
  check('en modo PNG la columna se apaga', await page.locator('#swatchCol.off').count() === 1);
  check('en modo PNG los 32 están deshabilitados', await page.locator('#swatchCol .sw:disabled').count() === 32);

  // ── B. backup ──
  const today = new Date().toISOString().slice(0, 10);
  const bk = await adminFetch('/admin/backup');
  const bkBuf = Buffer.from(await bk.arrayBuffer());
  check('GET /admin/backup 200 + zip', bk.ok && (bk.headers.get('content-type') || '').includes('application/zip'), bk.status);
  check('filename con fecha de hoy', (bk.headers.get('content-disposition') || '').includes(`ciberdelia-backup-${today}.zip`), bk.headers.get('content-disposition'));
  check('magia PK + tamaño', bkBuf[0] === 0x50 && bkBuf[1] === 0x4b && bkBuf.length > 1000, `${bkBuf.length} B`);
  const bk401 = await fetch(BASE + '/admin/backup');
  check('sin token → 401', bk401.status === 401, bk401.status);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#backupBtn')]);
  const dlPath = path.join(STORAGE, 'ui-backup.zip');
  await dl.saveAs(dlPath);
  check('botón descarga el zip fechado', dl.suggestedFilename() === `ciberdelia-backup-${today}.zip`, dl.suggestedFilename());
  const dlBuf = fs.readFileSync(dlPath);
  check('descarga válida (PK)', dlBuf[0] === 0x50 && dlBuf[1] === 0x4b, `${dlBuf.length} B`);
  check('estado del botón confirma', (await page.textContent('#backupStatus')).includes('✓'), await page.textContent('#backupStatus'));
} finally {
  try { server.kill('SIGKILL'); } catch {}
  await browser.close().catch(() => {});
}
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
for (const [n] of failed) console.log(' - FALLÓ:', n);
process.exitCode = failed.length ? 1 : 0;
