/* Humo de la puerta calle ↔ salón (0.9.4, mensaje stage.go).
   Levanta el servidor como proceso hijo con storage aislado. Exit 1 si algo falla.

   Uso:  node tools/smoke-stage-go.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3145;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-testgo-'));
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
const nextOfType = (c, type, timeoutMs = 3500, pred = () => true) => new Promise((resolve, reject) => {
  const started = Date.now();
  const scan = () => {
    const msg = c.messages.find(m => m.t === type && pred(m));
    if (msg) return resolve(msg);
    if (Date.now() - started > timeoutMs) return reject(new Error('timeout esperando ' + type));
    setTimeout(scan, 25);
  };
  scan();
});
const hello = (c, profile, deviceId) => send(c, 'session.hello', { protocol: 1, profile, deviceId });

(async () => {
  await startServer();
  try {
    const codes = (await (await admin('/admin/codes/generate', { count: 2, role: 'attendee', maxUses: 1 })).json()).codes;
    const [codeA, codeB] = codes.map(c => c.code);

    // ── A entra y canjea (venue) ──
    const A = wsClient(); await A.opened;
    hello(A, { name: 'PuertaA', avatarId: 'rex' }, 'dev-go-a');
    const stA = await nextOfType(A, 'session.state');
    check('A arranca en la calle', stA.d.stage === 'street');
    send(A, 'stage.go', { stage: 'venue' });
    const noTicket = await nextOfType(A, 'error', 3500, m => m.d?.code === 'no_ticket').catch(() => null);
    check('invitado sin entrada → error no_ticket', !!noTicket);
    send(A, 'stage.go', { stage: 'boliche' });
    const badStage = await nextOfType(A, 'error', 3500, m => m.d?.code === 'bad_stage').catch(() => null);
    check('sala inválida → error bad_stage', !!badStage);
    send(A, 'code.redeem', { code: codeA });
    await nextOfType(A, 'code.ok', 4000);
    await nextOfType(A, 'room.state', 4000, m => m.d.roomId === 'venue');
    check('canje lleva al salón', true);

    // ── testigos: B en el salón, C en la calle ──
    const B = wsClient(); await B.opened;
    hello(B, { name: 'PuertaB', avatarId: 'neon' }, 'dev-go-b');
    await nextOfType(B, 'session.state');
    send(B, 'code.redeem', { code: codeB });
    await nextOfType(B, 'code.ok', 4000);
    await nextOfType(B, 'room.state', 4000, m => m.d.roomId === 'venue');
    const C = wsClient(); await C.opened;
    hello(C, { name: 'PuertaC', avatarId: 'luna' }, 'dev-go-c');
    await nextOfType(C, 'session.state');
    const uidA = stA.d.userId;

    // ── A sale a la calle ──
    A.messages.length = 0; B.messages.length = 0; C.messages.length = 0;
    send(A, 'stage.go', { stage: 'street' });
    const okStreet = await nextOfType(A, 'stage.ok', 4000, m => m.d?.stage === 'street').catch(() => null);
    check('stage.go street → stage.ok', !!okStreet && okStreet.d?.pos && Number.isFinite(okStreet.d.pos.x));
    const stStreet = await nextOfType(A, 'session.state', 4000, m => m.d?.stage === 'street').catch(() => null);
    check('session.state refleja stage=street', !!stStreet);
    check('salir conserva el rol (attendee)', stStreet?.d?.role === 'attendee');
    const rsStreet = await nextOfType(A, 'room.state', 4000, m => m.d?.roomId === 'street').catch(() => null);
    check('room.state de la calle', !!rsStreet && (rsStreet.d.members || []).some(m => m.userId === uidA));
    const leftB = await nextOfType(B, 'user.left', 4000, m => m.d?.userId === uidA).catch(() => null);
    check('el salón ve user.left de A', !!leftB);
    const joinedC = await nextOfType(C, 'user.joined', 4000, m => m.d?.user?.userId === uidA).catch(() => null);
    check('la calle ve user.joined de A', !!joinedC && joinedC.d.user.role === 'attendee');

    // ── A reingresa SIN código ──
    A.messages.length = 0; B.messages.length = 0;
    send(A, 'stage.go', { stage: 'venue' });
    const okVenue = await nextOfType(A, 'stage.ok', 4000, m => m.d?.stage === 'venue').catch(() => null);
    check('reingreso sin código → stage.ok venue', !!okVenue);
    const stVenue = await nextOfType(A, 'session.state', 4000, m => m.d?.stage === 'venue').catch(() => null);
    check('session.state refleja stage=venue', !!stVenue && stVenue.d.role === 'attendee');
    const joinedB = await nextOfType(B, 'user.joined', 4000, m => m.d?.user?.userId === uidA).catch(() => null);
    check('el salón ve user.joined de A', !!joinedB);

    // ── noop al mismo stage ──
    A.messages.length = 0;
    send(A, 'stage.go', { stage: 'venue' });
    await wait(600);
    check('stage.go al mismo stage no responde', !A.messages.some(m => m.t === 'stage.ok'));

    A.ws.close(); B.ws.close(); C.ws.close();
  } finally {
    await stopServer();
  }
  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  process.exit(failed.length ? 1 : 0);
})().catch(async e => {
  console.error('FATAL:', e.message);
  try { await stopServer(); } catch {}
  process.exit(1);
});
