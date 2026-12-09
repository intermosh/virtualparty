/* Humo de la etapa 9 (salas/pool en Storage + editores + live-apply).
   Servidor aislado con storage temporal (seed desde el repo en el primer boot).
   Exit 1 si algo falla.
   Uso:  node tools/smoke-stage9.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3139;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test9-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const ADMIN = 'test-admin-token';

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const blank = (w, h) => Array.from({ length: h }, () => Array(w).fill(-1));
// el pool semilla vive en el repo y crece con las etapas — no hardcodear el conteo
const SEED_POOL_LEN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'client', 'assets', 'objects-pool.json'), 'utf8')).objects.length;
const adminFetch = (pathname, { method = 'GET', body, token = ADMIN } = {}) => fetch(BASE + pathname, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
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
  if (child && child.exitCode === null) child.kill('SIGKILL');
  child = null;
}
const waitMsg = (c, pred, timeoutMs = 4000) => new Promise(resolve => {
  const t0 = Date.now();
  const scan = () => {
    if (c.messages.some(pred)) return resolve(true);
    if (Date.now() - t0 > timeoutMs) return resolve(false);
    setTimeout(scan, 25);
  };
  scan();
});
const wsClient = () => {
  const ws = new WebSocket(WS_URL);
  const messages = [];
  ws.on('message', raw => { try { messages.push(JSON.parse(raw.toString())); } catch { messages.push({ t: '__unparseable' }); } });
  const opened = new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { ws, messages, opened };
};

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');

  // ── servidor A: seed en storage fresco ──
  await startServer();

  const venue = await fetch(`${BASE}/assets/rooms/venue.json`).then(r => r.json());
  check('seed: venue.json servido desde Storage (id venue, tema floor_dark)', venue && venue.id === 'venue' && venue.theme?.floorSprite === 'floor_dark');
  const street = await fetch(`${BASE}/assets/rooms/street.json`).then(r => r.json());
  check('seed: street.json servido desde Storage (spawn 9,8)', street && street.id === 'street' && street.spawns?.[0]?.x === 9 && street.spawns?.[0]?.y === 8);
  const pool = await fetch(`${BASE}/assets/objects-pool.json`).then(r => r.json());
  const mic = pool?.objects?.find(o => o.id === 'mic_stand');
  check('seed: objects-pool.json servido desde Storage (mic_stand 16×24 walkable false)',
    pool && mic && mic.width === 16 && mic.height === 24 && mic.walkable === false);
  check('seed: ninguna sala pisa el repo (los 3 archivos viven en data/)',
    ['rooms/street.json', 'rooms/venue.json', 'objects-pool.json'].every(k => fs.existsSync(path.join(STORAGE, k))));

  // ── auth admin ──
  const noAuth = await adminFetch('/admin/room-layout/venue', { token: '' });
  check('GET /admin/room-layout/venue sin token → 401', noAuth.status === 401);
  const badAuth = await adminFetch('/admin/objects-pool', { token: 'incorrecto' });
  check('GET /admin/objects-pool con token malo → 401', badAuth.status === 401);

  // ── lectura admin ──
  const layoutRes = await (await adminFetch('/admin/room-layout/venue')).json();
  check('GET /admin/room-layout/venue con token → doc con tema, tiles y decor (mic_stand en 11,4)',
    layoutRes?.ok === true && layoutRes.layout?.theme?.wallColor && (layoutRes.layout.decoration || []).some(d => d.spriteId === 'mic_stand' && d.x === 11 && d.y === 4));
  const poolRes = await (await adminFetch('/admin/objects-pool')).json();
  check(`GET /admin/objects-pool con token → ${SEED_POOL_LEN} objetos + pixelSize 6`,
    poolRes?.ok === true && poolRes.pool?.objects?.length === SEED_POOL_LEN && poolRes.pool?.pixelSize === 6);

  // ── validación de layout (rechaza lo roto) ──
  const badTheme = await adminFetch('/admin/room-layout/venue', { method: 'PUT', body: { layout: { ...layoutRes.layout, theme: { floorSprite: 'floor_wood', floorColor: '#15151f', wallColor: '#171731', ambientTint: '#2d1f4e', ambientStrength: 0.3 } } } });
  check('PUT layout con sprite inexistente → 400 + details',
    badTheme.status === 400 && Array.isArray((await badTheme.json())?.details));
  const badColor = await adminFetch('/admin/room-layout/venue', { method: 'PUT', body: { layout: { ...layoutRes.layout, theme: { ...layoutRes.layout.theme, ambientTint: 'violeta' } } } });
  check('PUT layout con color inválido → 400', badColor.status === 400);
  const badTile = await adminFetch('/admin/room-layout/venue', { method: 'PUT', body: { layout: { ...layoutRes.layout, tiles: [{ x: 300, y: 1, spriteId: 'floor_neon' }] } } });
  check('PUT layout con tile fuera de rango → 400', badTile.status === 400);
  const badDecor = await adminFetch('/admin/room-layout/venue', { method: 'PUT', body: { layout: { ...layoutRes.layout, decoration: [{ x: 3, y: 3, spriteId: 'no_existe' }] } } });
  check('PUT layout con decor fuera del pool → 400', badDecor.status === 400);
  const badLayer = await adminFetch('/admin/room-layout/venue', { method: 'PUT', body: { layout: { ...layoutRes.layout, decoration: [{ x: 3, y: 3, spriteId: 'speaker', layer: 'techo_total' }] } } });
  check('PUT layout con layer inválida → 400', badLayer.status === 400);
  const tooManySpawns = await adminFetch('/admin/room-layout/venue', { method: 'PUT', body: { layout: { ...layoutRes.layout, spawns: Array.from({ length: 9 }, (_, i) => ({ x: i, y: 1 })) } } });
  check('PUT layout con 9 spawns → 400 (máx 8)', tooManySpawns.status === 400);

  // ── guardado válido + live-apply (rooms.updated por WS) ──
  const watcher = wsClient();
  await watcher.opened;
  const movedMic = {
    ...layoutRes.layout,
    name: 'Sala Principal',
    decoration: layoutRes.layout.decoration.map(d => d.spriteId === 'mic_stand' ? { ...d, x: 6, y: 5 } : d),
    spawns: [{ x: 11, y: 10 }],
  };
  const save = await adminFetch('/admin/room-layout/venue', { method: 'PUT', body: { layout: movedMic } });
  const saveJson = await save.json();
  check('PUT layout válido → 200 ok', save.status === 200 && saveJson?.ok === true);
  const gotUpdate = await waitMsg(watcher, m => m.t === 'rooms.updated' && m.d?.roomId === 'venue', 4000);
  check('WS rooms.updated { roomId: venue } llega tras guardar', gotUpdate);
  const venueAfter = await fetch(`${BASE}/assets/rooms/venue.json`).then(r => r.json());
  const micAfter = venueAfter?.decoration?.find(d => d.spriteId === 'mic_stand');
  check('venue.json público refleja el cambio (mic 6,5 · spawn 11,10) — Storage manda',
    micAfter?.x === 6 && micAfter?.y === 5 && venueAfter?.spawns?.[0]?.x === 11);
  check('name del layout sobrevive el round-trip', venueAfter?.name === 'Sala Principal');

  // ── pool: validación ──
  const poolBad1 = await adminFetch('/admin/objects-pool', { method: 'PUT', body: { pool: { pixelSize: 6, objects: [{ id: 'A MÍ', name: 'x', width: 4, height: 4, layer: 'above_floor', walkable: false, palette: ['-1'], pixels: blank(4, 4) }] } } });
  check('PUT pool con id ilegal → 400', poolBad1.status === 400);
  const poolBad2 = await adminFetch('/admin/objects-pool', { method: 'PUT', body: { pool: { pixelSize: 6, objects: [{ id: 'ok1', name: 'x', width: 2, height: 2, layer: 'above_floor', walkable: false, palette: ['-1', '#112233'], pixels: [[0, 0]] }] } } });
  check('PUT pool con pixels.filas ≠ height → 400', poolBad2.status === 400);
  const poolBad3 = await adminFetch('/admin/objects-pool', { method: 'PUT', body: { pool: { pixelSize: 6, objects: [{ id: 'ok1', name: 'x', width: 2, height: 2, layer: 'above_floor', walkable: false, palette: ['-1', '#112233'], pixels: [[7, 0], [0, 0]] }] } } });
  check('PUT pool con índice fuera de rango → 400', poolBad3.status === 400);
  const poolBad4 = await adminFetch('/admin/objects-pool', { method: 'PUT', body: { pool: { pixelSize: 6, objects: [
    { id: 'dup', name: 'a', width: 1, height: 1, layer: 'above_floor', walkable: false, palette: ['-1'], pixels: [[0]] },
    { id: 'dup', name: 'b', width: 1, height: 1, layer: 'above_floor', walkable: false, palette: ['-1'], pixels: [[0]] },
  ] } } });
  check('PUT pool con id duplicado → 400', poolBad4.status === 400);

  // ── pool: guardado válido + live-apply ──
  watcher.messages.length = 0;
  const poolEdited = { pixelSize: poolRes.pool.pixelSize, objects: poolRes.pool.objects.map(o => o.id === 'mic_stand' ? { ...o, name: 'Micrófono de pie' } : o) };
  const savePoolRes = await adminFetch('/admin/objects-pool', { method: 'PUT', body: { pool: poolEdited } });
  const savePoolJson = await savePoolRes.json();
  check('PUT pool válido → 200 ok', savePoolRes.status === 200 && savePoolJson?.ok === true);
  const gotPoolUpdate = await waitMsg(watcher, m => m.t === 'rooms.updated' && m.d?.pool === true, 4000);
  check('WS rooms.updated { pool: true } llega tras guardar el pool', gotPoolUpdate);
  const poolAfter = await fetch(`${BASE}/assets/objects-pool.json`).then(r => r.json());
  check('objects-pool.json público refleja el cambio (mic_stand renombrado)', poolAfter?.objects?.find(o => o.id === 'mic_stand')?.name === 'Micrófono de pie');

  // ── convención walkable: objeto sin walkable explícito se guarda como pisable (walkable:true) ──
  watcher.messages.length = 0;
  const noWalk = { pixelSize: 6, objects: [{ id: 'alfombra', name: 'Alfombra', width: 4, height: 1, layer: 'above_floor', palette: ['#334455'], pixels: [[0, 0, 0, 0]] }] };
  const saveNoWalk = await adminFetch('/admin/objects-pool', { method: 'PUT', body: { pool: noWalk } });
  const savedNoWalk = (await saveNoWalk.json())?.pool?.objects?.[0];
  check('objeto sin walkable explícito → guardado como pisable (walkable:true)', saveNoWalk.status === 200 && savedNoWalk && savedNoWalk.walkable === true);

  await stopServer();

  // ── servidor B: seed NO pisa data/ existente ──
  const customVenue = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'client', 'assets', 'rooms', 'venue.json'), 'utf8'));
  customVenue.name = 'SALA SEMBRADA A MANO';
  fs.writeFileSync(path.join(STORAGE, 'rooms', 'venue.json'), JSON.stringify(customVenue));
  await startServer();
  const venueB = await fetch(`${BASE}/assets/rooms/venue.json`).then(r => r.json());
  check('seed no pisa storage existente (la sala editada/cargada a mano manda)', venueB?.name === 'SALA SEMBRADA A MANO');
  const poolB = await fetch(`${BASE}/assets/objects-pool.json`).then(r => r.json());
  // el pool guardado más abajo tiene solo «alfombra»: si el seed hubiera pisado el storage, volverían los 9 objetos del repo.
  // (las migraciones idempotentes armchair/pared/arcade SÍ agregan lo que falte por diseño — etapas 9, 11 y 13)
  const bIds = (poolB?.objects || []).map(o => o && o.id);
  check('seed tampoco pisa el pool existente (alfombra conservada; mic_stand/speaker no vuelven)',
    bIds.includes('alfombra') && !bIds.includes('mic_stand') && !bIds.includes('speaker'));
  await stopServer();

  watcher.ws && watcher.ws.close();

  // ── legacy v1: endpoints muertos ──
  await startServer();
  const legacyPool = await adminFetch('/api/objects-pool', { method: 'POST', body: { objects: [] } });
  check('POST /api/objects-pool (v1) → 410 gone', legacyPool.status === 410);
  const legacyRoom = await adminFetch('/api/room-config', { method: 'POST', body: { grid: { cols: 24, rows: 20 }, tiles: [] } });
  check('POST /api/room-config (v1) → 410 gone', legacyRoom.status === 410);
  await stopServer();

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) {
    console.log('FALLARON:\n' + failed.map(([n]) => ' - ' + n).join('\n'));
    process.exit(1);
  }
  console.log('SMOKE etapa 9: OK 🎪');
  process.exit(0);
})().catch(async e => {
  console.error('SMOKE etapa 9: ERROR —', e);
  try { await stopServer(); } catch {}
  process.exit(1);
});

