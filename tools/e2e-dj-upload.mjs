/** E2E — consola DJ: subir módulo tracker propio desde el juego, persistencia en UPLOAD_DIR (volumen en prod).
 *  Uso: node tools/e2e-dj-upload.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile, MODFIXTURE } from './e2e-near.mjs';
import { fileURLToPath } from 'node:url';

const PORT = 27000 + Math.floor(Math.random() * 2500);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'dj-admin-token-e2e';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-dj-storage-'));
const UPLOADS = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-dj-uploads-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };

const server = spawn(process.execPath, ['src/server.js'], {
  cwd: SERVER_DIR,
  env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, UPLOAD_DIR: UPLOADS, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
const waitHealth = async () => { for (let i = 0; i < 120; i++) { try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch {} await wait(250); } return false; };
const adminApi = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: JSON.stringify(body) }).then(r => r.json());

try {
  if (!(await waitHealth())) throw new Error('el servidor no arrancó');
  const gen = await adminApi('/admin/codes/generate', { count: 1, role: 'dj', maxUses: 1, prefix: 'DJ' });
  const djCode = gen.codes[0].code;
  console.log('código DJ:', djCode);

  const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 200)));

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', 'DjE2E');
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });

  // canjear código DJ en la ventanita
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
  await page.fill('#redeemInput', djCode);
  await page.click('#redeemSubmit');
  await page.waitForSelector('#redeemOverlay[hidden]', { timeout: 8000 }).catch(() => {});
  await wait(600);

  // DJ console visible solo para rol DJ
  await page.waitForSelector('#djBtn:not([hidden])', { timeout: 8000 });
  check('botón DJ visible para rol DJ', true);
  await page.click('#djBtn');
  check('consola DJ se abre', await page.isVisible('#djConsole'));

  // ── backend: /upload sin credencial → 401; con token basura → 401; con admin → 200 ──
  // 0.9.0+: se suben módulos tracker (el MP3 quedó detrás del flag legacyAudioEnabled)
  const modBytes = fs.readFileSync(MODFIXTURE);
  const noAuth = await fetch(`${BASE}/upload?name=no-auth.mod`, { method: 'POST', body: modBytes });
  check('sin credencial → 401', noAuth.status === 401, 'status=' + noAuth.status);
  const badAuth = await fetch(`${BASE}/upload?name=bad-auth.mod`, { method: 'POST', headers: { Authorization: 'Bearer token-basura-000' }, body: modBytes });
  check('credencial inválida → 401', badAuth.status === 401, 'status=' + badAuth.status);
  const adminUp = await fetch(`${BASE}/upload?name=admin-path.mod`, { method: 'POST', headers: { Authorization: 'Bearer ' + ADMIN }, body: modBytes });
  check('token admin sigue funcionando → 2xx', adminUp.status >= 200 && adminUp.status < 300, 'status=' + adminUp.status);
  const adminTrack = await adminUp.json().catch(() => null);
  if (adminUp.ok && adminTrack?.id) await adminApi('/admin/tracks/remove', { id: adminTrack.id }).catch(() => {});

  // subir módulo como DJ (rol con cap audio.upload) → NO debe pedir token; sube con la sesión
  await page.setInputFiles('#djUploadInput', { name: 'mi pista demo.mod', mimeType: 'audio/mod', buffer: modBytes });
  await page.waitForFunction(() => /subido/i.test(document.querySelector('#djUploadStatus')?.textContent || ''), null, { timeout: 8000 });
  check('DJ con rol sube sin pedir token admin', await page.isHidden('#djTokenRow'));
  const newTrack = await page.waitForSelector('.dj-track:has-text("mi pista demo")', { timeout: 4000 }).catch(() => null);
  check('la pista subida aparece en el catálogo', !!newTrack);

  // archivo persistido en UPLOAD_DIR (lo que en prod es el volumen /data/uploads)
  const filesOnDisk = fs.readdirSync(UPLOADS).filter(f => f.endsWith('.mod'));
  check('archivos escritos en UPLOAD_DIR (admin + DJ)', filesOnDisk.length === 2, filesOnDisk.join(','));
  const manifest = JSON.parse(fs.readFileSync(path.join(UPLOADS, 'uploads.json'), 'utf8'));
  check('manifiesto registra la pista', Array.isArray(manifest.tracks) && manifest.tracks.some(t => t.name === 'mi pista demo'));

  // reproducirla desde el catálogo → estado playing
  await newTrack.click();
  await page.waitForFunction(() => /Sonando/.test(document.querySelector('#djStatus')?.textContent || ''), null, { timeout: 6000 }).catch(() => {});
  check('la pista subida suena en la sala', /Sonando/.test(await page.textContent('#djStatus')), (await page.textContent('#djStatus')) || '');

  // ⏹ parar → En silencio
  await page.click('#djStop');
  await page.waitForFunction(() => /En silencio/.test(document.querySelector('#djStatus')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  check('⏹ parar silencia la sala', /En silencio/.test(await page.textContent('#djStatus')));

  // play retoma la misma pista desde el principio
  await page.click('#djPlayPause');
  await page.waitForFunction(() => /Sonando/.test(document.querySelector('#djStatus')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  check('⏯ play retoma la pista', /Sonando/.test(await page.textContent('#djStatus')));

  // 🔁 loop toggle: apaga y lo vuelve a encender
  await page.click('#djLoop');
  await wait(300);
  const loopOff = await page.getAttribute('#djLoop', 'aria-pressed');
  await page.click('#djLoop');
  await wait(300);
  const loopOn = await page.getAttribute('#djLoop', 'aria-pressed');
  check('🔁 loop alterna ON/OFF', loopOff === 'false' && loopOn === 'true', `off=${loopOff} on=${loopOn}`);

  await browser.close();
} finally {
  try { server.kill('SIGKILL'); } catch {}
}
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
process.exit(failed.length ? 1 : 0);
