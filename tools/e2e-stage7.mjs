/** E2E de navegador (Playwright) — etapa 7: pantalla gigante (surface video).
 *  El iframe de YouTube se STUBBEA con page.route (sin red): el stub dibuja un
 *  «video» fake (canvas ecualizador + ON AIR) y registra las llamadas de la API
 *  (playVideo/mute/setVolume/getPlayerState) para asertar sync y mezcla.
 *  Levanta su PROPIO servidor con storage aislado en :3130 (no toca el :3000).
 *  Uso: node tools/e2e-stage7.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile, uploadModule, MODFIXTURE } from './e2e-near.mjs';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e2e-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e7-'));
const UPLOADS = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e7-up-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const DOCS = '/tmp';
const suffix = Date.now().toString(36).slice(-4);
const NAME_A = 'Salon' + suffix, NAME_DJ = 'Dj' + suffix, NAME_M = 'Mobi' + suffix;

// ── stub del YouTube IFrame Player API (sin red) ──
const YT_STUB = `
window.__yt = { instances: [] };
window.YT = {
  PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
  Player: function (el, opts) {
    const inst = {
      opts, muted: false, volume: 100, state: 1, destroyed: false,
      setVolume(v) { this.volume = v; },
      getVolume() { return this.volume; },
      mute() { this.muted = true; },
      unMute() { this.muted = false; },
      playVideo() { this.state = 1; },
      pauseVideo() { this.state = 2; },
      stopVideo() { this.state = 2; },
      getPlayerState() { return this.state; },
      destroy() { this.destroyed = true; },
    };
    // «video» fake: canvas con ecualizador animado + ON AIR
    const cnv = document.createElement('canvas');
    cnv.width = 640; cnv.height = 360;
    cnv.style.cssText = 'width:100%;height:100%;display:block';
    el.appendChild(cnv);
    const g = cnv.getContext('2d');
    let t = 0;
    const bars = Array.from({ length: 26 }, (_, i) => 80 + 60 * Math.abs(Math.sin(i * 1.7)));
    const draw = () => {
      if (inst.destroyed) return;
      t += 0.09;
      const grad = g.createLinearGradient(0, 0, 0, 360);
      grad.addColorStop(0, '#0b1020'); grad.addColorStop(1, '#1b1040');
      g.fillStyle = grad; g.fillRect(0, 0, 640, 360);
      bars.forEach((base, i) => {
        const h = base * (0.55 + 0.45 * Math.abs(Math.sin(t * 1.4 + i * 0.55)));
        g.fillStyle = i % 3 === 0 ? '#22d3ee' : i % 3 === 1 ? '#f0abfc' : '#a78bfa';
        g.fillRect(18 + i * 23, 330 - h, 14, h);
      });
      g.fillStyle = '#f8fafc'; g.font = '800 30px system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText('ON AIR', 320, 120);
      g.fillStyle = '#22d3ee'; g.font = '600 16px system-ui, sans-serif';
      g.fillText('v i r t u a l   p a r t y', 320, 150);
      requestAnimationFrame(draw);
    };
    draw();
    window.__yt.instances.push(inst);
    setTimeout(() => { if (opts && opts.events && opts.events.onReady) opts.events.onReady({ target: inst }); }, 40);
    return inst;
  },
};
if (window.onYouTubeIframeAPIReady) { try { window.onYouTubeIframeAPIReady(); } catch (e) {} }
`;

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

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const mkPage = async (mobile = false) => {
  const context = await browser.newContext(mobile
    ? { viewport: { width: 390, height: 780 }, locale: 'es-AR', isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 200)));
  if (mobile) {
    // forzar pointer:coarse para el gate tap-to-load de forma determinista
    await page.addInitScript(() => {
      const orig = window.matchMedia.bind(window);
      window.matchMedia = q => {
        if (typeof q === 'string' && q.includes('coarse')) {
          return { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false };
        }
        return orig(q);
      };
    });
  }
  await page.route('https://www.youtube.com/iframe_api', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: YT_STUB }));
  await page.route('https://www.youtube.com/embed/**', route => route.abort());
  await page.route('https://www.youtube-nocookie.com/**', route => route.abort());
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
  // acercarse a la boletería (0.9.5: abre de lejos, cerca se ve mejor)
  await walkNear(page, await engineTile(page, 'boothTile'));
  let pt = null;
  for (let i = 0; i < 40 && !pt; i++) {
    pt = await page.evaluate(() => {
      const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
      const b = window.__vpp?.engine?.getBoothScreen?.();
      return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
    });
    if (!pt) await wait(200);
  }
  if (!pt) throw new Error('no se pudo clickear la ventanita ENTRADAS');
  await page.mouse.click(pt.x, pt.y);
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 4000 });
  await page.fill('#redeemInput', code);
  await page.click('#redeemSubmit');
  await page.waitForSelector('#redeemOverlay[hidden]', { timeout: 8000 }).catch(() => {});
  await wait(900);
};
const ytState = page => page.evaluate(() => (window.__yt?.instances || []).map(i => ({
  videoId: i.opts?.videoId ?? null,
  start: i.opts?.playerVars?.start ?? null,
  volume: i.volume,
  muted: i.muted,
  destroyed: i.destroyed,
  state: i.state,
})));
const pollYt = async (page, pred, timeoutMs = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = await ytState(page);
    if (pred(st)) return st;
    await wait(120);
  }
  return ytState(page);
};

try {
  await startServer();
  const gen = (role, n = 1) => admin('/admin/codes/generate', { count: n, role, maxUses: n, prefix: role.slice(0, 4).toUpperCase() }).then(r => r.json());
  const attCodes = (await gen('attendee', 2)).codes.map(c => c.code);
  const djCode = (await gen('dj')).codes[0].code;

  // ── VENUE (attendee) · STREET (guest) · MOBILE (attendee, coarse) ──
  const V = await mkPage();
  await fillCreator(V.page, NAME_A);
  await redeem(V.page, attCodes[0]);
  const S = await mkPage();
  await fillCreator(S.page, 'Guest' + suffix); // queda en la calle
  const M = await mkPage(true);
  await fillCreator(M.page, NAME_M);
  await redeem(M.page, attCodes[1]);

  // ── sin video configurado: la overlay está apagada ──
  ok('sin youtubeId: la pantalla está oculta', await V.page.isHidden('#bigScreen'));

  // ── admin pone un video: URL completa → ID normalizado + sync live-start ──
  const put = await admin('/admin/config', { rooms: { venue: { screen: { youtubeId: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } } } }, 'PUT');
  const putCfg = (await put.json())?.config?.rooms?.venue?.screen;
  ok('PUT video → 200 y normaliza al ID', put.ok && putCfg?.youtubeId === 'dQw4w9WgXcQ' && Number.isFinite(putCfg?.startedAt) && putCfg.startedAt > 0);

  // VENUE: se monta solo (config.updated por WS)
  await V.page.waitForSelector('#bigScreen:not([hidden])', { timeout: 6000 }).catch(() => {});
  ok('config.updated → la overlay aparece en el salón', await V.page.isVisible('#bigScreen'));
  const transform = await V.page.evaluate(() => getComputedStyle(document.querySelector('#bigScreen')).transform);
  ok('la overlay se proyecta con matrix() (pared norte)', /^matrix\(/.test(transform || ''));
  await pollYt(V.page, st => st.length === 1 && st[0].videoId === 'dQw4w9WgXcQ');
  const vState = (await ytState(V.page))[0];
  ok('el player se monta en modo live (default): sin start → borde en vivo', !!vState && vState.start === null);
  const vLive = await V.page.evaluate(() => window.__vpp?.screen?.getState?.());
  ok('getState reporta mode=live y offsetSec=null', vLive?.mode === 'live' && vLive?.offsetSec === null);
  const vInit = await pollYt(V.page, st => st[0] && st[0].volume === 80 && st[0].muted === false, 4000);
  ok('volumen inicial = config (80)', vInit[0]?.volume === 80 && vInit[0]?.muted === false);

  // STREET: overlay no se renderiza, pero el audio del screen sí cuenta (regla mute por defecto)
  ok('la calle no dibuja la pantalla', await S.page.isHidden('#bigScreen'));
  const stState = await pollYt(S.page, st => st.length === 1 && st[0].muted === true, 5000);
  ok('la calle monta el player igual (para escuchar) y arranca silenciado', stState.length === 1 && stState[0]?.muted === true);

  // ── DJ pone una pista: la pantalla se silencia (screenWhenTrackPlaying: mute) ──
  const DJ = await mkPage();
  await fillCreator(DJ.page, NAME_DJ);
  await redeem(DJ.page, djCode);
  await DJ.page.waitForSelector('#djBtn:not([hidden])', { timeout: 6000 });
  await DJ.page.click('#djBtn');
  // 0.9.1+: el catálogo arranca vacío — el DJ sube un módulo (fixture demo) como en el uso real
  await uploadModule(DJ.page, MODFIXTURE, 'pista-dj.mod');
  await DJ.page.click('#djTracks .dj-track:first-child');
  const djPlaying = await DJ.page.waitForFunction(() => window.__vpp?.audioEnergy === 1, null, { timeout: 8000 }).then(() => true).catch(() => false);
  ok('suena el DJ (audioEnergy=1)', djPlaying);
  const vAfterDj = await pollYt(V.page, st => st[0] && st[0].muted === true, 4000);
  ok('salón + DJ sonando → pantalla muteada (default)', vAfterDj[0]?.muted === true);

  // ── duck: volumen baja a duckLevel (15%) ──
  await admin('/admin/config', { audio: { screenWhenTrackPlaying: 'duck' } }, 'PUT');
  const vDuck = await pollYt(V.page, st => st[0] && st[0].muted === false && st[0].volume === 15, 4000);
  ok('screenWhenTrackPlaying=duck → volumen 15 y unmuted', vDuck[0]?.muted === false && vDuck[0]?.volume === 15);

  // ── keep: la pantalla no se toca ──
  await admin('/admin/config', { audio: { screenWhenTrackPlaying: 'keep' } }, 'PUT');
  const vKeep = await pollYt(V.page, st => st[0] && !st[0].muted && st[0].volume === 80, 4000);
  ok('screenWhenTrackPlaying=keep → volumen 80', vKeep[0]?.volume === 80);

  // ── cliente STREET aplica audio.street.screenAudio en vivo ──
  await admin('/admin/config', { audio: { street: { screenAudio: 'keep' } } }, 'PUT');
  const sKeep = await pollYt(S.page, st => st[0] && !st[0].muted && st[0].volume === 80, 4000);
  ok('calle: screenAudio=keep → volumen 80', sKeep[0]?.muted === false && sKeep[0]?.volume === 80);
  await admin('/admin/config', { audio: { street: { screenAudio: 'duck' } } }, 'PUT');
  const sDuck = await pollYt(S.page, st => st[0] && !st[0].muted && st[0].volume === 15, 4000);
  ok('calle: screenAudio=duck → volumen 15', sDuck[0]?.volume === 15);

  // ── geometría ◼ se aplica en vivo (scalePct 100→30) ──
  const wBefore = await V.page.evaluate(() => document.querySelector('#bigScreen').getBoundingClientRect().width);
  await admin('/admin/config', { rooms: { venue: { screen: { scalePct: 30 } } } }, 'PUT');
  await wait(700); // config.updated → engine rebuild → layout proyecta de nuevo
  const wAfter = await V.page.evaluate(() => document.querySelector('#bigScreen').getBoundingClientRect().width);
  ok(`geometría en vivo: ancho cae con scalePct (${Math.round(wBefore)} → ${Math.round(wAfter)})`, wAfter < wBefore * 0.75 && wAfter > wBefore * 0.15);

  // ── apagar y re-encender: el player se destruye y re-sincroniza ──
  await admin('/admin/config', { rooms: { venue: { screen: { enabled: false } } } }, 'PUT');
  await V.page.waitForSelector('#bigScreen[hidden]', { timeout: 5000 }).catch(() => {});
  ok('enabled=false → la overlay se oculta', await V.page.isHidden('#bigScreen'));
  const vOff = await pollYt(V.page, st => st.length === 1 && st[0].destroyed === true, 5000);
  ok('enabled=false → el player se destruye', vOff[0]?.destroyed === true);
  await admin('/admin/config', { rooms: { venue: { screen: { enabled: true } } } }, 'PUT');
  await V.page.waitForSelector('#bigScreen:not([hidden])', { timeout: 6000 }).catch(() => {});
  const vRe = await pollYt(V.page, st => st.length === 2 && st[1] && !st[1].destroyed, 5000);
  ok('re-encender → player nuevo en live (sin start, reseek al borde vivo)', vRe.length === 2 && vRe[1].start === null);

  // ── per-video: cambiar a modo «sync» re-monta el player CON start ──
  await admin('/admin/config', { rooms: { venue: { screen: { mode: 'sync' } } } }, 'PUT');
  const vSync = await pollYt(V.page, st => st.length === 3 && st[2] && !st[2].destroyed, 5000);
  ok('mode=sync → player re-montado con start desde startedAt', vSync.length === 3 && vSync[2].start !== null && vSync[2].start >= 0 && vSync[2].start < 30);
  const vSyncDbg = await V.page.evaluate(() => window.__vpp?.screen?.getState?.());
  ok('getState reporta mode=sync y offsetSec ≥ 0', vSyncDbg?.mode === 'sync' && Number.isFinite(vSyncDbg?.offsetSec) && vSyncDbg.offsetSec >= 0);

  // ── y volver a «live»: re-monta SIN start (borde vivo) ──
  await admin('/admin/config', { rooms: { venue: { screen: { mode: 'live' } } } }, 'PUT');
  const vBack = await pollYt(V.page, st => st.length === 4 && st[3] && !st[3].destroyed, 5000);
  ok('volver a mode=live → player re-montado sin start', vBack.length === 4 && vBack[3].start === null);

  // ── móvil (coarse): tap-to-load — no monta player hasta el gesto ──
  // el spawn quedó al sur (12,28→clamp 12,19): caminar al norte para que la
  // pantalla del muro norte proyecte dentro del viewport chico antes de tocar
  await M.page.evaluate(() => window.__vpp?.engine?.debugWalkTo?.(12, 8));
  await M.page.waitForFunction(() => {
    const t = window.__vpp?.engine?.getSelfTile?.();
    return t && Math.round(t.y) <= 10;
  }, null, { timeout: 12000 }).catch(() => {});
  ok('móvil: el overlay muestra el botón de tocar', await M.page.isVisible('#bigScreenTap'));
  const mBefore = await ytState(M.page);
  ok('móvil: sin player hasta el toque', mBefore.length === 0);
  await M.page.tap('#bigScreenTap');
  const mAfter = await pollYt(M.page, st => st.length === 1, 5000);
  ok('móvil: el toque monta el player', mAfter.length === 1 && mAfter[0].videoId === 'dQw4w9WgXcQ');

  // ── screenshot de documentación ──
  await V.page.screenshot({ path: path.join(DOCS, 'shot-screen.png') }).catch(() => {});
  console.log('   screenshot → /tmp/shot-screen.png');

  await V.context.close(); await S.context.close(); await M.context.close(); await DJ.context.close();
  await browser.close();
} catch (e) {
  console.error('FATAL:', e);
  results.push(['e2e completo sin excepciones', false]);
  try { await browser.close(); } catch {}
}
await stopServer().catch(() => {});
fs.rmSync(STORAGE, { recursive: true, force: true });

const failed = results.filter(([, v]) => !v);
console.log(`\n══════════ E2E etapa 7: ${results.length - failed.length}/${results.length} OK ══════════`);
process.exit(failed.length ? 1 : 0);
