/** E2E helper (0.9.3): caminar hasta quedar a `radius` (Chebyshev) del tile objeto.
 *  0.9.5: solo micrófono y arcades exigen proximidad (boletería y pared
 *  están exceptuados, pero igual conviene acercarse para tapearlos): este helper
 *  prueba candidatas en anillo (radio 1..2, dentro de la grilla) vía engine.debugWalkTo
 *  hasta quedar cerca. Devuelve true si llegó, false si agotó candidatas/tiempo.
 *  Uso:  import { walkNear } from './e2e-near.mjs';
 *        await walkNear(page, await page.evaluate(() => window.__vpp.engine.boothTile)); */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const wait = ms => new Promise(r => setTimeout(r, ms));

const NEAR_DIR = path.dirname(fileURLToPath(import.meta.url));
/** fixture .mod válido para subir como DJ (0.9.1+: el catálogo arranca vacío) */
export const MODFIXTURE = path.join(NEAR_DIR, '..', 'client', 'assets', 'tracks', 'ciberdelia-demo.mod');

/** Sube un módulo tracker por la UI del DJ y espera que aparezca en el catálogo. */
export async function uploadModule(page, absPath, name) {
  const buffer = fs.readFileSync(absPath);
  await page.setInputFiles('#djUploadInput', { name, mimeType: 'audio/mod', buffer });
  await page.waitForSelector(`.dj-track:has-text("${name.replace(/\.[^.]+$/, '')}")`, { timeout: 10000 });
}

export async function waitEngine(page, timeoutMs = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ready = await page.evaluate(() => !!window.__vpp?.engine?.getSelfTile?.());
    if (ready) return true;
    await wait(250);
  }
  return false;
}

export async function engineTile(page, name) {
  await waitEngine(page);
  return await page.evaluate(n => window.__vpp?.engine?.[n] || null, name);
}

export async function walkNear(page, obj, { radius = 2, timeoutMs = 30000 } = {}) {
  if (!obj || !Number.isFinite(obj.x) || !Number.isFinite(obj.y)) return false;
  await waitEngine(page);
  const dist = () => page.evaluate(o => {
    const s = window.__vpp?.engine?.getSelfTile?.();
    if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return 99;
    return Math.max(Math.abs(Math.round(s.x) - o.x), Math.abs(Math.round(s.y) - o.y));
  }, obj);
  if ((await dist()) <= radius) return true;
  const info = await page.evaluate(() => ({
    cols: window.__vpp?.engine?.getCols?.() || 0,
    rows: window.__vpp?.engine?.getRows?.() || 0,
  }));
  const cands = [];
  for (let r = 1; r <= 2; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = obj.x + dx, y = obj.y + dy;
        if (x >= 0 && y >= 0 && x < info.cols && y < info.rows) cands.push({ x, y });
      }
    }
  }
  const t0 = Date.now();
  for (const c of cands) {
    if (Date.now() - t0 > timeoutMs) break;
    await page.evaluate(p => window.__vpp?.engine?.debugWalkTo?.(p.x, p.y), c);
    const until = Date.now() + 6000;
    while (Date.now() < until) {
      if ((await dist()) <= radius) return true;
      await wait(250);
    }
  }
  return (await dist()) <= radius;
}
