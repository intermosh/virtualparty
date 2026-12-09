/** E2E de navegador (Playwright) — etapa 10: reinicio del servidor (luz naranja, sin texto) + reconexión.
 *  1) crea sesión de invitado · 2) SIGTERM al servidor → luz naranja titilando (sin texto)
 *  3) re-spawn del servidor (mismo puerto y storage) → la página reconecta sola,
 *     la luz se apaga y el chip vuelve a «en línea».
 *  Uso: node tools/e2e-stage10.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 24000 + Math.floor(Math.random() * 6000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e2e10-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e10-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const DOCS = '/tmp';
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };

const startServer = () => {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1', RESTART_NOTICE_MS: '4000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.env.DEBUG && process.stdout.write('[srv] ' + d));
  child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  return child;
};
const waitHealth = async () => {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch { /* aún no */ }
    await wait(250);
  }
  return false;
};

let server = startServer();
if (!(await waitHealth())) throw new Error('el servidor no arrancó');

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, locale: 'es-AR' });
const page = await context.newPage();
page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 200)));
page.on('websocket', ws => ws.on('framereceived', f => {
  const s = String(f.payload);
  if (s.includes('restarting')) console.log('   [ws←]', s.slice(0, 120));
}));

try {
  // ── 1) onboarding → vista de juego conectada ──
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', 'E2E10');
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
  const connText = sel => page.evaluate(() => document.querySelector('#connText')?.textContent || '');
  for (let i = 0; i < 40 && !(await connText()).includes('en línea'); i++) await wait(250);
  check('sesión conectada (chip «en línea»)', (await connText()).includes('en línea'));

  // ── 2) SIGTERM → solo una luz naranja titilando (sin texto) ──
  const exitPromise = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  await page.waitForSelector('#restartDot:not([hidden])', { timeout: 6000 });
  check('la luz de reinicio (naranja) aparece tras SIGTERM', true);
  check('no hay anuncio de reinicio con texto', await page.evaluate(() => !document.getElementById('restartBanner')));
  await page.screenshot({ path: path.join(DOCS, 'shot-restart-dot.png') });

  // ── 3) el proceso muere al terminar el aviso ──
  await Promise.race([exitPromise, wait(8000)]);
  check('el proceso terminó tras el aviso', server.exitCode !== null || server.signalCode !== null);

  // ── 4) re-spawn con la MISMA storage: el cliente debe reconectar solo ──
  server = startServer();
  if (!(await waitHealth())) throw new Error('el servidor no volvió');
  let online = false;
  for (let i = 0; i < 80 && !online; i++) {
    online = (await connText()).includes('en línea');
    if (!online) await wait(250);
  }
  check('el cliente reconectó solo y volvió «en línea»', online);
  const dotGone = await page.evaluate(() => document.getElementById('restartDot')?.hidden === true);
  check('la luz de reinicio se apagó al reconectar', dotGone);
  const onStreet = await page.evaluate(() => !document.querySelector('#viewStreet')?.hidden);
  check('la sesión sobrevivió al reinicio (sin volver al creador)', onStreet);

  await page.screenshot({ path: path.join(DOCS, 'shot-reconnected.png') });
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
console.log('E2E etapa 10: OK 🛡️');
process.exit(0);
