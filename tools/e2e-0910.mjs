/** E2E — 0.9.10: orden Z + capa frontal, tap-to-sit, PNG en objetos, placeholder del chat.
 *  Uso: node tools/e2e-0910.mjs (CHROME_EXE opcional; si no, headless shell) */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { walkNear, waitEngine } from './e2e-near.mjs';
import { fileURLToPath } from 'node:url';

const PORT = 23000 + Math.floor(Math.random() * 3000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e910-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-0910-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };

const startServer = () => {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, UPLOAD_DIR: path.join(STORAGE, 'uploads'), ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  return child;
};
const waitHealth = async () => { for (let i = 0; i < 120; i++) { try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {} await wait(250); } return false; };
// el shutdown gracioso tarda varios segundos (aviso de reinicio): esperar muerte real,
// si no el nuevo proceso no bindea y los reads pegan contra el servidor viejo
const waitDead = async () => { for (let i = 0; i < 80; i++) { try { await fetch(`${BASE}/healthz`); } catch { return true; } await wait(250); } return false; };
const restartServer = async () => {
  server.kill('SIGTERM');
  if (!(await waitDead())) { server.kill('SIGKILL'); await waitDead(); }
  server = startServer();
  if (!(await waitHealth())) throw new Error('no revivió tras reinicio');
};
const adminJson = (pp, body, method = 'GET') => fetch(BASE + pp, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: body ? JSON.stringify(body) : undefined }).then(r => r.json());
const pubJson = pp => fetch(BASE + pp).then(r => r.json());

// PNG sólido_RGBA (colorType 6) u opaco_RGB (colorType 2, sin tRNS) — fixtures mínimos con CRC32 real
const pngChunk = (type, data) => {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([t, data])) >>> 0, 0);
  return Buffer.concat([len, t, data, crc]);
};
const solidPng = (w, h, rgb, colorType = 6) => {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const ch = colorType === 6 ? 4 : 3;
  const row = Buffer.alloc(1 + w * ch, 0);
  for (let x = 0; x < w; x++) { row[1 + x * ch] = rgb[0]; row[1 + x * ch + 1] = rgb[1]; row[1 + x * ch + 2] = rgb[2]; if (ch === 4) row[1 + x * ch + 3] = 255; }
  const comp = zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => row)));
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', comp), pngChunk('IEND', Buffer.alloc(0))]);
};

// conteo de píxeles en un canvas horneado ('bg'|'fg'): { hit, opaque, w, h, avg }
const sampleCanvas = (page, layer, match) => page.evaluate(({ layer, match }) => {
  const cv = window.__vpp?.engine?.world?.[layer];
  if (!cv) return null;
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let hit = 0, opaque = 0, sR = 0, sG = 0, sB = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 8) opaque++;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (r >= match.r[0] && r <= match.r[1] && g >= match.g[0] && g <= match.g[1] && b >= match.b[0] && b <= match.b[1]) {
      hit++; sR += r; sG += g; sB += b;
    }
  }
  return { hit, opaque, w: cv.width, h: cv.height, avg: hit ? [sR / hit, sG / hit, sB / hit] : null };
}, { layer, match });
const waitCount = (page, layer, match, want, cmp = 'gt0', timeout = 15000) => page.waitForFunction(({ layer, match, want, cmp }) => {
  const cv = window.__vpp?.engine?.world?.[layer];
  if (!cv) return false;
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let hit = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (r >= match.r[0] && r <= match.r[1] && g >= match.g[0] && g <= match.g[1] && b >= match.b[0] && b <= match.b[1]) hit++;
  }
  return cmp === 'gt0' ? hit > 0 : hit === want;
}, { layer, match, want, cmp }, { timeout, polling: 600 }).then(() => true).catch(() => false);

// tinte multiply esperado: lerp(c, c*t/255, s)
const tinted = (c, tint, s) => c.map((v, i) => v + ((v * tint[i]) / 255 - v) * s);
const hexRgb = hex => { const m = /^#?([0-9a-f]{6})$/i.exec(hex); const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const range = (v, tol = 14) => [Math.max(0, Math.round(v - tol)), Math.min(255, Math.round(v + tol))];

let server = startServer();
if (!(await waitHealth())) throw new Error('el servidor no arrancó');
const gen = await adminJson('/admin/codes/generate', { count: 2, role: 'attendee', maxUses: 1, prefix: 'E910' }, 'POST');
const [codeA] = gen.codes.map(c => c.code);

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const mkPage = async name => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log(`   [${name} pageerror]`, String(e).slice(0, 200)));
  return page;
};
const pageA = await mkPage('A');

