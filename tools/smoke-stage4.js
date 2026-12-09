/* Humo de la etapa 4 (códigos y canje).
   Levanta el servidor como proceso hijo con storage aislado. Exit 1 si algo falla.

   Uso:  node tools/smoke-stage4.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3129;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test4-'));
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
const hello = (c, profile, deviceId, token) => send(c, 'session.hello', token ? { protocol: 1, token, deviceId } : { protocol: 1, profile, deviceId });
const clearOfType = (c, type) => { for (let i = c.messages.length - 1; i >= 0; i--) if (c.messages[i].t === type) c.messages.splice(i, 1); };

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // ── 1. generar lote (prefijo VLP, rol attendee, 3 códigos de 2 usos) ──
  const gen = await admin('/admin/codes/generate', { count: 3, role: 'attendee', maxUses: 2, prefix: 'VLP' }).then(r => r.json());
  check('generate devuelve 3 códigos en claro una vez', gen.ok && Array.isArray(gen.codes) && gen.codes.length === 3);
  check('formato PREFIJO-XXXX-XXXX', gen.codes.every(c => /^VLP-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c.code)));
  const [code1, code2, code3] = gen.codes.map(c => c.code);
  const [code1Id, code2Id, code3Id] = gen.codes.map(c => c.id);
  console.log('   lote:', code1, code2, code3);

  const list = await admin('/admin/codes', undefined, 'GET').then(r => r.json());
  check('listado redactado (no expone códigos completos)', !list.codes.some(c => c.code.includes(code1.slice(5, 9)) || code1.includes(c.code)));
  check('listado expone total/activos/lotes', list.total === 3 && list.active === 3 && Array.isArray(list.batches));

  // ── 2. sesión base en la calle (Alice y Espe en la calle para ver user.left/duplicados) ──
  const A = wsClient();
  await A.opened;
  hello(A, { name: 'Alice4', avatarId: 'neon' }, 'dev-s4-a');
  const stateA = await nextOfType(A, 'session.state');

  // nombre duplicado (case/space-insensitive) → bad_name
  const A2 = wsClient();
  await A2.opened;
  hello(A2, { name: '  alice4 ', avatarId: 'rex' }, 'dev-s4-a2');
  const dup = await nextOfType(A2, 'error');
  check('nombre duplicado en la sala → bad_name', dup.d.code === 'bad_name');
  A2.ws.close();

  // ── 3. intentos fallidos y redeem_limited ──
  const X = wsClient();
  await X.opened;
  hello(X, { name: 'Fallote', avatarId: 'luna' }, 'dev-s4-x');
  await nextOfType(X, 'session.state');
  for (let i = 0; i < 5; i++) { clearOfType(X, 'error'); send(X, 'code.redeem', { code: 'XXXX-YYYY' }); await nextOfType(X, 'error', 1500, m => m.d.code === 'invalid_code'); }
  clearOfType(X, 'error');
  send(X, 'code.redeem', { code: code1 }); // el 6.º intento está limitado aunque sea válido
  const limited = await nextOfType(X, 'error', 2000, m => m.d.code === 'redeem_limited');
  check('redeem_limited tras 5 fallos (aunque el código sea válido)', limited.d.code === 'redeem_limited');
  X.ws.close();

  // ── 4. Espe queda en la calle y ve cómo Alice entra con su código ──
  const E = wsClient();
  await E.opened;
  clearOfType(E, 'user.joined');
  hello(E, { name: 'Espe', avatarId: 'luna' }, 'dev-s4-e');
  await nextOfType(E, 'session.state');

  const D = wsClient();
  await D.opened;
  // canje con mayúsculas/espacios raros — el servidor normaliza
  const scrambled = ' ' + code1.toLowerCase().replace(/-/g, ' ') + ' ';
  const userIdD = (async () => {
    hello(D, { name: 'Dave4', avatarId: 'rex' }, 'dev-s4-d');
    const s = await nextOfType(D, 'session.state');
    return s;
  })();
  const stateD = await userIdD;
  clearOfType(D, 'error');
  clearOfType(E, 'user.left');
  send(D, 'code.redeem', { code: scrambled });
  const codeOk = await nextOfType(D, 'code.ok', 3000);
  check('canje ok → rol attendee y stage venue', codeOk.d.role === 'attendee' && codeOk.d.stage === 'venue');
  const stateAfter = await nextOfType(D, 'session.state', 3000, m => m.d.stage === 'venue' && m.d.role === 'attendee');
  check('session.state refleja stage=venue y role=attendee', stateAfter.d.stage === 'venue' && stateAfter.d.role === 'attendee');
  const venueState = await nextOfType(D, 'room.state', 3000, m => m.d.roomId === 'venue');
  check('room.state del salón con Dave dentro', venueState.d.members.some(m => m.userId === stateD.d.userId || m.userId === stateAfter.d.userId));
  const leftOnE = await nextOfType(E, 'user.left', 3000, m => m.d.userId === (stateAfter.d.userId || stateD.d.userId));
  check('la calle recibió user.left de Dave', leftOnE.d.userId === (stateAfter.d.userId || stateD.d.userId));

  // ── 5. resume tras canje: vuelve al salón (persistido) ──
  const D2 = wsClient();
  await D2.opened;
  const tokenD = stateAfter.d.token || (D.messages.find(m => m.t === 'session.state' && m.d.token) || {}).d?.token;
  hello(D2, null, 'dev-s4-d2', tokenD);
  const resumed = await nextOfType(D2, 'session.state', 3000, m => m.d.stage === 'venue');
  check('refresh tras canje → vuelve al salón como attendee', resumed.d.stage === 'venue' && resumed.d.role === 'attendee');
  // D2 queda ABIERTO: Dave sigue dentro del salón para la prueba de capacidad

  // ── 6. capacidad del salón: no consume el código ──
  const putFull = await admin('/admin/config', { 'capacity.venue': 1 }, 'PUT');
  check('PUT capacity.venue=1 aceptado', putFull.status === 200);
  const F = wsClient();
  await F.opened;
  hello(F, { name: 'Fran', avatarId: 'neon' }, 'dev-s4-f');
  await nextOfType(F, 'session.state');
  clearOfType(F, 'error');
  send(F, 'code.redeem', { code: code2 });
  const full = await nextOfType(F, 'error', 2500, m => m.d.code === 'venue_full');
  check('salón lleno → venue_full con el string de config', full.d.code === 'venue_full');
  const listAfter = await admin('/admin/codes', undefined, 'GET').then(r => r.json());
  const entry2 = listAfter.codes.find(c => c.id === code2Id);
  check('el código NO se consumió por puerta cerrada (uses sigue en 0)', entry2 && entry2.uses === 0);
  const putBack = await admin('/admin/config', { 'capacity.venue': 150 }, 'PUT');
  check('capacidad restaurada', putBack.status === 200);

  // ── 7. uso agotado y revocación ──
  const G = wsClient();
  await G.opened;
  hello(G, { name: 'Gasti', avatarId: 'rex' }, 'dev-s4-g');
  await nextOfType(G, 'session.state');
  send(G, 'code.redeem', { code: code3 });
  await nextOfType(G, 'code.ok', 3000);
  G.ws.close();
  const H = wsClient();
  await H.opened;
  hello(H, { name: 'Hugo', avatarId: 'luna' }, 'dev-s4-h');
  await nextOfType(H, 'session.state');
  // code3 tenía 1… wait maxUses=2 — gastamos 1; canjear hasta agotar
  send(H, 'code.redeem', { code: code3 });
  await nextOfType(H, 'code.ok', 3000);
  H.ws.close();
  const I = wsClient();
  await I.opened;
  hello(I, { name: 'Iris', avatarId: 'neon' }, 'dev-s4-i');
  await nextOfType(I, 'session.state');
  send(I, 'code.redeem', { code: code3 }); // 3.er uso de 2 → spent
  const spentErr = await nextOfType(I, 'error', 2500, m => m.d.code === 'invalid_code' && m.d.reason === 'spent');
  check('usos agotados → invalid_code reason spent', spentErr.d.reason === 'spent');

  // revocar code2 y verificar
  const gen2 = await admin('/admin/codes/generate', { count: 1, role: 'attendee', maxUses: 1 }).then(r => r.json());
  const revokeTarget = gen2.codes[0];
  await admin('/admin/codes/revoke', { id: revokeTarget.id });
  const J = wsClient();
  await J.opened;
  hello(J, { name: 'Jenny', avatarId: 'rex' }, 'dev-s4-j');
  await nextOfType(J, 'session.state');
  send(J, 'code.redeem', { code: revokeTarget.code });
  const revoked = await nextOfType(J, 'error', 2500, m => m.d.code === 'invalid_code' && m.d.reason === 'revoked');
  check('código revocado → invalid_code reason revoked', revoked.d.reason === 'revoked');

  // ── 8. sala llena no permite ver ni canjear… (capacidad ya verificada en 6) ──
  // ── 9. nombre de alguien que entró al salón queda libre en la calle ──
  const K = wsClient();
  await K.opened;
  hello(K, { name: 'dave4', avatarId: 'luna' }, 'dev-s4-k'); // Dave4 está en venue, no en street
  const kState = await nextOfType(K, 'session.state', 3000);
  check('el nombre de quien entró al salón vuelve a estar libre en la calle', kState.d.userId && kState.d.stage === 'street' && kState.d.name.toLowerCase() === 'dave4');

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
