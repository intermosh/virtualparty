/* Humo de la etapa 6 (audio del DJ — radio en vivo).
   Levanta el servidor como proceso hijo con storage aislado. Exit 1 si algo falla.
   0.9.1: sin pistas de fábrica — el catálogo arranca vacío y el test lo llena
   subiendo módulos (el .mod demo como fixture, dos subidas = dos pistas).
   Uso:  node tools/smoke-stage6.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');
const crypto = require('node:crypto');

const PORT = 3126;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test6-'));
const UPLOAD_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-upload6-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const DEMO_MOD = path.join(__dirname, '..', 'client', 'assets', 'tracks', 'ciberdelia-demo.mod');
const ADMIN = 'test-admin-token';

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const admin = (pathname, body, method = 'POST') => fetch(BASE + pathname, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const uploadMod = (name, buf) => fetch(`${BASE}/upload?name=` + encodeURIComponent(name), {
  method: 'POST',
  headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + ADMIN },
  body: buf,
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

let child = null;
async function startServer() {
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1', UPLOAD_DIR: UPLOAD_TMP, UPLOADS_MANIFEST: path.join(UPLOAD_TMP, 'uploads.json') },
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
  ws.on('message', raw => { try { messages.push(JSON.parse(raw.toString())); } catch { messages.push({ t: '__unparseable' }); } });
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, messages, opened };
}
const send = (c, t, d) => c.ws.send(JSON.stringify({ t, d }));
const nextOfType = (c, type, timeoutMs = 4000, pred = () => true) => new Promise((resolve, reject) => {
  const started = Date.now();
  const scan = () => {
    const msg = c.messages.find(m => m.t === type && pred(m));
    if (msg) return resolve(msg);
    if (Date.now() - started > timeoutMs) return reject(new Error('timeout esperando ' + type));
    setTimeout(scan, 25);
  };
  scan();
});
// igual que nextOfType pero ignorando mensajes que ya estaban en el backlog
const waitNext = (c, type, pred = () => true, timeoutMs = 4000) => {
  const from = c.messages.length;
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const scan = () => {
      const msg = c.messages.slice(from).find(m => m.t === type && pred(m));
      if (msg) return resolve(msg);
      if (Date.now() - started > timeoutMs) return reject(new Error('timeout esperando ' + type));
      setTimeout(scan, 25);
    };
    scan();
  });
};
// espaciado para el rate limiter (action: 2/s, burst 4) — el DJ "humano" no clickea tan rápido
const djWait = () => wait(600);
const hello = (c, profile, deviceId) => send(c, 'session.hello', { protocol: 1, profile, deviceId });
const joinWithCode = async (c, { deviceId, name, avatar, code }) => {
  hello(c, { name, avatarId: avatar }, deviceId);
  await nextOfType(c, 'session.state');
  const audioBefore = c.messages.find(m => m.t === 'audio.state'); // adjunto inicial
  send(c, 'code.redeem', { code });
  await nextOfType(c, 'code.ok', 4000);
  await nextOfType(c, 'room.state', 4000, m => m.d.roomId === 'venue');
  return { audioBefore };
};
const lastAudioState = c => c.messages.filter(m => m.t === 'audio.state').pop()?.d || null;

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  const gen = role => admin('/admin/codes/generate', { count: 1, role, maxUses: 1, prefix: role.slice(0, 4).toUpperCase() }).then(r => r.json());
  const djCode = (await gen('dj')).codes[0].code;
  const attCode = (await gen('attendee')).codes[0].code;
  const artCode = (await gen('artist')).codes[0].code;
  const modCode = (await gen('moderator')).codes[0].code;

  // ── catálogo público: arranca vacío (0.9.1, sin precargadas) ──
  const tracksRes = await fetch(`${BASE}/api/tracks`).then(r => r.json());
  check('/api/tracks arranca vacío (sin pistas de fábrica)', Array.isArray(tracksRes.tracks) && tracksRes.tracks.length === 0);

  // ── la calle recibe audio.state sin canjear ──
  const S = wsClient();
  await S.opened;
  hello(S, { name: 'CalleTest', avatarId: 'neon' }, 'dev-a6-street');
  const streetAudio = await nextOfType(S, 'audio.state', 4000);
  check('la calle recibe audio.state al adjuntarse', streetAudio && streetAudio.d.status === 'stopped' && 'serverNow' in streetAudio.d);

  // ── DJ canjea → recibe audio.state tras el canje ──
  const DJ = wsClient();
  await DJ.opened;
  const djJoin = await joinWithCode(DJ, { deviceId: 'dev-a6-dj', name: 'DJTest', avatar: 'rex', code: djCode });
  check('DJ recibe audio.state al adjuntarse (antes del canje)', !!djJoin.audioBefore);
  check('DJ recibe audio.state después del canje', DJ.messages.filter(m => m.t === 'audio.state').length >= 2);

  // ── attendee canjea ──
  const AT = wsClient();
  await AT.opened;
  await joinWithCode(AT, { deviceId: 'dev-a6-att', name: 'AttTest', avatar: 'neon', code: attCode });
  check('attendee recibe audio.state tras canjear', !!lastAudioState(AT));

  // ── transporte con catálogo vacío: error amable, no crash ──
  send(DJ, 'audio.control', { action: 'play' });
  const emptyPlay = await waitNext(DJ, 'error', m => m.d && m.d.code === 'not_found', 3000);
  check('play sin pistas → not_found "No hay pistas cargadas"', emptyPlay.d.code === 'not_found' && /No hay pistas/.test(emptyPlay.d.detail || ''));
  await djWait();
  send(DJ, 'audio.control', { action: 'skip' });
  const emptySkip = await waitNext(DJ, 'error', m => m.d && m.d.code === 'not_found', 3000);
  check('skip sin pistas → not_found', emptySkip.d.code === 'not_found');

  // ── el DJ llena el catálogo subiendo módulos (camino por defecto, sin flags) ──
  const demoBuf = fs.readFileSync(DEMO_MOD);
  const upA = await uploadMod('pista-a.mod', demoBuf);
  const upB = await uploadMod('pista-b.mod', demoBuf);
  check('subir módulo A → 200 (camino por defecto)', upA.status === 200 && upA.body.track?.id?.startsWith('upload-'));
  check('subir módulo B → 200 con id distinto', upB.status === 200 && upB.body.track?.id?.startsWith('upload-') && upB.body.track?.id !== upA.body.track?.id);
  const trackA = upA.body.track;
  const trackB = upB.body.track;
  const catalog = await fetch(`${BASE}/api/tracks`).then(r => r.json());
  check('el catálogo lista A y B (source upload, kind tracker)',
    (catalog.tracks || []).some(t => t.id === trackA.id && t.source === 'upload' && t.kind === 'tracker') &&
    (catalog.tracks || []).some(t => t.id === trackB.id && t.source === 'upload' && t.kind === 'tracker'));

  // ── DJ pone una pista → todos la reciben ──
  await djWait();
  const beforeSet = DJ.messages.filter(m => m.t === 'audio.state').length;
  send(DJ, 'audio.set', { trackId: trackA.id });
  await nextOfType(AT, 'audio.state', 4000, m => m.d.status === 'playing' && m.d.trackId === trackA.id);
  check('attendee recibe audio.state playing tras audio.set', lastAudioState(AT)?.status === 'playing');
  await wait(150);
  const djSet = lastAudioState(DJ);
  check('audio.set fija playing + url + name + kind + loop', djSet?.status === 'playing' && djSet?.url?.endsWith('.mod') && djSet?.name === trackA.name && djSet?.kind === 'tracker' && djSet?.loop === true);
  check('audio.state trae serverNow y startAt', Number.isFinite(djSet?.serverNow) && Number.isFinite(djSet?.startAt) && djSet.startAt > 0);
  check('el DJ recibió el broadcast de su propia pista', DJ.messages.filter(m => m.t === 'audio.state').length > beforeSet);

  // ── attendee NO puede controlar el audio ──
  send(AT, 'audio.set', { trackId: trackB.id });
  const attForbid = await nextOfType(AT, 'error', 3000, m => m.d.code === 'forbidden');
  check('attendee → audio.set devuelve forbidden', attForbid.d.code === 'forbidden');
  send(AT, 'audio.control', { action: 'skip' });
  const attForbid2 = await nextOfType(AT, 'error', 3000, m => m.d.code === 'forbidden');
  check('attendee → audio.control devuelve forbidden', attForbid2.d.code === 'forbidden');

  // ── artista SÍ puede controlar el audio ──
  const AR = wsClient();
  await AR.opened;
  await joinWithCode(AR, { deviceId: 'dev-a6-art', name: 'ArtTest', avatar: 'neon', code: artCode });
  await djWait();
  send(AR, 'audio.control', { action: 'skip' });
  await waitNext(AR, 'audio.state', m => m.d.status === 'playing');
  check('artista puede pasar pista (skip A→B)', lastAudioState(AR)?.trackId === trackB.id);

  // ── moderador NO puede controlar el audio ──
  const MD = wsClient();
  await MD.opened;
  await joinWithCode(MD, { deviceId: 'dev-a6-mod', name: 'ModTest', avatar: 'rex', code: modCode });
  send(MD, 'audio.control', { action: 'pause' });
  const modForbid = await nextOfType(MD, 'error', 3000, m => m.d.code === 'forbidden');
  check('moderador → audio.control devuelve forbidden', modForbid.d.code === 'forbidden');

  // ── pause congela offsetSec ──
  await djWait();
  send(DJ, 'audio.control', { action: 'pause' });
  await waitNext(DJ, 'audio.state', m => m.d.status === 'paused');
  const paused = lastAudioState(DJ);
  check('pause congela offsetSec y startAt=0', paused?.status === 'paused' && paused?.startAt === 0 && Number.isFinite(paused?.offsetSec) && paused.offsetSec >= 0);

  // ── play reanuda desde el offset congelado ──
  await djWait();
  send(DJ, 'audio.control', { action: 'play' });
  await waitNext(DJ, 'audio.state', m => m.d.status === 'playing');
  const resumed = lastAudioState(DJ);
  check('play reanuda (playing + startAt fresco)', resumed?.status === 'playing' && resumed?.startAt > 0);

  // ── restart vuelve a 0 ──
  await djWait();
  send(DJ, 'audio.control', { action: 'restart' });
  await waitNext(DJ, 'audio.state', m => m.d.status === 'playing' && m.d.offsetSec === 0 && m.d.trackId === trackB.id);
  check('restart fija offsetSec=0 y sigue sonando', true);

  // ── skip envuelve el catálogo (2 pistas subidas: B→A→B) ──
  await djWait();
  send(DJ, 'audio.control', { action: 'skip' });
  await waitNext(DJ, 'audio.state', m => m.d.status === 'playing' && m.d.trackId === trackA.id);
  check('skip envuelve al principio del catálogo', lastAudioState(DJ)?.trackId === trackA.id);
  await djWait();
  send(DJ, 'audio.control', { action: 'skip' });
  await waitNext(DJ, 'audio.state', m => m.d.status === 'playing' && m.d.trackId === trackB.id);
  check('skip avanza al siguiente tema', lastAudioState(DJ)?.trackId === trackB.id);

  // ── trackId inválido ──
  await djWait();
  send(DJ, 'audio.set', { trackId: 'no-existe-este-track' });
  const notFound = await waitNext(DJ, 'error', m => m.d && m.d.code === 'not_found', 3000);
  check('audio.set con trackId inexistente → not_found', notFound.d.code === 'not_found');

  // ── la calle también recibe los cambios ──
  await djWait();
  send(DJ, 'audio.control', { action: 'restart' });
  await waitNext(S, 'audio.state', m => m.d.status === 'playing');
  check('la calle recibe el broadcast de audio en vivo', lastAudioState(S)?.status === 'playing');

  // ── rate limit de acciones: feedback explícito (no silencioso) ──
  const rlFrom = DJ.messages.length;
  for (let i = 0; i < 8; i++) send(DJ, 'audio.control', { action: 'restart' });
  const rl = await new Promise(resolve => {
    const started = Date.now();
    const scan = () => {
      const msg = DJ.messages.slice(rlFrom).find(m => m.t === 'error' && m.d && m.d.code === 'rate_limited');
      if (msg) return resolve(msg);
      if (Date.now() - started > 2500) return resolve(null);
      setTimeout(scan, 25);
    };
    scan();
  });
  check('ráfaga de acciones del DJ → rate_limited explícito', !!rl);

  // ── camino legacy: con el flag, el MP3 sube y aparece en el catálogo ──
  // (el MP3 está anulado por defecto desde 0.9.0; el flag restaura el camino 0.8.1)
  await admin('/admin/config', { 'audio.upload.legacyAudioEnabled': true }, 'PUT');
  const mp3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), crypto.randomBytes(300 * 1024)]);
  const up = await fetch(`${BASE}/upload?name=smoke-track.mp3`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/mpeg', Authorization: 'Bearer ' + ADMIN },
    body: mp3,
  });
  const upBody = await up.json().catch(() => ({}));
  check('POST /upload acepta un mp3 (DJ, flag legacy)', up.status === 200 && upBody.track?.id?.startsWith('upload-') && upBody.track?.url?.startsWith('/assets/uploads/'));
  const tracksAfterUpload = await fetch(`${BASE}/api/tracks`).then(r => r.json());
  check('la pista subida aparece en /api/tracks (source upload)', (tracksAfterUpload.tracks || []).some(t => t.id === upBody.track?.id && t.source === 'upload'));
  // el límite ahora sale de config (audio.maxUploadMb) — se lee en vivo
  await admin('/admin/config', { 'audio.maxUploadMb': 1 }, 'PUT');
  const big = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), crypto.randomBytes(2 * 1024 * 1024)]);
  const upBig = await fetch(`${BASE}/upload?name=too-big.mp3`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/mpeg', Authorization: 'Bearer ' + ADMIN },
    body: big,
  });
  check('audio.maxUploadMb=1 → archivo de 2 MB → 413', upBig.status === 413);
  const upNoAuth = await fetch(`${BASE}/upload?name=nope.mp3`, { method: 'POST', headers: { 'Content-Type': 'audio/mpeg' }, body: mp3 });
  check('POST /upload sin token → 401/403', upNoAuth.status === 401 || upNoAuth.status === 403);

  // ── persistencia: restart del servidor restaura la pista subida ──
  await stopServer();
  await startServer();
  const S2 = wsClient();
  await S2.opened;
  hello(S2, { name: 'VueltaTest', avatarId: 'neon' }, 'dev-a6-vuelta');
  const restored = await nextOfType(S2, 'audio.state', 4000);
  check('tras restart, audio.json restaura la pista', restored.d.trackId === trackB.id && restored.d.status === 'playing' && restored.d.kind === 'tracker');
  S2.ws.close();

  // ── config: grupo Audio validado por schema ──
  const putOk = await admin('/admin/config', { 'audio.syncToleranceMs': 500, 'audio.street.gain': 0.5 }, 'PUT');
  const putBody = await putOk.json();
  check('PUT /admin/config acepta campos Audio del schema', putOk.ok && putBody.config?.audio?.syncToleranceMs === 500 && putBody.config?.audio?.street?.gain === 0.5);
  const putBad = await admin('/admin/config', { 'audio.syncToleranceMs': 10 }, 'PUT');
  check('syncToleranceMs fuera de rango → 400', putBad.status === 400);
  const putBad2 = await admin('/admin/config', { 'audio.screenWhenTrackPlaying': 'loud' }, 'PUT');
  check('enum inválido → 400', putBad2.status === 400);

  // ── config pública expone audio (para el cliente) ──
  const pub = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('/api/config expone audio.street y syncToleranceMs', Number.isFinite(pub.audio?.syncToleranceMs) && Number.isFinite(pub.audio?.street?.lowpassHz));

  DJ.ws.close(); AT.ws.close(); AR.ws.close(); MD.ws.close(); S.ws.close();
  await stopServer();
  fs.rmSync(STORAGE, { recursive: true, force: true });
  fs.rmSync(UPLOAD_TMP, { recursive: true, force: true });

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) { console.error('FALLARON:', failed.map(([n]) => n).join(' | ')); process.exit(1); }
  console.log('SMOKE etapa 6: OK 🎧');
})().catch(async e => {
  console.error('SMOKE etapa 6 FALLÓ:', e);
  await stopServer();
  process.exit(1);
});
