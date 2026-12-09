/* Prueba de humo de la etapa 1 (cimientos + sesión).
   Levanta el servidor como proceso hijo con storage aislado en /tmp, corre la
   batería contra él y termina. Exit 1 si falla algo.

   Uso:  node tools/smoke-stage1.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3123;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const ADMIN = 'test-admin-token';

const results = [];
const check = (name, ok) => {
  results.push([name, !!ok]);
  console.log(`${ok ? '✅' : '❌'} ${name}`);
};
const wait = ms => new Promise(r => setTimeout(r, ms));

let child = null;
async function startServer() {
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.env.DEBUG && process.stdout.write('[srv] ' + d));
  child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  // esperar a que responda /healthz
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return;
    } catch { /* aún no levantó */ }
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

const sendHello = (c, payload) => c.ws.send(JSON.stringify({ t: 'session.hello', d: payload }));
const nextOfType = (c, type, timeoutMs = 2500) => new Promise((resolve, reject) => {
  const started = Date.now();
  const scan = () => {
    const msg = c.messages.find(m => m.t === type);
    if (msg) return resolve(msg);
    if (Date.now() - started > timeoutMs) return reject(new Error('timeout esperando ' + type));
    setTimeout(scan, 25);
  };
  scan();
});
const postJson = (pathname, body, token) => fetch(BASE + pathname, {
  method: pathname.startsWith('/admin') ? 'PUT' : 'POST',
  headers: {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  },
  body: JSON.stringify(body),
});

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // ── 1. HTTP público y admin ─────────────────────────────
  const health = await fetch(`${BASE}/healthz`).then(r => r.json());
  check('healthz responde con connections/sessions', health.ok === true && typeof health.sessions.active === 'number');

  const publicCfg = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('/api/config público 200 con configVersion', typeof publicCfg.configVersion === 'number');
  check('/api/config no expone códigos ni sesiones', !('codes' in publicCfg) && !('sessions' in publicCfg) && !('audit' in publicCfg));

  const noAuth = await postJson('/admin/config', { 'session.graceMs': 30000 });
  check('PUT /admin/config sin token → 401', noAuth.status === 401);
  const badAuth = await postJson('/admin/config', { 'session.graceMs': 30000 }, 'token-equivocado');
  check('PUT /admin/config con token malo → 401', badAuth.status === 401);

  const putOk = await postJson('/admin/config', { 'session.graceMs': 12345 }, ADMIN);
  const putOkBody = await putOk.json();
  check('PUT /admin/config con token → 200 y version++', putOk.status === 200 && putOkBody.version >= 2);

  const cfgAfter = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('el cambio persiste y se sirve', cfgAfter.session.graceMs === 12345);

  const putBad = await postJson('/admin/config', { 'session.graceMs': 99999999 }, ADMIN);
  check('PUT fuera de rango → 400 con details', putBad.status === 400 && Array.isArray((await putBad.json()).details));

  // restaurar default para no afectar otros tests
  await postJson('/admin/config', { 'session.graceMs': 30000 }, ADMIN);

  // ── 2. sesiones: crear, resume, replace ──────────────────
  const A = wsClient();
  await A.opened;
  sendHello(A, { protocol: 1, profile: { name: 'Alice', avatarId: 'neon' }, deviceId: 'dev-test-a' });
  const stateA = await nextOfType(A, 'session.state');
  check('hello crea sesión en la calle como guest', stateA.d.stage === 'street' && stateA.d.role === 'guest');
  check('session.state incluye token y userId', typeof stateA.d.token === 'string' && typeof stateA.d.userId === 'string');
  const tokenA = stateA.d.token;
  const userIdA = stateA.d.userId;

  const B = wsClient();
  await B.opened;
  sendHello(B, { protocol: 1, profile: { name: 'Bob', avatarId: 'luna' }, deviceId: 'dev-test-b' });
  const stateB = await nextOfType(B, 'session.state');
  check('segunda persona = segunda sesión (otro userId)', stateB.d.userId !== userIdA && stateB.d.stage === 'street');
  check('Bob es guest también', stateB.d.role === 'guest');

  // time.ping
  A.ws.send(JSON.stringify({ t: 'time.ping', d: { c: Date.now() } }));
  const pong = await nextOfType(A, 'time.pong');
  check('time.ping → time.pong con c y s', typeof pong.d.c === 'number' && typeof pong.d.s === 'number' && pong.d.s > 0);

  // resume: cortar A, reconectar con token
  A.ws.close();
  await wait(400);
  const A2 = wsClient();
  await A2.opened;
  sendHello(A2, { protocol: 1, token: tokenA, deviceId: 'dev-test-a' });
  const stateA2 = await nextOfType(A2, 'session.state');
  check('resume dentro de la gracia devuelve el mismo userId', stateA2.d.userId === userIdA && stateA2.d.stage === 'street');
  check('resume conserva el rol guest', stateA2.d.role === 'guest');

  // replace: abrir sesión con el mismo token en otro socket
  const A3 = wsClient();
  await A3.opened;
  const replacedPromise = nextOfType(A2, 'session.replaced');
  sendHello(A3, { protocol: 1, token: tokenA, deviceId: 'dev-test-a' });
  const replaced = await replacedPromise;
  check('hello duplicado → el socket viejo recibe session.replaced', replaced.t === 'session.replaced');
  const stateA3 = await nextOfType(A3, 'session.state');
  check('el socket nuevo toma la sesión (mismo userId)', stateA3.d.userId === userIdA);
  await wait(400); // dar tiempo al close(4001) del servidor
  check('el socket reemplazado fue cerrado por el servidor', A2.ws.readyState === WebSocket.CLOSED || A2.ws.readyState === WebSocket.CLOSING);

  // errores de validación
  const C = wsClient();
  await C.opened;
  sendHello(C, { protocol: 1, profile: { name: 'x', avatarId: 'neon' } });
  const errName = await nextOfType(C, 'error');
  check('nombre de 1 carácter → error bad_name', errName.d.code === 'bad_name');

  const D = wsClient();
  await D.opened;
  sendHello(D, { protocol: 1, profile: { name: 'Valida', avatarId: 'avatar_inexistente' } });
  const errAvatar = await nextOfType(D, 'error');
  check('avatar inexistente → error bad_avatar', errAvatar.d.code === 'bad_avatar');

  const E = wsClient();
  await E.opened;
  sendHello(E, { protocol: 1 }); // ni token ni profile
  const errProfile = await nextOfType(E, 'error');
  check('hello sin token ni profile → error bad_profile', errProfile.d.code === 'bad_profile');

  // mensaje desconocido: se ignora y el socket sigue vivo
  E.ws.send(JSON.stringify({ t: 'no.existe', d: {} }));
  await wait(300);
  E.ws.send(JSON.stringify({ t: 'time.ping', d: { c: Date.now() } }));
  const pongE = await nextOfType(E, 'time.pong');
  check('mensaje desconocido no tumba el socket', !!pongE.d.s);

  // frame > 4 KB → cierre
  const F = wsClient();
  await F.opened;
  const bigClosed = new Promise(resolve => F.ws.once('close', code => resolve(code)));
  F.ws.send(JSON.stringify({ t: 'time.ping', d: { c: Date.now(), padding: 'x'.repeat(5000) } }));
  const bigCode = await bigClosed;
  check('frame > 4 KB cierra la conexión (1009)', bigCode === 1009);

  // ── 3. persistencia entre reinicios ──────────────────────
  const sessionsFile = path.join(STORAGE, 'sessions.json');
  await wait(1500); // debounce de persistencia
  check('sessions.json existe en disco', fs.existsSync(sessionsFile));
  const persisted = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  check('el archivo persistido no contiene sockets', Array.isArray(persisted.sessions)
    && persisted.sessions.every(s => !('socket' in s) && !('connected' in s)));

  await stopServer();
  await startServer();

  const G = wsClient();
  await G.opened;
  sendHello(G, { protocol: 1, token: tokenA, deviceId: 'dev-test-a' });
  const stateG = await nextOfType(G, 'session.state');
  check('tras reiniciar el proceso, resume devuelve la misma sesión', stateG.d.userId === userIdA && stateG.d.stage === 'street');

  // ── 4. TTL: una sesión vieja no se reanuda ────────────────
  await stopServer();
  const doc = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  for (const s of doc.sessions) {
    if (s.token === tokenA) s.lastSeen = Date.now() - 13 * 60 * 60 * 1000; // 13 h atrás
  }
  fs.writeFileSync(sessionsFile, JSON.stringify(doc));
  await startServer();

  const H = wsClient();
  await H.opened;
  sendHello(H, { protocol: 1, token: tokenA, deviceId: 'dev-test-a' });
  const errH = await nextOfType(H, 'error');
  check('sesión vencida (> ttl) no reanuda: pide alta nueva', errH.d.code === 'bad_profile');

  await stopServer();

  // limpieza
  fs.rmSync(STORAGE, { recursive: true, force: true });

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n══════════ RESUMEN: ${results.length - failed.length}/${results.length} OK ══════════`);
  process.exit(failed.length ? 1 : 0);
})().catch(async e => {
  console.error('FATAL:', e);
  await stopServer();
  process.exit(1);
});