const enterParty = async (page, name) => {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', name);
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
};
const redeem = async (page, code) => {
  for (let i = 0; i < 40; i++) {
    const ok = await page.evaluate(() => !!window.__vpp?.engine?.getBoothScreen?.());
    if (ok) break;
    await wait(200);
  }
  await walkNear(page, await page.evaluate(() => window.__vpp?.engine?.boothTile));
  const pt = await page.evaluate(() => {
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
  await enterParty(pageA, 'DiezNueve');
  await redeem(pageA, codeA);
  await pageA.waitForFunction(() => window.__vpp?.engine?.roomId === 'venue', null, { timeout: 10000 });
  await wait(1500); // bake inicial

  // tema del venue para predecir el tinte
  const lay0 = (await adminJson('/admin/room-layout/venue')).layout;
  const theme = lay0.theme || {};
  const tint = hexRgb(theme.ambientTint || '#2d1f4e');
  const tstr = theme.ambientStrength ?? 0.35;
  const M = {
    red: { r: range(tinted([255, 0, 0], tint, tstr)[0]), g: [0, 24], b: [0, 24] },
    blue: { r: [0, 24], g: [0, 24], b: range(tinted([0, 0, 255], tint, tstr)[2]) },
    green: { r: [0, 24], g: range(tinted([0, 255, 0], tint, tstr)[1]), b: [0, 44] },
    png: (() => { const e = tinted([250, 10, 200], tint, tstr); return { r: range(e[0]), g: [0, 30], b: range(e[2]) }; })(),
  };

  // baseline: la sala fresca no contiene los colores de prueba
  for (const [name, m] of Object.entries(M)) {
    const s = await sampleCanvas(pageA, 'bg', m);
    check(`baseline bg sin ${name}`, s && s.hit === 0, `hit=${s?.hit}`);
  }
  const fg0 = await sampleCanvas(pageA, 'fg', { r: [0, 255], g: [0, 255], b: [0, 255] });
  check('fg fresco: canvas totalmente transparente', fg0 && fg0.opaque === 0, `opaque=${fg0?.opaque}`);

  // tile libre (sin decor a Chebyshev ≤ 1), el más despejado
  const freeTile = async () => {
    const lay = (await adminJson('/admin/room-layout/venue')).layout;
    const dec = lay.decoration || [];
    let best = null, bestD = -1;
    for (let y = 2; y < 18; y++) for (let x = 2; x < 22; x++) {
      const dmin = Math.min(...dec.map(d => Math.max(Math.abs(d.x - x), Math.abs(d.y - y))), 99);
      if (dmin >= 2 && dmin > bestD) { bestD = dmin; best = { x, y }; }
    }
    return best;
  };
  const solidDef = (id, hex, extra = {}) => ({
    id, name: id, width: 6, height: 6, layer: 'above_floor', walkable: true,
    palette: [hex], pixels: Array.from({ length: 6 }, () => Array(6).fill(0)), ...extra,
  });

  // ── A1. orden Z: mismo tile, gana el z mayor ──
  const T = await freeTile();
  check('hay tile despejado para la prueba Z', !!T, JSON.stringify(T));
  let pool = await pubJson('/assets/objects-pool.json');
  pool.objects.push(solidDef('zt_red', '#ff0000', { z: 5 }), solidDef('zt_blue', '#0000ff', { z: -5 }));
  check('PUT pool con par Z', (await adminJson('/admin/objects-pool', { pool }, 'PUT'))?.ok === true);
  let lay = (await adminJson('/admin/room-layout/venue')).layout;
  lay.decoration.push({ spriteId: 'zt_red', x: T.x, y: T.y }, { spriteId: 'zt_blue', x: T.x, y: T.y });
  check('PUT layout con par Z en el mismo tile', (await adminJson('/admin/room-layout/venue', { layout: lay }, 'PUT'))?.ok === true);
  check('z=5 tapa a z=-5 (rojo visible)', await waitCount(pageA, 'bg', M.red, 0));
  const blueHidden = await sampleCanvas(pageA, 'bg', M.blue);
  check('z=-5 queda oculto (azul ausente)', blueHidden.hit === 0, `hit=${blueHidden.hit}`);
  pool = await pubJson('/assets/objects-pool.json');
  for (const o of pool.objects) {
    if (o.id === 'zt_red') o.z = -5;
    if (o.id === 'zt_blue') o.z = 5;
  }
  await adminJson('/admin/objects-pool', { pool }, 'PUT');
  check('z invertido (azul visible)', await waitCount(pageA, 'bg', M.blue, 0));
  const redHidden = await sampleCanvas(pageA, 'bg', M.red);
  check('z invertido (rojo ausente)', redHidden.hit === 0, `hit=${redHidden.hit}`);

  // ── A2. drawInFront: va a fg, sin velo, con tinte ──
  const T2 = await freeTile();
  pool = await pubJson('/assets/objects-pool.json');
  pool.objects.push(solidDef('fg_sq', '#00ff00', { drawInFront: true }));
  await adminJson('/admin/objects-pool', { pool }, 'PUT');
  lay = (await adminJson('/admin/room-layout/venue')).layout;
  lay.decoration.push({ spriteId: 'fg_sq', x: T2.x, y: T2.y });
  await adminJson('/admin/room-layout/venue', { layout: lay }, 'PUT');
  check('front aparece en fg', await waitCount(pageA, 'fg', M.green, 0));
  const greenBg = await sampleCanvas(pageA, 'bg', M.green);
  check('front NO está en bg', greenBg.hit === 0, `hit=${greenBg.hit}`);
  const fgFull = await sampleCanvas(pageA, 'fg', { r: [0, 255], g: [0, 255], b: [0, 255] });
  const ratio = fgFull.opaque / (fgFull.w * fgFull.h);
  check('fg sin velo (opacos < 5%)', ratio < 0.05, `${(ratio * 100).toFixed(2)}%`);
  const fgAvg = (await sampleCanvas(pageA, 'fg', M.green)).avg;
  const expG = tinted([0, 255, 0], tint, tstr);
  const tintOk = fgAvg && Math.abs(fgAvg[0] - expG[0]) <= 5 && Math.abs(fgAvg[1] - expG[1]) <= 5 && Math.abs(fgAvg[2] - expG[2]) <= 5;
  check('fg con tinte ambiental exacto', tintOk, `avg=${fgAvg?.map(v => v.toFixed(0))} esp=${expG.map(v => v.toFixed(0))}`);

  // ── B. tap-to-sit desde cualquier lado ──
  lay = (await adminJson('/admin/room-layout/venue')).layout;
  lay.decoration.push({ spriteId: 'armchair', x: 12, y: 18 });
  await adminJson('/admin/room-layout/venue', { layout: lay }, 'PUT');
  await pageA.waitForFunction(() => (window.__vpp?.engine?.seatDebug?.seats?.() || []).some(s => s.x === 12 && s.y === 18), null, { timeout: 10000 });
  const tapChair = () => pageA.evaluate(() => {
    const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
    const s = window.__vpp?.engine?.seatScreenAt?.(12, 18);
    return r && s ? { x: r.x + s.x, y: r.y + s.y } : null;
  }).then(async pt => { await pageA.mouse.click(pt.x, pt.y); });
  const getSeat = () => pageA.evaluate(() => window.__vpp?.engine?.seatDebug?.getSeat?.() || null);
  const selfTile = () => pageA.evaluate(() => window.__vpp?.engine?.getSelfTile?.() || null);
  await walkNear(pageA, { x: 12, y: 18 }, { radius: 1 });
  const near1 = await selfTile();
  check('cerca de la silla (lado 1)', Math.max(Math.abs(near1.x - 12), Math.abs(near1.y - 18)) <= 1, JSON.stringify(near1));
  await tapChair();
  await pageA.waitForFunction(() => !!window.__vpp?.engine?.seatDebug?.getSeat?.(), null, { timeout: 5000 }).catch(() => {});
  let seat = await getSeat();
  check('tap sienta (lado 1)', !!seat && seat.x === 12 && seat.y === 18, JSON.stringify(seat));
  const arcOpen = await pageA.evaluate(() => { const el = document.querySelector('#arcadeOverlay'); return !!el && !el.hidden && el.offsetParent !== null; });
  check('el arcade vecino NO se abrió (closest-wins)', arcOpen === false);
  await tapChair(); // tap en tu silla = pararse
  await pageA.waitForFunction(() => !window.__vpp?.engine?.seatDebug?.getSeat?.(), null, { timeout: 5000 }).catch(() => {});
  check('tap en tu silla te para', (await getSeat()) === null);
  // otro lado explícito
  const sides = [{ x: 11, y: 18 }, { x: 13, y: 18 }, { x: 12, y: 17 }, { x: 12, y: 19 }];
  let sideOk = null;
  for (const s of sides) {
    await pageA.evaluate(([x, y]) => window.__vpp.engine.debugWalkTo(x, y), [s.x, s.y]);
    const arrived = await pageA.waitForFunction(([x, y]) => {
      const t = window.__vpp?.engine?.getSelfTile?.();
      return t && Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) < 0.6;
    }, [s.x, s.y], { timeout: 9000 }).then(() => true).catch(() => false);
    if (arrived) { sideOk = s; break; }
  }
  check('llegó al otro lado de la silla', !!sideOk, JSON.stringify(sideOk));
  await tapChair();
  await pageA.waitForFunction(() => !!window.__vpp?.engine?.seatDebug?.getSeat?.(), null, { timeout: 5000 }).catch(() => {});
seat = await getSeat();
  check('tap sienta (lado 2)', !!seat && seat.x === 12 && seat.y === 18, JSON.stringify(seat));
  await pageA.evaluate(() => window.__vpp.engine.seatDebug.stand());
  await pageA.evaluate(() => window.__vpp.engine.debugWalkTo(12, 15));
  await pageA.waitForFunction(() => {
    const t = window.__vpp?.engine?.getSelfTile?.();
    return t && Math.max(Math.abs(t.x - 12), Math.abs(t.y - 15)) < 1.2;
  }, null, { timeout: 15000 }).catch(() => {});
  await wait(1000); // cámara quieta: el tap usa las coords exactas de la silla
  const far = await selfTile();
  check('lejos de la silla (pero visible)', Math.max(Math.abs(far.x - 12), Math.abs(far.y - 18)) > 1, JSON.stringify(far));
  await tapChair();
  await wait(600);
  const toastFar = await pageA.evaluate(() => ({ t: document.querySelector('#toast')?.textContent || '', hidden: document.querySelector('#toast')?.hidden }));
  check('de lejos avisa y no sienta', /acerc/i.test(toastFar.t) && toastFar.hidden === false && (await getSeat()) === null, (toastFar.hidden ? '(oculto) ' : '') + (toastFar.t.slice(0, 50) || '(sin toast)'));

  // ── C. PNG en objetos ──
  const rgba = solidPng(4, 4, [250, 10, 200], 6);
  const upRes = await fetch(BASE + '/admin/objects/image?name=e2e.png', { method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN }, body: rgba });
  const up = await upRes.json();
  check('upload PNG por API', upRes.ok && up.image?.width === 4 && up.image?.height === 4, up.image?.url || JSON.stringify(up).slice(0, 80));
  const T3 = await freeTile();
  pool = await pubJson('/assets/objects-pool.json');
  pool.objects.push({ id: 'png_sq', name: 'png sq', width: 4, height: 4, layer: 'above_floor', walkable: true, image: up.image.url });
  check('PUT pool con def imagen', (await adminJson('/admin/objects-pool', { pool }, 'PUT'))?.ok === true);
  lay = (await adminJson('/admin/room-layout/venue')).layout;
  lay.decoration.push({ spriteId: 'png_sq', x: T3.x, y: T3.y });
  check('PUT layout con PNG', (await adminJson('/admin/room-layout/venue', { layout: lay }, 'PUT'))?.ok === true);
  check('PNG se hornea en la sala', await waitCount(pageA, 'bg', M.png, 0));

  // UI del editor: login, preview, upload válido e inválido, guardar
  const ob = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'es-AR' })).newPage();
  ob.on('pageerror', e => console.log('   [objetos pageerror]', String(e).slice(0, 200)));
  await ob.goto(BASE + '/objetos.html', { waitUntil: 'domcontentloaded' });
  await ob.waitForSelector('#loginView:not([hidden])', { timeout: 8000 });
  await ob.fill('#tokenInput', ADMIN);
  await ob.click('#loginBtn');
  await ob.waitForSelector('#panelView:not([hidden])', { timeout: 8000 });
  await ob.waitForSelector('#objList .obj-item', { timeout: 6000 });
  await ob.locator('#objList .obj-item', { hasText: 'png_sq' }).click();
  check('editor muestra preview del PNG', await ob.locator('#pngPreviewWrap:not([hidden])').count() === 1);
  check('editor muestra dims del PNG', (await ob.textContent('#pngDims')).trim() === '4×4');
  check('título del canvas en modo PNG', /PNG/.test(await ob.textContent('#canvasTitle')));
  await ob.locator('#objList .obj-item', { hasText: 'plant' }).click();
  await ob.waitForFunction(() => (document.querySelector('#objId')?.value || '') === 'plant', null, { timeout: 4000 });
  const opaque = solidPng(4, 4, [10, 20, 30], 2);
  await ob.setInputFiles('#pngFile', { name: 'opaco.png', mimeType: 'image/png', buffer: opaque });
  await ob.click('#pngUploadBtn');
  await ob.waitForFunction(() => /transparencia/i.test(document.querySelector('#pngStatus')?.textContent || ''), null, { timeout: 6000 }).catch(() => {});
  check('UI rechaza PNG sin alfa', /transparencia/i.test(await ob.textContent('#pngStatus')), (await ob.textContent('#pngStatus')).slice(0, 60));
  await ob.setInputFiles('#pngFile', { name: 'ok.png', mimeType: 'image/png', buffer: rgba });
  await ob.click('#pngUploadBtn');
  await ob.waitForFunction(() => !document.querySelector('#pngPreviewWrap')?.hidden, null, { timeout: 6000 });
  check('UI sube PNG válido (preview)', true);
  check('tamaño bloqueado en modo PNG', await ob.locator('#objWidth').isDisabled());
  await ob.click('#saveBtn');
  await ob.waitForFunction(() => /guardad|✓|No se pudo/i.test(document.querySelector('#saveStatus')?.textContent || ''), null, { timeout: 8000 });
  const saveTxt = await ob.textContent('#saveStatus');
  check('pool guardado desde UI', saveTxt.includes('✓'), saveTxt.slice(0, 70));
  pool = await pubJson('/assets/objects-pool.json');
  const plant = pool.objects.find(o => o.id === 'plant');
  check('pool persiste image de plant', !!plant?.image?.startsWith('/assets/uploads/img-'), plant?.image || '(sin image)');

  // ── D. placeholder + migración ──
  const ph = await pageA.evaluate(() => document.querySelector('#chatInput')?.placeholder || '');
  check('placeholder sin el alcance', ph === 'Escribí algo…', ph);
  // validatePatch ignora ui.strings.* → el texto viejo se planta directo en storage (servidor parado)
  const OLD_PH = 'Escribí algo… (se escucha a 3 bloques)';
  server.kill('SIGTERM');
  if (!(await waitDead())) { server.kill('SIGKILL'); await waitDead(); }
  const cfgPath = path.join(STORAGE, 'config.json');
  const stored = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  stored.ui = stored.ui || {};
  stored.ui.strings = { ...(stored.ui.strings || {}), chatPlaceholder: OLD_PH };
  fs.writeFileSync(cfgPath, JSON.stringify(stored));
  const vOld = stored.version;
  server = startServer();
  if (!(await waitHealth())) throw new Error('no revivió tras reinicio');
  const after = await pubJson('/api/config');
  check('migración: placeholder viejo → nuevo', after.ui?.strings?.chatPlaceholder === 'Escribí algo…', after.ui?.strings?.chatPlaceholder);
  check('migración suma versión', after.configVersion === vOld + 1, `v${vOld} → v${after.configVersion}`);
  await restartServer();
  const again = await pubJson('/api/config');
  check('migración idempotente (texto+versión estables)', again.ui?.strings?.chatPlaceholder === 'Escribí algo…' && again.configVersion === vOld + 1, `v${again.configVersion}`);
} finally {
  try { server.kill('SIGKILL'); } catch {}
  await browser.close().catch(() => {});
}
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
for (const [n] of failed) console.log(' - FALLÓ:', n);
process.exitCode = failed.length ? 1 : 0;
