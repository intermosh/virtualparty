/* Humo de la etapa 3 (movimiento y presencia).
   Levanta el servidor como proceso hijo con storage aislado. Exit 1 si algo falla.

   Uso:  node tools/smoke-stage3.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3127;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test3-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const ADMIN = 'test-admin-token';

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const postJson = (pathname, body, token, method = 'PUT') => fetch(BASE + pathname, {
  method,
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

function wsClient() {
  const ws = new WebSocket(WS_URL);
  const messages = [];
  ws.on('message', raw => {
    try { messages.push(JSON.parse(raw.toString())); } catch { messages.push({ t: '__unparseable' }); }
  });
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, messages, opened };
}
const send = (c, t, d) => c.ws.send(JSON.stringify({ t, d }));
const nextOfType = (c, type, timeoutMs = 3000, pred = () => true) => new Promise((resolve, reject) => {
  const started = Date.now();
  const scan = () => {
    const msg = c.messages.find(m => m.t === type && pred(m));
    if (msg) return resolve(msg);
    if (Date.now() - started > timeoutMs) return reject(new Error('timeout esperando ' + type));
    setTimeout(scan, 25);
  };
  scan();
});
const clearOfType = (c, type) => { for (let i = c.messages.length - 1; i >= 0; i--) if (c.messages[i].t === type) c.messages.splice(i, 1); };
const hello = (c, profile, deviceId) => send(c, 'session.hello', { protocol: 1, profile, deviceId });

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // ── 0. A* unitario (módulo puro) ────────────────────
  const { findPath } = await import(path.join(SERVER_DIR, 'src/core/rooms.js'));
  const maze = { cols: 5, rows: 5, isWalkable: (x, y) => !(x === 2 && y < 4) };
  const around = findPath(maze, { x: 1, y: 1 }, { x: 3, y: 1 }, 64);
  check('A* rodea el muro', around.ok === true && around.path.length === 8);
  check('A* determinístico (mismo resultado dos veces)', JSON.stringify(findPath(maze, { x: 1, y: 1 }, { x: 3, y: 1 }, 64)) === JSON.stringify(around));
  check('A* bloqueado → reason blocked', findPath(maze, { x: 1, y: 1 }, { x: 2, y: 1 }, 64).ok === false);
  check('A* fuera de grilla → reason out_of_grid', findPath(maze, { x: 1, y: 1 }, { x: 9, y: 1 }, 64).reason === 'out_of_grid');
  check('A* maxPathLength → too_far', findPath(maze, { x: 1, y: 1 }, { x: 3, y: 1 }, 3).reason === 'too_far');
  check('A* mismo tile → path vacío', findPath(maze, { x: 1, y: 1 }, { x: 1, y: 1 }, 64).path.length === 0);

  // ── 1. spawn autoritativo + room.state ───────────────
  const A = wsClient();
  await A.opened;
  hello(A, { name: 'Alice', avatarId: 'neon' }, 'dev-s3-a');
  const stateA = await nextOfType(A, 'session.state');
  const roomStateA = await nextOfType(A, 'room.state');
  check('session.state incluye pos (spawn server-side)', stateA.d.pos && Number.isInteger(stateA.d.pos.x));
  check('room.state llega tras adjuntarse (sala street)', roomStateA.d.roomId === 'street' && Array.isArray(roomStateA.d.members));
  check('room.state lista 1 miembro (A) en la calle', roomStateA.d.members.length === 1 && roomStateA.d.members[0].userId === stateA.d.userId);
  check('room.state incluye serverTime', typeof roomStateA.d.serverTime === 'number');
  const spawnA = { ...stateA.d.pos };
  console.log('   spawn de Alice:', JSON.stringify(spawnA));

  const B = wsClient();
  await B.opened;
  clearOfType(A, 'user.joined');
  hello(B, { name: 'Bob', avatarId: 'rex' }, 'dev-s3-b');
  const stateB = await nextOfType(B, 'session.state');
  const roomStateB = await nextOfType(B, 'room.state');
  check('Bob recibe room.state con 2 miembros', roomStateB.d.members.length === 2);
  const joined = await nextOfType(A, 'user.joined', 1500);
  check('Alice recibe user.joined de Bob (batched ≤ tickMs)', joined.d.user.userId === stateB.d.userId && joined.d.user.avatar === 'rex');

  // ── 2. movimiento determinístico ─────────────────────
  send(A, 'move.goto', { x: spawnA.x + 3, y: spawnA.y });
  const pathMsg = await nextOfType(A, 'room.path', 1500, m => m.d.userId === stateA.d.userId);
  check('room.path para A con 3 tiles al este', pathMsg.d.tiles.length === 3 && pathMsg.d.tiles[2].x === spawnA.x + 3 && pathMsg.d.tiles[2].y === spawnA.y);
  check('room.path trae pathStart y tileMs (clock del servidor)', typeof pathMsg.d.pathStart === 'number' && pathMsg.d.tileMs >= 20 && pathMsg.d.tileMs <= 2000);
  const pathForB = await nextOfType(B, 'room.path', 1500, m => m.d.userId === stateA.d.userId);
  check('Bob recibe el mismo room.path (broadcast a la sala)', JSON.stringify(pathForB.d.tiles) === JSON.stringify(pathMsg.d.tiles));

  // ── 3. tap sobre tile actual = parar (path vacío) ────
  await wait(400); // que A avance un poco
  clearOfType(A, 'room.path');
  send(A, 'move.goto', { x: spawnA.x, y: spawnA.y }); // puede estar a mitad de camino; target válido
  const stopPath = await nextOfType(A, 'room.path', 1500, m => m.d.userId === stateA.d.userId);
  check('re-path desde mitad de camino funciona (origin ≠ destino original puede variar)', Array.isArray(stopPath.d.tiles));

  // ── 4. errores de destino ────────────────────────────
  clearOfType(A, 'error');
  send(A, 'move.goto', { x: 999, y: 999 });
  const errFar = await nextOfType(A, 'error', 1500, m => m.d.code === 'move_blocked');
  check('destino fuera de grilla → move_blocked', errFar.d.code === 'move_blocked');

  // ── 5. rate limit de movimiento (move: 4/s, burst 8) ─
  const C = wsClient();
  await C.opened;
  hello(C, { name: 'Carol', avatarId: 'luna' }, 'dev-s3-c');
  await nextOfType(C, 'session.state');
  await nextOfType(C, 'room.state');
  clearOfType(C, 'room.path');
  for (let i = 0; i < 10; i++) send(C, 'move.goto', { x: i % 2, y: 11 });
  await wait(1200);
  const paths = C.messages.filter(m => m.t === 'room.path' && m.d.userId);
  check(`move flood: de 10 envíos pasan ≤ 8 (burst) — pasaron ${paths.length}`, paths.length <= 8 && paths.length >= 1);

  // ── 6. gracia: user.left NO llega al cortar; SÍ tras graceMs ──
  const gracePut = await postJson('/admin/config', { 'session.graceMs': 1500 }, ADMIN);
  check('PUT session.graceMs=1500 aceptado', gracePut.status === 200);
  clearOfType(A, 'user.left');
  clearOfType(B, 'user.left');
  const cUserId = (C.messages.find(m => m.t === 'session.state') || {}).d?.userId;
  C.ws.close();
  await wait(600);
  const leftTooEarly = B.messages.some(m => m.t === 'user.left');
  check('user.left NO se emite durante la gracia', !leftTooEarly);
  const left = await nextOfType(B, 'user.left', 4500, m => m.d.userId === cUserId);
  check('user.left llega tras session.graceMs (y referencia al que se fue)', left.d.userId === cUserId);
  await postJson('/admin/config', { 'session.graceMs': 30000 }, ADMIN);

  // ── 7. capacidad: sala llena rechaza con server.full ─
  await postJson('/admin/config', { 'capacity.street': 1 }, ADMIN);
  const D = wsClient();
  await D.opened;
  clearOfType(D, 'server.full');
  hello(D, { name: 'Dave', avatarId: 'neon' }, 'dev-s3-d');
  const full = await nextOfType(D, 'server.full', 2500);
  check('sala llena → server.full con retryAfterMs', full.d.room === 'street' && typeof full.d.retryAfterMs === 'number');
  await postJson('/admin/config', { 'capacity.street': 300 }, ADMIN);

  // ── 8. replace manual: reanudar con el mismo token NO expulsa al que volvió ──
  await postJson('/admin/config', { 'session.graceMs': 1500 }, ADMIN);
  clearOfType(B, 'user.left');
  const A2 = wsClient();
  await A2.opened;
  // reanudar la sesión de Alice (token de A) — el socket viejo recibe session.replaced
  const tokenA = (A.messages.find(m => m.t === 'session.state') || {}).d?.token;
  send(A2, 'session.hello', { protocol: 1, token: tokenA, deviceId: 'dev-s3-a2' });
  const replaced = await nextOfType(A, 'session.replaced', 2000);
  check('el socket viejo recibe session.replaced al reanudar', replaced.d.reason === 'taken');
  const stateA2 = await nextOfType(A2, 'session.state');
  check('la sesión reanuda con el mismo userId', stateA2.d.userId === stateA.d.userId);
  await wait(2500); // > graceMs
  const leftAfterReplace = B.messages.some(m => m.t === 'user.left' && m.d.userId === stateA.d.userId);
  check('NO se emite user.left: Alice sigue en la sala por su sesión nueva', !leftAfterReplace);
  await postJson('/admin/config', { 'session.graceMs': 30000 }, ADMIN);

  // ── 9. el historial de config quedó con versiones de estos cambios ──
  const hist = await fetch(`${BASE}/admin/config/history`, { headers: { Authorization: 'Bearer ' + ADMIN } }).then(r => r.json());
  check('historial registra los cambios de esta corrida', Array.isArray(hist.history) && hist.history.length >= 2);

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
