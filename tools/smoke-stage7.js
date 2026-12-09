/* Humo de la etapa 7 (pantalla gigante — surface video YouTube, sync live-start).
   Servidor aislado con storage temporal. Exit 1 si algo falla.
   Uso:  node tools/smoke-stage7.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3129;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test7-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const ADMIN = 'test-admin-token';

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const admin = (pathname, body, method = 'POST') => fetch(BASE + pathname, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
  body: body === undefined ? undefined : JSON.stringify(body),
});

let child = null;
async function startServer() {
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.env.DEBUG && process.stdout.write('[srv] ' + d));
  child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  for (let i = 0; i < 120; i++) {
    try { const res = await fetch(`${BASE}/healthz`); if (res.ok) return; } catch { /* aún no */ }
    await wait(250);
  }
  throw new Error('el servidor no arrancó');
}
async function stopServer() {
  if (!child) return;
  const exited = new Promise(r => child.once('exit', r));
  child.kill('SIGTERM');
  await Promise.race([exited, wait(5000)]);
  child = null;
}
const wsClient = () => {
  const ws = new WebSocket(WS_URL);
  const messages = [];
  ws.on('message', raw => { try { messages.push(JSON.parse(raw.toString())); } catch { messages.push({ t: '__unparseable' }); } });
  const opened = new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { ws, messages, opened };
};

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // ── config pública expone la pantalla con defaults ──
  const pub = await fetch(`${BASE}/api/config`).then(r => r.json());
  const scr = pub?.rooms?.venue?.screen;
  check('/api/config expone rooms.venue.screen con defaults', scr && scr.enabled === true && scr.volume === 80 && scr.renderWidth === 640 && scr.mobile === 'tap-to-load' && scr.offsetTiles === 5 && scr.scalePct === 100 && scr.mode === 'live');
  check('rooms.venue.surfaces ya no existe (migrado a screen)', !('surfaces' in (pub?.rooms?.venue || {})));

  // ── poner un video: la URL se normaliza y el servidor sella startedAt ──
  const VIDEO_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  const t0 = Date.now();
  const put1 = await admin('/admin/config', { rooms: { venue: { screen: { youtubeId: VIDEO_URL } } } }, 'PUT');
  const body1 = await put1.json();
  const scr1 = body1?.config?.rooms?.venue?.screen;
  check('PUT URL de YouTube → 200 y normaliza al ID', put1.ok && scr1?.youtubeId === 'dQw4w9WgXcQ');
  check('PUT sella startedAt ≈ ahora', Number.isFinite(scr1?.startedAt) && scr1.startedAt >= t0 - 1000 && scr1.startedAt <= Date.now() + 1000);

  // ── guardar de nuevo el mismo video: startedAt NO se resella ──
  await wait(250);
  const put2 = await admin('/admin/config', { rooms: { venue: { screen: { youtubeId: VIDEO_URL } } } }, 'PUT');
  const scr2 = (await put2.json())?.config?.rooms?.venue?.screen;
  check('mismo video → startedAt no cambia', scr2?.startedAt === scr1?.startedAt);

  // ── editar otro campo: tampoco resella ──
  const put3 = await admin('/admin/config', { rooms: { venue: { screen: { volume: 65 } } } }, 'PUT');
  const scr3 = (await put3.json())?.config?.rooms?.venue?.screen;
  check('cambiar volumen → startedAt no cambia', put3.ok && scr3?.volume === 65 && scr3?.startedAt === scr1?.startedAt);

  // ── apagar y re-encender: resella (arranca desde el principio) ──
  await admin('/admin/config', { rooms: { venue: { screen: { enabled: false } } } }, 'PUT');
  await wait(50);
  const put4 = await admin('/admin/config', { rooms: { venue: { screen: { enabled: true } } } }, 'PUT');
  const scr4 = (await put4.json())?.config?.rooms?.venue?.screen;
  check('re-encender la pantalla → startedAt resellado', scr4?.startedAt > scr1?.startedAt);

  // ── validaciones 400 ──
  const bad1 = await admin('/admin/config', { rooms: { venue: { screen: { youtubeId: '!!!basura!!!' } } } }, 'PUT');
  check('youtubeId basura → 400', bad1.status === 400);
  const bad2 = await admin('/admin/config', { rooms: { venue: { screen: { mobile: 'video' } } } }, 'PUT');
  check('mobile inválido → 400', bad2.status === 400);
  const badMode = await admin('/admin/config', { rooms: { venue: { screen: { mode: 'streaming' } } } }, 'PUT');
  check('screen.mode inválido → 400', badMode.status === 400);
  const okMode = await admin('/admin/config', { rooms: { venue: { screen: { mode: 'sync' } } } }, 'PUT');
  const scrMode = (await okMode.json())?.config?.rooms?.venue?.screen;
  check('screen.mode «sync» → 200 y persiste', okMode.ok && scrMode?.mode === 'sync');
  const okModeLive = await admin('/admin/config', { rooms: { venue: { screen: { mode: 'live' } } } }, 'PUT');
  check('screen.mode «live» → 200 (default restaurado)', okModeLive.ok);
  const ok2 = await admin('/admin/config', { rooms: { venue: { screen: { mobile: 'auto' } } } }, 'PUT');
  check('mobile=auto → 200', ok2.ok);
  const bad3 = await admin('/admin/config', { rooms: { venue: { screen: { offsetTiles: 99 } } } }, 'PUT');
  check('offsetTiles fuera de rango → 400', bad3.status === 400);
  const bad4 = await admin('/admin/config', { rooms: { venue: { screen: { scalePct: 9 } } } }, 'PUT');
  check('scalePct < 10 → 400', bad4.status === 400);
  const bad5 = await admin('/admin/config', { rooms: { venue: { screen: { scalePct: 101 } } } }, 'PUT');
  check('scalePct > 100 → 400', bad5.status === 400);
  const bad6 = await admin('/admin/config', { rooms: { venue: { screen: { scalePct: 42.5 } } } }, 'PUT');
  check('scalePct no entero → 400', bad6.status === 400);
  const bad7 = await admin('/admin/config', { rooms: { venue: { screen: { renderWidth: 200 } } } }, 'PUT');
  check('renderWidth < 320 → 400', bad7.status === 400);
  const bad8 = await admin('/admin/config', { rooms: { venue: { screen: { volume: 101 } } } }, 'PUT');
  check('volume > 100 → 400', bad8.status === 400);
  const ok3 = await admin('/admin/config', { rooms: { venue: { screen: { volume: 0 } } } }, 'PUT');
  check('volume = 0 → 200 (mute por config)', ok3.ok);

  // ── la importación también normaliza youtubeId ──
  const imp = await admin('/admin/config/import', { rooms: { venue: { screen: { youtubeId: 'https://youtu.be/oHg5SJYRHA0' } } } }, 'POST');
  const impBody = await imp.json().catch(() => ({}));
  check('import con youtu.be → normalizado a oHg5SJYRHA0', imp.status === 200 && impBody?.config?.rooms?.venue?.screen?.youtubeId === 'oHg5SJYRHA0');

  // ── config.updated se difunde a los clientes conectados ──
  const c = wsClient();
  await c.opened;
  c.ws.send(JSON.stringify({ t: 'session.hello', d: { protocol: 1, profile: { name: 'ScreenWatch', avatarId: 'neon' }, deviceId: 'dev-screen7' } }));
  await new Promise(r => { const t0w = Date.now(); const scan = () => { if (c.messages.some(m => m.t === 'session.state')) return r(); if (Date.now() - t0w > 4000) return r(); setTimeout(scan, 25); }; scan(); });
  const from = c.messages.length;
  await admin('/admin/config', { rooms: { venue: { screen: { volume: 42 } } } }, 'PUT');
  const gotUpdate = await new Promise(resolve => {
    const t0w = Date.now();
    const scan = () => {
      if (c.messages.slice(from).some(m => m.t === 'config.updated')) return resolve(true);
      if (Date.now() - t0w > 3000) return resolve(false);
      setTimeout(scan, 25);
    };
    scan();
  });
  check('PUT dispara config.updated por WS', gotUpdate);
  c.ws.close();

  await stopServer();
  fs.rmSync(STORAGE, { recursive: true, force: true });

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) { console.error('FALLARON:', failed.map(([n]) => n).join(' | ')); process.exit(1); }
  console.log('SMOKE etapa 7: OK 📺');
})().catch(async e => {
  console.error('SMOKE etapa 7 FALLÓ:', e);
  await stopServer();
  process.exit(1);
});
