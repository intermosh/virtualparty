/* Humo de la etapa 2 (config de salas + assets).
   Proceso hijo aislado con storage propio. Exit 1 si algo falla. */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3124;
const BASE = `http://127.0.0.1:${PORT}`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test2-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const ADMIN = 'test-admin-token';

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const post = (pathname, body, token) => fetch(BASE + pathname, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
  body: JSON.stringify(body),
});

let child = null;
async function startServer() {
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // rooms estáticos
  const street = await fetch(`${BASE}/assets/rooms/street.json`).then(r => r.json());
  check('rooms/street.json se sirve', street.id === 'street' && Array.isArray(street.spawns));
  const venue = await fetch(`${BASE}/assets/rooms/venue.json`).then(r => r.json());
  check('rooms/venue.json se sirve (layout v2: tiles + decoration)', venue.id === 'venue' && Array.isArray(venue.tiles) && Array.isArray(venue.decoration));

  // config servido con campos de etapa 2
  const cfg = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('config incluye rooms.venue.grid 24×20', cfg.rooms?.venue?.grid?.cols === 24 && cfg.rooms?.venue?.grid?.rows === 20);
  check('config incluye rooms.street.grid 18×12', cfg.rooms?.street?.grid?.cols === 18 && cfg.rooms?.street?.grid?.rows === 12);
  check('config incluye cámara del contrato', cfg.camera?.zoomDefault === 2 && cfg.camera?.zoomMin === 1 && cfg.camera?.zoomMax === 4 && cfg.camera?.zoomStep === 0.25 && cfg.camera?.followLerp === 8);
  check('config incluye performance targetFps/dprMax', cfg.performance?.targetFps === 60 && cfg.performance?.dprMax === 2);

  // guardado admin de campo estructural
  const putCol = await post('/admin/config', { 'rooms.venue.grid.cols': 20 }, ADMIN);
  const putColBody = await putCol.json();
  check('PUT rooms.venue.grid.cols 24→20 aceptado', putCol.status === 200 && putColBody.version >= 2);
  const cfg2 = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('el cambio de grilla persiste y se sirve', cfg2.rooms.venue.grid.cols === 20);

  const putBad = await post('/admin/config', { 'rooms.venue.grid.cols': 99 }, ADMIN);
  check('cols fuera de rango → 400', putBad.status === 400);
  const putBad2 = await post('/admin/config', { 'rooms.street.grid.rows': 2 }, ADMIN);
  check('rows fuera de rango → 400', putBad2.status === 400);

  // cámara: números fuera del schema → 400
  const putLerp = await post('/admin/config', { 'camera.followLerp': 12 }, ADMIN);
  check('PUT camera.followLerp=12 aceptado', putLerp.status === 200);
  const cfg3 = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('followLerp aplicado', cfg3.camera.followLerp === 12);
  const putZoomStep = await post('/admin/config', { 'camera.zoomStep': 99 }, ADMIN);
  check('zoomStep fuera de rango → 400', putZoomStep.status === 400);

  // capacity hard caps intactos
  const putCap = await post('/admin/config', { 'capacity.venue': 999 }, ADMIN);
  check('capacity.venue 999 → 400 (tope duro en schema)', putCap.status === 400);

  // rollback al primer guardado
  const hist = await fetch(`${BASE}/admin/config/history`, { headers: { Authorization: 'Bearer ' + ADMIN } }).then(r => r.json());
  check('historial acumula versiones', Array.isArray(hist.history) && hist.history.length >= 3);
  const rb = await fetch(`${BASE}/admin/config/rollback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
    body: JSON.stringify({ version: 1 }),
  });
  check('rollback a v1 aceptado', rb.status === 200);
  const cfg4 = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('rollback restaura grid 24 y followLerp 8', cfg4.rooms.venue.grid.cols === 24 && cfg4.camera.followLerp === 8);

  await stopServer();
  fs.rmSync(STORAGE, { recursive: true, force: true });

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n══════════ RESUMEN: ${results.length - failed.length}/${results.length} OK ══════════`);
  process.exit(failed.length ? 1 : 0);
})().catch(async e => {
  console.error('FATAL:', e);
  await stopServer();
  process.exit(1);
});
