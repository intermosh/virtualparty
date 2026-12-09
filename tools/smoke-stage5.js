/* Humo de la etapa 5 (chat de proximidad, menciones, roles, moderación).
   Levanta el servidor como proceso hijo con storage aislado. Exit 1 si algo falla.

   Uso:  node tools/smoke-stage5.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3126;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test5-'));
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
const hasOfType = (c, type, pred = () => true) => c.messages.some(m => m.t === type && pred(m));
const hello = (c, profile, deviceId, token) => send(c, 'session.hello', token ? { protocol: 1, token, deviceId } : { protocol: 1, profile, deviceId });
const joinWithCode = async (c, { deviceId, name, avatar, code }) => {
  hello(c, { name, avatarId: avatar }, deviceId);
  const st = await nextOfType(c, 'session.state');
  send(c, 'code.redeem', { code });
  await nextOfType(c, 'code.ok', 4000);
  await nextOfType(c, 'room.state', 4000, m => m.d.roomId === 'venue');
  return st.d; // contiene userId inicial; tras el canje el userId NO cambia
};
/** Espera el userId de un nombre: primero escanea, si no espera user.joined/room.state. */
const userIdByName = async (watcher, name, timeoutMs = 4000) => {
  const tryScan = () => {
    for (const m of watcher.messages) {
      if (m.t === 'user.joined' && m.d?.user?.name === name) return m.d.user.userId;
      if (m.t === 'room.state' && Array.isArray(m.d?.members)) {
        const hit = m.d.members.find(x => x.name === name);
        if (hit) return hit.userId;
      }
    }
    return null;
  };
  const hit = tryScan();
  if (hit) return hit;
  try {
    await nextOfType(watcher, 'user.joined', timeoutMs, m => m.d?.user?.name === name);
    return tryScan();
  } catch {
    // última chance: room.state reciente
    const rs = watcher.messages.filter(m => m.t === 'room.state').pop();
    const hitRs = rs?.d?.members?.find(x => x.name === name);
    return hitRs ? hitRs.userId : null;
  }
};

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // ── lote de códigos con roles ──
  const gen = role => admin('/admin/codes/generate', { count: 1, role, maxUses: 1, prefix: role.slice(0, 4).toUpperCase() }).then(r => r.json());
  const modCode = (await gen('moderator')).codes[0].code;
  const attA = (await gen('attendee')).codes[0].code;
  const attB = (await gen('attendee')).codes[0].code;
  const guestCode = (await gen('guest')).codes[0].code;
  const artistCode = (await gen('artist')).codes[0].code;
  const mod2Code = (await gen('moderator')).codes[0].code;

  // ── 1) la calle: chat deshabilitado, burbujas sí ──
  const S = wsClient();
  await S.opened;
  hello(S, { name: 'StreetCat', avatarId: 'neon' }, 'dev-s5-street');
  await nextOfType(S, 'session.state');
  send(S, 'chat.send', { text: 'hola?' });
  const chatDisabled = await nextOfType(S, 'error', 2500, m => m.d.code === 'chat_disabled');
  check('la calle: chat deshabilitado → chat_disabled', chatDisabled.d.code === 'chat_disabled');
  send(S, 'bubble.send', { emoji: '🎉' });
  const bubble = await nextOfType(S, 'bubble.show', 2500);
  check('la calle: guest puede tirar burbujas', bubble.d.emoji === '🎉');
  send(S, 'bubble.send', { emoji: '💩' });
  const badBubble = await nextOfType(S, 'error', 2500, m => m.d.code === 'bad_message');
  check('burbuja fuera de la lista → bad_message', badBubble.d.code === 'bad_message');

  // ── 2) moderador Alfi entra al venue (código rol moderator) ──
  const A = wsClient();
  await A.opened;
  await joinWithCode(A, { deviceId: 'dev-s5-a', name: 'Alfi', avatar: 'rex', code: modCode });
  const stateA = await nextOfType(A, 'session.state', 1500, m => m.d.role === 'moderator').catch(() => null);
  check('moderador entra al salón con rol moderator', !!stateA && stateA.d.role === 'moderator');

  // ── 3) Benito y Caro (attendee) ──
  const B = wsClient();
  await B.opened;
  await joinWithCode(B, { deviceId: 'dev-s5-b', name: 'Benito', avatar: 'neon', code: attA });
  const C = wsClient();
  await C.opened;
  await joinWithCode(C, { deviceId: 'dev-s5-c', name: 'Caro', avatar: 'luna', code: attB });

  // radio chico para la prueba de rango: radius 1
  const putRadius = await admin('/admin/config', { 'chat.radius': 1 }, 'PUT');
  check('PUT chat.radius=1 aceptado', putRadius.status === 200);

  // Caro camina lejos (borde del mapa); Benito queda en el spawn
  send(C, 'move.goto', { x: 1, y: 17 });
  await nextOfType(C, 'room.path', 3000);
  // caminar ~15 tiles a 3.5 t/s ≈ 4.3 s (el servidor fija el ritmo)
  await wait(5200);

  send(A, 'chat.send', { text: 'hola a todos' });
  const bGot = await nextOfType(B, 'chat.message', 2500, m => m.d.text === 'hola a todos');
  check('radio: Benito (pegado) recibe el mensaje', bGot.d.name === 'Alfi');
  await wait(400);
  const cGot = hasOfType(C, 'chat.message', m => m.d.text === 'hola a todos');
  check('radio: Caro (lejos) NO recibe el mensaje local', !cGot);

  // ── 4) mención atraviesa el radio ──
  send(A, 'chat.send', { text: '@Caro hola!' });
  const cMention = await nextOfType(C, 'chat.message', 2500, m => m.d.text.includes('@Caro'));
  check('la mención atraviesa el radio (mentionBypassesRange)', (cMention.d.mentions || []).length >= 1);

  // ── 5) scope global: attendee no puede; artist sí ──
  send(B, 'chat.send', { text: 'a toda la sala', scope: 'global' });
  const globalForbidden = await nextOfType(B, 'error', 2500, m => m.d.code === 'forbidden');
  check('attendee con scope global → forbidden', globalForbidden.d.code === 'forbidden');
  const E = wsClient();
  await E.opened;
  await joinWithCode(E, { deviceId: 'dev-s5-e', name: 'ElArtista', avatar: 'neon', code: artistCode });
  // Radio sigue en 1: Caro está lejos de todos. El mensaje global debe llegarle igual.
  send(E, 'chat.send', { text: 'arranca el show', scope: 'global' });
  const cGlobal = await nextOfType(C, 'chat.message', 2500, m => m.d.text === 'arranca el show' && m.d.global === true);
  check('artist scope global → llega a la sala completa', cGlobal.d.global === true);

  // ── 6) guest con código no puede chatear (cap chat.local) ──
  const G = wsClient();
  await G.opened;
  await joinWithCode(G, { deviceId: 'dev-s5-g', name: 'GuestGuy', avatar: 'luna', code: guestCode });
  send(G, 'chat.send', { text: 'puedo hablar?' });
  const gForbidden = await nextOfType(G, 'error', 2500, m => m.d.code === 'forbidden');
  check('guest con código: entra pero sin chat (chat.local)', gForbidden.d.code === 'forbidden');

  // ── 7) silencio: mute 5 min → B no puede chatear, SÍ puede bubear ──
  const benitoId = await userIdByName(A, 'Benito');
  const caroId = await userIdByName(A, 'Caro');
  const guestId = await userIdByName(A, 'GuestGuy');
  const artistId = await userIdByName(A, 'ElArtista');
  check('el moderador ve a Benito en el room.state/joined', !!benitoId);

  send(A, 'mod.mute', { userId: benitoId, minutes: 5 });
  const modOk = await nextOfType(A, 'mod.ok', 2500, m => m.d.action === 'mute');
  check('mod.mute → mod.ok', modOk.d.userId === benitoId);
  const moderated = await nextOfType(B, 'moderated', 2500, m => m.d.action === 'mute');
  check('el silenciado recibe moderated { action: mute }', moderated.d.minutes === 5);
  send(B, 'chat.send', { text: 'me quedo callado?' });
  const mutedErr = await nextOfType(B, 'error', 2500, m => m.d.code === 'muted');
  check('silenciado intenta chatear → error muted', mutedErr.d.code === 'muted');
  send(B, 'bubble.send', { emoji: '🎉' });
  const bubbleOk = await nextOfType(A, 'bubble.show', 2500, m => m.d.userId === benitoId);
  check('muted NO bloquea burbujas (muteBlocksBubbles=false)', bubbleOk.d.userId === benitoId);
  // minutos fuera de la lista config → rechazado
  send(A, 'mod.mute', { userId: caroId, minutes: 7 });
  const badMinutes = await nextOfType(A, 'error', 2500, m => m.d.code === 'bad_message');
  check('mute con minutos fuera de la config → bad_message', badMinutes.d.code === 'bad_message');
  send(A, 'mod.unmute', { userId: benitoId });
  await nextOfType(A, 'mod.ok', 2500, m => m.d.action === 'unmute');
  await wait(1150); // respetar limits.chat (1 msg/s): el servidor descarta en silencio si se supera
  send(B, 'chat.send', { text: 'ya puedo hablar' });
  const bBack = await nextOfType(A, 'chat.message', 4000, m => m.d.text === 'ya puedo hablar').catch(() => null);
  if (!bBack) {
    const lastErr = B.messages.filter(m => m.t === 'error').pop();
    console.log('   [debug] error de B tras unmute:', lastErr ? JSON.stringify(lastErr.d) : '(ninguno)');
  }
  check('tras unmute, Benito vuelve a chatear', !!bBack);

  // ── 8) attendee NO puede moderar ──
  send(B, 'mod.mute', { userId: artistId, minutes: 5 });
  const bNoMod = await nextOfType(B, 'error', 2500, m => m.d.code === 'forbidden');
  check('attendee → mod.mute → forbidden (falta cap)', bNoMod.d.code === 'forbidden');

  // ── 9) rango: un moderador no puede silenciar a otro del mismo rango ──
  const H = wsClient();
  await H.opened;
  await joinWithCode(H, { deviceId: 'dev-s5-h', name: 'Hugo', avatar: 'rex', code: mod2Code });
  const hugoId = await userIdByName(A, 'Hugo');
  check('el moderador ve conectar a Hugo', !!hugoId);
  send(A, 'mod.mute', { userId: hugoId, minutes: 5 });
  const rankGuard = await nextOfType(A, 'error', 2500, m => m.d.code === 'forbidden' && /rango/i.test(m.d.detail || ''));
  check('mod NO puede silenciar a mod de igual rango', rankGuard.d.code === 'forbidden');

  // ── 10) badges en el room.state (badge_mod para Alfi/Hugo) ──
  const badgeVisible = A.messages.some(m => JSON.stringify(m.d ?? {}).includes('\"badge\":\"badge_mod\"'));
  check('el presence lleva badge_mod', badgeVisible);

  // ── 11) kick: Caro es expulsada → reconexión sigue bloqueada (deviceId) ──
  send(A, 'mod.kick', { userId: caroId });
  await nextOfType(A, 'mod.ok', 2500, m => m.d.action === 'kick');
  const cKicked = await nextOfType(C, 'kicked', 2500, m => m.d.reason === 'kick');
  check('el kickeado recibe kicked { reason: kick }', cKicked.d.by === 'Alfi');
  const leftMsg = await nextOfType(A, 'user.left', 3000, m => m.d.userId === caroId && m.d.reason === 'kicked');
  check('la sala recibe user.left reason kicked', leftMsg.d.reason === 'kicked');
  await wait(400);
  const C2 = wsClient();
  await C2.opened;
  const oldToken = C.messages.find(m => m.t === 'session.state' && m.d.token)?.d?.token;
  hello(C2, null, 'dev-s5-c', oldToken); // reconexión con mismo deviceId+token
  const kickedErr = await nextOfType(C2, 'error', 2500, m => m.d.code === 'kicked');
  check('el kickeado NO puede reingresar durante el cooldown', kickedErr.d.retryAfterMs > 0);
  C2.ws.close();

  // ── 12) ban: GuestGuy baneado → reconexión bloqueada para siempre ──
  send(A, 'mod.ban', { userId: guestId });
  await nextOfType(A, 'mod.ok', 2500, m => m.d.action === 'ban');
  const gKicked = await nextOfType(G, 'kicked', 2500, m => m.d.reason === 'ban');
  check('el baneado recibe kicked { reason: ban }', gKicked.d.reason === 'ban');
  await wait(400);
  const G2 = wsClient();
  await G2.opened;
  hello(G2, { name: 'GuestGuy2', avatarId: 'luna' }, 'dev-s5-g'); // mismo deviceId, perfil nuevo
  const bannedErr = await nextOfType(G2, 'error', 2500, m => m.d.code === 'banned');
  check('el baneado NO puede crear sesión nueva con el mismo deviceId', bannedErr.d.code === 'banned');
  G2.ws.close();

  // ── 13) mod.log contiene las acciones ──
  send(A, 'mod.log', { limit: 20 });
  const modLog = await nextOfType(A, 'mod.log', 2500);
  const kinds = new Set((modLog.d.entries || []).map(e => e.kind));
  check('mod.log incluye mute, kick y ban', kinds.has('mute') && kinds.has('kick') && kinds.has('ban'));

  // ── 14) /admin/moderation/log ──
  const audit = await admin('/admin/moderation/log', undefined, 'GET').then(r => r.json());
  const auditKinds = new Set((audit.entries || []).map(e => e.kind));
  check('/admin/moderation/log incluye las acciones de moderación', audit.ok && auditKinds.has('mute') && auditKinds.has('kick') && auditKinds.has('ban'));

  // ── restaurar radio del salón a 3 ──
  const putBack = await admin('/admin/config', { 'chat.radius': 3 }, 'PUT');
  check('radius restaurado a 3', putBack.status === 200);

  await stopServer();
  fs.rmSync(STORAGE, { recursive: true, force: true });
  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n══════════ RESUMEN: ${results.length - failed.length}/${results.length} OK ══════════`);
  process.exit(failed.length ? 1 : 0);
})().catch(async e => {
  console.error('FATAL:', e);
  try {
    for (const c of [S, A, B, C, E, G, H]) {
      if (!c) continue;
      const last = c.messages.slice(-4).map(m => m.t + ':' + JSON.stringify(m.d).slice(0, 120));
      console.error('--- ultimos mensajes:', JSON.stringify(last, null, 1));
    }
  } catch { /* noop */ }
  await stopServer();
  process.exit(1);
});
