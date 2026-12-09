/* Humo de la etapa tracker (0.9.0): subida/listado/borrado de módulos, flag
   legacy, cuota, migración de config y kind en audio.state.
   Servidor aislado: storage temporal · UPLOAD_DIR temporal · RESTART_NOTICE_MS=1200.
   Exit 1 si algo falla.
   Uso:  node tools/smoke-tracker.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3142;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-tracker-'));
const UPLOAD_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-trackup-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const DEMO_MOD = path.join(__dirname, '..', 'client', 'assets', 'tracks', 'ciberdelia-demo.mod');
const ADMIN = 'smoke-tracker-admin';

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));

let child = null;
async function startServer() {
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1', UPLOAD_DIR: UPLOAD_TMP, UPLOADS_MANIFEST: path.join(UPLOAD_TMP, 'uploads.json'), RESTART_NOTICE_MS: '1200' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.env.DEBUG && process.stdout.write('[srv] ' + d));
  child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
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
  await Promise.race([exited, wait(10000)]);
  child = null;
}

const admin = (pathname, body, method = 'POST') => fetch(BASE + pathname, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const upload = (name, buf, token = ADMIN, contentType = 'application/octet-stream') =>
  fetch(`${BASE}/upload?name=` + encodeURIComponent(name), {
    method: 'POST',
    headers: { 'Content-Type': contentType, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: buf,
  }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const tracks = () => fetch(`${BASE}/api/tracks`).then(r => r.json()).then(j => j.tracks || []);
const pubConfig = () => fetch(`${BASE}/api/config`).then(r => r.json());
const uploadDirFiles = () => fs.readdirSync(UPLOAD_TMP).filter(f => f !== 'uploads.json').sort();

// ── WS mínimo (DJ para audio.set/control + token de sesión) ──
function wsClient() {
  const ws = new WebSocket(WS_URL);
  const messages = [];
  ws.on('message', raw => {
    try { messages.push(JSON.parse(raw.toString())); } catch { messages.push({ t: '__unparseable' }); }
  });
  return { ws, messages, opened: new Promise(r => ws.on('open', r)) };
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
const lastAudioState = c => c.messages.filter(m => m.t === 'audio.state').pop()?.d || null;
async function joinAs(role, name) {
  const c = wsClient();
  await c.opened;
  send(c, 'session.hello', { protocol: 1, profile: { name, avatarId: 'rex' }, deviceId: 'dev-tracker-' + role });
  await nextOfType(c, 'session.state');
  const code = (await (await admin('/admin/codes/generate', { count: 1, role, maxUses: 1 })).json()).codes[0].code;
  send(c, 'code.redeem', { code });
  await nextOfType(c, 'code.ok', 4000);
  await nextOfType(c, 'room.state', 4000, m => m.d.roomId === 'venue');
  return c;
}
const sessionTokenOf = c => c.messages.find(m => m.t === 'session.state' && m.d?.token)?.d?.token || null;

// fixtures mínimas que pasan la compuerta gruesa del servidor (firma + tamaño)
const goodMod = crypto.randomBytes(1200);
const goodXm = Buffer.concat([Buffer.from('Extended Module: '), Buffer.alloc(200)]);
const goodIt = Buffer.concat([Buffer.from('IMPM'), Buffer.alloc(300)]);
const goodS3m = Buffer.concat([Buffer.alloc(44), Buffer.from('SCRM'), Buffer.alloc(100)]);
const goodMptm = crypto.randomBytes(200);
const badXm = Buffer.alloc(200, 0x58); // 200 × 'X': sin firma
const fakeMp3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), crypto.randomBytes(2048)]);

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // ── 0. versión + CSP ──
  {
    const hz = await fetch(`${BASE}/healthz`).then(r => r.json());
    check('/healthz.version es 0.9.12', hz.version === '0.9.12');
    const csp = (await fetch(`${BASE}/`).then(r => r.headers.get('content-security-policy'))) || '';
    check("CSP trae 'wasm-unsafe-eval' en script-src", csp.includes("'wasm-unsafe-eval'"));
  }

  // ── 1. el .mod demo sube y se lista con kind tracker ──
  const demoBuf = fs.readFileSync(DEMO_MOD);
  check('fixture demo .mod existe y pesa ≤ 20 KB', demoBuf.length > 0 && demoBuf.length <= 20 * 1024);
  const upDemo = await upload('fiesta-demo.mod', demoBuf);
  check('subir .mod demo con token → 200', upDemo.status === 200 && upDemo.body.track?.id?.startsWith('upload-'));
  const demoId = upDemo.body.track?.id;
  const demoUrl = upDemo.body.track?.url;
  check('entrada del módulo trae kind/format/bytes', upDemo.body.track?.kind === 'tracker'
    && upDemo.body.track?.format === '.mod' && upDemo.body.track?.bytes === demoBuf.length);
  const catalog1 = await tracks();
  check('/api/tracks incluye el .mod con kind tracker',
    catalog1.some(t => t.id === demoId && t.kind === 'tracker' && t.source === 'upload'));
  check('sin precargadas (0.9.1): el catálogo trae solo uploads',
    catalog1.length > 0 && catalog1.every(t => t.source === 'upload'));

  // ── 1b. los 5 formatos suben y se listan ──
  for (const [name, buf] of [['f.xm', goodXm], ['f.s3m', goodS3m], ['f.it', goodIt], ['f.mptm', goodMptm], ['f.mod', goodMod]]) {
    const r = await upload(name, buf);
    check(`subir ${name} → 200`, r.status === 200 && r.body.track?.kind === 'tracker');
  }

  // ── 2. MP3 anulado por defecto: 403 + nada escrito ──
  const before = uploadDirFiles();
  const upMp3 = await upload('tema.mp3', fakeMp3, ADMIN, 'audio/mpeg');
  check('MP3 con legacyAudioEnabled=false → 403 legacy_audio_disabled',
    upMp3.status === 403 && upMp3.body.error === 'legacy_audio_disabled');
  check('el 403 no escribió nada en UPLOAD_DIR', JSON.stringify(uploadDirFiles()) === JSON.stringify(before));

  // ── 3. con el flag, el camino legacy funciona ──
  await admin('/admin/config', { 'audio.upload.legacyAudioEnabled': true }, 'PUT');
  const upMp3b = await upload('tema.mp3', fakeMp3, ADMIN, 'audio/mpeg');
  check('MP3 con legacyAudioEnabled=true → 200 (camino intacto)', upMp3b.status === 200 && !!upMp3b.body.track?.id);
  const catalog2 = await tracks();
  check('el MP3 subido se lista con kind audio (deducido)',
    catalog2.some(t => t.id === upMp3b.body.track?.id && t.kind === 'audio'));

  // ── 4. rechazos: firma rota, extensión, tamaño, cuota ──
  const upBadXm = await upload('roto.xm', badXm);
  check('XM con firma rota → 400 bad_module', upBadXm.status === 400 && upBadXm.body.error === 'bad_module');
  const upTxt = await upload('nota.txt', Buffer.from('hola'));
  check('extensión no soportada → 400 format_not_supported', upTxt.status === 400 && upTxt.body.error === 'format_not_supported');
  await admin('/admin/config', { 'audio.upload.maxModuleMb': 1 }, 'PUT');
  const upBig = await upload('grande.mod', crypto.randomBytes(2 * 1024 * 1024));
  check('módulo > maxModuleMb → 413 module_too_big', upBig.status === 413 && upBig.body.error === 'module_too_big');
  await admin('/admin/config', { 'audio.upload.maxModuleMb': 4 }, 'PUT');
  await admin('/admin/config', { 'audio.upload.quotaMb': 1 }, 'PUT');
  const q1 = await upload('q1.mod', crypto.randomBytes(600 * 1024));
  const q2 = await upload('q2.mod', crypto.randomBytes(600 * 1024));
  check('cuota: el primero entra (200)', q1.status === 200);
  check('cuota excedida → 413 quota_exceeded', q2.status === 413 && q2.body.error === 'quota_exceeded');
  await admin('/admin/config', { 'audio.upload.quotaMb': 200 }, 'PUT');

  // ── 4b. schema: rangos de los campos nuevos ──
  for (const [patch, label] of [
    [{ 'audio.upload.maxModuleMb': 99 }, 'maxModuleMb=99'],
    [{ 'audio.tracker.gainDb': 99 }, 'gainDb=99'],
    [{ 'audio.tracker.reseekMinGapMs': 1 }, 'reseekMinGapMs=1'],
    [{ 'audio.tracker.interpolation': 'fancy' }, "interpolation='fancy'"],
    [{ 'audio.upload.quotaMb': 0 }, 'quotaMb=0'],
  ]) {
    const r = await admin('/admin/config', patch, 'PUT');
    check(`PUT inválido (${label}) → 400`, r.status === 400);
  }

  // ── 5. auth de subida sin cambios ──
  const upNoAuth = await upload('sin-cred.mod', goodMod, null);
  check('subir sin credencial → 401', upNoAuth.status === 401);
  const dj = await joinAs('dj', 'DjTracker');
  const djToken = sessionTokenOf(dj);
  check('sesión DJ tiene token', !!djToken);
  const upSession = await upload('por-sesion.mod', goodMod, djToken);
  check('sesión con cap audio.upload → 200', upSession.status === 200);
  const sessionModId = upSession.body.track?.id;

  // ── 8a. audio.state incluye kind ──
  send(dj, 'audio.set', { trackId: sessionModId });
  await waitNext(dj, 'audio.state', m => m.d.status === 'playing' && m.d.trackId === sessionModId);
  check('audio.state del módulo trae kind=tracker', lastAudioState(dj)?.kind === 'tracker');
  const legacyMp3Id = upMp3b.body.track?.id;
  send(dj, 'audio.set', { trackId: legacyMp3Id });
  await waitNext(dj, 'audio.state', m => m.d.status === 'playing' && m.d.trackId === legacyMp3Id);
  check('audio.state del MP3 legacy trae kind=audio', lastAudioState(dj)?.kind === 'audio');

  // ── 6. borrado admin ──
  send(dj, 'audio.set', { trackId: sessionModId });
  await waitNext(dj, 'audio.state', m => m.d.status === 'playing' && m.d.trackId === sessionModId);
  const del409 = await admin('/admin/uploads/delete', { id: sessionModId });
  check('borrar la pista que suena → 409', del409.status === 409);
  check('el 409 no borró el archivo', (await tracks()).some(t => t.id === sessionModId));
  send(dj, 'audio.control', { action: 'stop' });
  await waitNext(dj, 'audio.state', m => m.d.status === 'stopped');
  const modUrl = (await tracks()).find(t => t.id === sessionModId)?.url || '';
  const modFile = path.join(UPLOAD_TMP, path.basename(modUrl));
  const delOk = await admin('/admin/uploads/delete', { id: sessionModId });
  check('borrar con la pista parada → 200', delOk.status === 200);
  check('borrado: sale del catálogo y del disco',
    !(await tracks()).some(t => t.id === sessionModId) && !fs.existsSync(modFile));
  const del404 = await admin('/admin/uploads/delete', { id: sessionModId });
  check('borrar dos veces → 404', del404.status === 404);
  const delNoAuth = await fetch(`${BASE}/admin/uploads/delete`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: demoId }),
  });
  check('borrar sin token → 401', delNoAuth.status === 401);
  dj.ws.close();

  // ediciones del admin que la migración debe respetar + estado legacy
  await admin('/admin/config', { 'audio.duckLevel': 0.42, 'audio.maxUploadMb': 66 }, 'PUT');
  const vBefore = (await pubConfig()).configVersion;
  await stopServer();

  // ── 7+8b. storage legado: upload parcial (edición admin), tracker ausente, audio.json huérfano ──
  {
    const cfgPath = path.join(STORAGE, 'config.json');
    const stored = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    stored.audio.upload = { legacyAudioEnabled: true, maxModuleMb: 7 }; // edición parcial del admin
    delete stored.audio.tracker;
    fs.writeFileSync(cfgPath, JSON.stringify(stored));
    fs.writeFileSync(path.join(STORAGE, 'audio.json'), JSON.stringify({
      status: 'playing', trackId: 'pista-que-ya-no-existe', url: '/assets/tracks/no-existe.mp3',
      name: 'Pista vieja', startAt: Date.now() - 5000, offsetSec: 10, loop: true, updatedAt: Date.now(),
    }));
  }
  await startServer();
  {
    const cfg = await pubConfig();
    check('migración bumpea configVersion exactamente +1', cfg.configVersion === vBefore + 1);
    check('bloque tracker ausente → defaults', cfg.audio?.tracker?.interpolation === 'linear'
      && cfg.audio?.tracker?.gainDb === 0 && cfg.audio?.tracker?.reseekMinGapMs === 8000);
    check('bloque upload parcial: edición intacta + resto defaulteado',
      cfg.audio?.upload?.legacyAudioEnabled === true && cfg.audio?.upload?.maxModuleMb === 7
      && cfg.audio?.upload?.trackerEnabled === true && cfg.audio?.upload?.quotaMb === 200);
    check('ediciones fuera de los bloques intactas', cfg.audio?.duckLevel === 0.42 && cfg.audio?.maxUploadMb === 66);
    // audio.json huérfano (0.9.1): el arranque resetea a silencio en vez de colgar una URL 404
    const g = wsClient();
    await g.opened;
    send(g, 'session.hello', { protocol: 1, profile: { name: 'Huerfano', avatarId: 'rex' }, deviceId: 'dev-tracker-old' });
    const st = await nextOfType(g, 'audio.state', 4000);
    check('audio.json huérfano → boot resetea a silencio',
      st.d.status === 'stopped' && st.d.trackId === null && st.d.url === null);
    g.ws.close();
  }
  await stopServer();

  // ── 8c. audio.json sin kind pero con pista existente: re-basea y sigue sonando ──
  fs.writeFileSync(path.join(STORAGE, 'audio.json'), JSON.stringify({
    status: 'playing', trackId: demoId, url: demoUrl,
    name: 'fiesta-demo', startAt: Date.now() - 5000, offsetSec: 10, loop: true, updatedAt: Date.now(),
  }));
  await startServer();
  {
    const g = wsClient();
    await g.opened;
    send(g, 'session.hello', { protocol: 1, profile: { name: 'Viejo', avatarId: 'rex' }, deviceId: 'dev-tracker-old2' });
    const st = await nextOfType(g, 'audio.state', 4000);
    check('audio.json sin kind no rompe: sirve estado re-baseado',
      st.d.status === 'playing' && st.d.trackId === demoId && !('kind' in st.d) && st.d.offsetSec >= 10);
    g.ws.close();
  }
  const vAfterMig = (await pubConfig()).configVersion;
  await stopServer();

  // ── 7b. segunda corrida: idempotente ──
  await startServer();
  {
    const cfg = await pubConfig();
    check('segunda corrida no re-bumpea (idempotente)', cfg.configVersion === vAfterMig);
    check('bloques siguen presentes tras reboot', cfg.audio?.upload?.quotaMb === 200 && cfg.audio?.tracker?.gainDb === 0);
  }
  await stopServer();

  fs.rmSync(STORAGE, { recursive: true, force: true });
  fs.rmSync(UPLOAD_TMP, { recursive: true, force: true });

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n══════════ RESUMEN: ${results.length - failed.length}/${results.length} OK ══════════`);
  if (failed.length) console.log('FALLARON:', failed.map(([n]) => n).join(' | '));
  process.exit(failed.length ? 1 : 0);
})().catch(async e => {
  console.error('SMOKE tracker FALLÓ:', e);
  await stopServer();
  try { fs.rmSync(STORAGE, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(UPLOAD_TMP, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
