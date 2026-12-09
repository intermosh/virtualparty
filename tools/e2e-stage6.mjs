/** E2E de navegador (Playwright) — etapa 6: audio del DJ.
 *  Golden path: DJ canjea → consola → pone pista → los dos oyen →
 *  pause/play/skip sincronizados → chips 🎧 / 🔊 visibles → screenshots.
 *  Levanta su PROPIO servidor con storage aislado en :3128 (no toca el :3000 del preview).
 *  Uso: node tools/e2e-stage6.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile, uploadModule, MODFIXTURE } from './e2e-near.mjs';

const PORT = 3128;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e2e-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e6-'));
const UPLOADS = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e6-up-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const DOCS = '/tmp';
const suffix = Date.now().toString(36).slice(-4);
const NAME_DJ = 'DjRafi' + suffix, NAME_AT = 'Tito' + suffix;
console.log('players:', NAME_DJ, '(dj) ·', NAME_AT, '(attendee)');

let server = null;
const startServer = async () => {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1', UPLOAD_DIR: UPLOADS },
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
  server = null;
};
const results = [];
const ok = (name, cond) => { results.push([name, !!cond]); console.log(`${cond ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const admin = (path, body, method = 'POST') => fetch(BASE + path, {
  method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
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
const boothClick = async page => {
  // acercarse a la boletería (0.9.5: abre de lejos, cerca se ve mejor)
  await walkNear(page, await engineTile(page, 'boothTile'));
  const pt = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas').getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return b ? { x: r.x + b.x, y: r.y + b.y } : null;
  });
  if (pt) await page.mouse.click(pt.x, pt.y);
  return !!pt;
};
const redeem = async (page, code) => {
  const clicked = await boothClick(page);
  if (!clicked) throw new Error('no se pudo clickear la ventanita ENTRADAS');
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 4000 });
  await page.fill('#redeemInput', code);
  await page.click('#redeemSubmit');
  await page.waitForSelector('#redeemOverlay[hidden]', { timeout: 8000 }).catch(() => {});
  await wait(900); // que el mundo monte el salón y llegue room.state
};
const audioState = page => page.evaluate(() => window.__vpp?.audio?.getState?.() || null);
const pollAudio = async (page, pred, timeoutMs = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = await audioState(page);
    if (st && pred(st)) return st;
    await wait(150);
  }
  return null;
};

try {
  await startServer();
  const djCode = (await (await admin('/admin/codes/generate', { count: 1, role: 'dj', maxUses: 1 })).json()).codes[0].code;
  const attCode = (await (await admin('/admin/codes/generate', { count: 1, role: 'attendee', maxUses: 1 })).json()).codes[0].code;

  // ── DJ ──
  const DJ = await mkPage();
  await fillCreator(DJ.page, NAME_DJ);
  await redeem(DJ.page, djCode);
  // el canje usa la ventanita de la calle (botón puerta). Esperar el salón:
  await DJ.page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });

  // ── attendee ──
  const AT = await mkPage();
  await fillCreator(AT.page, NAME_AT);
  await redeem(AT.page, attCode);

  // ── visibilidad del botón DJ según rol ──
  const djBtnDJ = await DJ.page.isVisible('#djBtn');
  const djBtnAT = await AT.page.isVisible('#djBtn');
  ok('el botón 🎛️ solo lo ve el rol DJ', djBtnDJ && !djBtnAT);

  // ── la consola abre y lista pistas ──
  await DJ.page.click('#djBtn');
  await wait(600);
  const consoleOpen = await DJ.page.isVisible('#djConsole');
  ok('la consola del DJ abre', consoleOpen);
  // 0.9.1+: el catálogo arranca vacío — el DJ sube 2 módulos (fixture demo) como en el uso real
  await uploadModule(DJ.page, MODFIXTURE, 'pista-a.mod');
  await uploadModule(DJ.page, MODFIXTURE, 'pista-b.mod');
  const trackNames = await DJ.page.$$eval('#djTracks .dj-track', els => els.map(e => e.textContent));
  ok('la consola lista los módulos subidos', trackNames.some(n => /pista-a/i.test(n)) && trackNames.some(n => /pista-b/i.test(n)));

  // ── DJ pone pista-a ──
  const playBtnText = await DJ.page.textContent('#djStatus');
  ok('estado inicial: en silencio', /silencio/i.test(playBtnText || ''));
  await DJ.page.click('#djTracks .dj-track:first-child');
  const djPlaying = await pollAudio(DJ.page, s => s.playing === true);
  ok('el audio del DJ arranca (playing)', !!djPlaying);
  const atPlaying = await pollAudio(AT.page, s => s.playing === true, 5000);
  ok('el attendee también recibe la pista y suena', !!atPlaying && atPlaying.name === djPlaying?.name);

  // chips (waits explícitos: getState() marca playing antes de que play() resuelva)
  const chipDJ = await DJ.page.waitForSelector('#nowPlaying:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  const chipAT = await AT.page.waitForSelector('#nowPlaying:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  ok('el chip «🎧 now playing» aparece (DJ)', chipDJ);
  ok('el chip «🎧 now playing» aparece (attendee)', chipAT);
  const chipText = await AT.page.textContent('#nowPlayingText');
  ok('el chip muestra el nombre de la pista', /pista-a/i.test(chipText || ''));
  const energyAT = await AT.page.waitForFunction(() => window.__vpp?.audioEnergy === 1, null, { timeout: 6000 }).then(() => true).catch(() => false);
  ok('window.__vpp.audioEnergy = 1 (attendee)', energyAT);

  // si el navegador bloqueó el autoplay, usar el chip de desbloqueo (no debería pasar con la flag)
  if (await AT.page.isVisible('#audioUnlock')) {
    await AT.page.click('#audioUnlock');
    await pollAudio(AT.page, s => s.playing === true, 4000);
  }

  // ── pause sincroniza a todos ──
  await DJ.page.click('#djPlayPause');
  const djPaused = await pollAudio(DJ.page, s => s.status === 'paused', 4000);
  const atPaused = await pollAudio(AT.page, s => s.status === 'paused', 4000);
  ok('pause del DJ → ambos quedan en pausa', !!djPaused && !!atPaused);

  // ── resume ──
  await DJ.page.click('#djPlayPause');
  const djResumed = await pollAudio(DJ.page, s => s.status === 'playing', 4000);
  const atResumed = await pollAudio(AT.page, s => s.status === 'playing', 4000);
  ok('reanudar → ambos siguen al ritmo', !!djResumed && !!atResumed);

  // ── skip cambia la pista para todos ──
  const nameBefore = (await audioState(DJ.page))?.name;
  await DJ.page.click('#djSkip');
  const djNext = await pollAudio(DJ.page, s => s.playing === true && s.name !== nameBefore, 4000);
  ok('skip → suena otro tema (DJ)', !!djNext);
  const atNext = await pollAudio(AT.page, s => s.playing === true && s.name === djNext?.name, 4000);
  ok('skip → el attendee también salta al tema nuevo', !!atNext);

  // ── cerrar consola con Escape ──
  await DJ.page.keyboard.press('Escape');
  await wait(250);
  ok('Escape cierra la consola', await DJ.page.isHidden('#djConsole'));

  // restart: vuelve a offset 0
  await DJ.page.click('#djBtn'); // reabrir
  await wait(300);
  await DJ.page.click('#djRestart');
  const djRestart = await pollAudio(DJ.page, s => s.status === 'playing', 4000);
  ok('restart → sigue playing (offset reseteado, servidor)', !!djRestart);

  // ── screenshots de documentación ──
  try {
    // caminar en direcciones opuestas para que los avatares (y etiquetas) no se superpongan en la foto
    await DJ.page.mouse.click(620, 190);
    await AT.page.mouse.click(1100, 560);
    await wait(1600); // caminar primero: el clic en el canvas cierra la consola (click afuera)
    const consoleHidden = await DJ.page.evaluate(() => document.querySelector('#djConsole')?.hidden ?? true);
    if (consoleHidden) await DJ.page.click('#djBtn'); // recién ahora abrir la consola para la foto
    await wait(400);
    await DJ.page.screenshot({ path: path.join(DOCS, 'shot-audio-dj.png'), fullPage: false });
    await AT.page.screenshot({ path: path.join(DOCS, 'shot-audio-attendee.png') });
    console.log('   screenshots → /tmp/shot-audio-dj.png · /tmp/shot-audio-attendee.png');
  } catch (e) {
    console.log('   (screenshots omitidos: ' + e.message + ')');
  }

  await DJ.context.close();
  await AT.context.close();
  await browser.close();
} catch (e) {
  console.error('FATAL:', e);
  results.push(['e2e completo sin excepciones', false]);
  try { await browser.close(); } catch {}
}
await stopServer().catch(() => {});
fs.rmSync(STORAGE, { recursive: true, force: true });

const failed = results.filter(([, v]) => !v);
console.log(`\n══════════ E2E etapa 6: ${results.length - failed.length}/${results.length} OK ══════════`);
process.exit(failed.length ? 1 : 0);
