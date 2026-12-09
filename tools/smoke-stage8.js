/* Humo de la etapa 8 (acciones de avatar + micrófono de staff).
   Servidor aislado con storage temporal. Exit 1 si algo falla.
   Uso:  node tools/smoke-stage8.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3137;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test8-'));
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
const waitMsg = (c, pred, timeoutMs = 4000) => new Promise(resolve => {
  const t0 = Date.now();
  const scan = () => {
    if (c.messages.some(pred)) return resolve(true);
    if (Date.now() - t0 > timeoutMs) return resolve(false);
    setTimeout(scan, 25);
  };
  scan();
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
const wsClient = () => {
  const ws = new WebSocket(WS_URL);
  const messages = [];
  ws.on('message', raw => { try { messages.push(JSON.parse(raw.toString())); } catch { messages.push({ t: '__unparseable' }); } });
  const opened = new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { ws, messages, opened };
};
const hello = async (suffix, profile) => {
  const c = wsClient();
  await c.opened;
  c.ws.send(JSON.stringify({ t: 'session.hello', d: { protocol: 1, profile: profile || { name: suffix, avatarId: 'neon' }, deviceId: `dev-${suffix}` } }));
  await waitMsg(c, m => m.t === 'session.state', 4000);
  return c;
};
const redeem = async (c, code) => { c.messages.length = 0; c.ws.send(JSON.stringify({ t: 'code.redeem', d: { code } })); await waitMsg(c, m => m.t === 'code.ok', 5000); };
const gen = async (role, n = 1) => (await (await admin('/admin/codes/generate', { count: n, role, maxUses: n, prefix: role.slice(0, 4).toUpperCase() })).json()).codes.map(x => x.code);
const send = (c, t, d) => c.ws.send(JSON.stringify({ t, d }));

(async () => {
  console.log('Storage aislado en', STORAGE, '\n');
  await startServer();

  // ── config pública: acciones con defaults + caps ──
  const pub = await fetch(`${BASE}/api/config`).then(r => r.json());
  const ac = pub?.actions;
  check('/api/config expone actions con defaults (enabled, staffAnnounce, badgeEmojis)',
    ac && ac.enabled === true && ac.staffAnnounce === true && !('danceDurationMs' in ac)
    && ac.badgeEmojis?.badge_dj === '🎧' && ac.badgeEmojis?.badge_mod === '🛡️' && ac.badgeEmojis?.badge_artist === '🎙️');
  check('guest tiene cap actions.use (todos pueden accionar)', Array.isArray(pub?.roles?.guest?.caps) && pub.roles.guest.caps.includes('actions.use'));
  check('dj/artist/moderator tienen cap staff.announce', ['dj', 'artist', 'moderator'].every(r => pub?.roles?.[r]?.caps?.includes('staff.announce')));
  check('attendee NO tiene cap staff.announce', !pub?.roles?.attendee?.caps?.includes('staff.announce'));

  // ── dos sesiones en el salón: attendee + artist ──
  const attCode = (await gen('attendee'))[0];
  const artCode = (await gen('artist'))[0];
  const att = await hello('Attendee8'); await redeem(att, attCode);
  const art = await hello('Artist8'); await redeem(art, artCode);
  const attState = att.messages.find(m => m.t === 'session.state')?.d;
  const artUserId = art.messages.find(m => m.t === 'session.state')?.d?.userId;
  const attUserId = attState?.userId;
  check('attendee y artist canjearon y quedaron en el venue', attState?.stage === 'venue');

  // ── action.play: attendee baila → ambos lo reciben (toggle server-side) ──
  att.messages.length = 0; art.messages.length = 0;
  send(att, 'action.play', { action: 'dance' });
  const gotDance = await waitMsg(att, m => m.t === 'room.action' && m.d?.action === 'dance');
  const artSaw = await waitMsg(art, m => m.t === 'room.action' && m.d?.action === 'dance' && m.d?.userId === attUserId);
  const danceMsg = att.messages.find(m => m.t === 'room.action');
  check('dance → room.action llega al emisor', gotDance);
  check('dance → room.action llega al resto del salón', artSaw);
  check('room.action trae active:true, name y serverNow (toggle server-side)', danceMsg?.d?.active === true && !!danceMsg?.d?.name && Number.isFinite(danceMsg?.d?.serverNow));

  // ── wave: toggle (misma acción → active:false) ──
  send(att, 'action.play', { action: 'wave' });
  await waitMsg(att, m => m.t === 'room.action' && m.d?.action === 'wave' && m.d?.active === true);
  att.messages.length = 0;
  send(att, 'action.play', { action: 'wave' });
  await waitMsg(att, m => m.t === 'room.action' && m.d?.action === 'wave');
  const waveOff = att.messages.find(m => m.t === 'room.action' && m.d?.action === 'wave');
  check('wave dos veces → toggle OFF (active:false)', waveOff?.d?.active === false);

  // ── acción desconocida → bad_message ──
  att.messages.length = 0;
  send(att, 'action.play', { action: 'moonwalk' });
  const badAct = await waitMsg(att, m => m.t === 'error');
  check('acción desconocida → error bad_message', badAct && att.messages.find(m => m.t === 'error')?.d?.code === 'bad_message');

  await wait(1600); // recargar el bucket de limits.action (2/s, burst 4)
  // ── jump 🦘: nueva acción interruptora; reemplaza a dance (una acción a la vez) ──
  send(att, 'action.play', { action: 'jump' });
  const jumpOn = await waitMsg(att, m => m.t === 'room.action' && m.d?.action === 'jump');
  const jumpMsg = att.messages.find(m => m.t === 'room.action' && m.d?.action === 'jump');
  check('jump → room.action active:true', jumpOn && jumpMsg?.d?.active === true);
  send(att, 'action.play', { action: 'dance' });
  await waitMsg(att, m => m.t === 'room.action' && m.d?.action === 'dance');
  const danceAgain = att.messages.filter(m => m.t === 'room.action' && m.d?.action === 'dance').pop();
  check('dance tras jump → active:true (reemplaza a jump)', danceAgain?.d?.active === true);
  att.messages.length = 0;
  send(att, 'action.play', { action: 'dance' });
  await waitMsg(att, m => m.t === 'room.action' && m.d?.action === 'dance');
  const danceOff = att.messages.find(m => m.t === 'room.action' && m.d?.action === 'dance');
  check('dance de nuevo → toggle OFF (active:false)', danceOff?.d?.active === false);

  // ── staff.announce: artist anuncia → ambos reciben ──
  att.messages.length = 0; art.messages.length = 0;
  send(art, 'staff.announce', { text: '¡Brindis! 🥂' });
  const artBanner = await waitMsg(att, m => m.t === 'staff.announce');
  const ownBanner = await waitMsg(art, m => m.t === 'staff.announce');
  const banner = att.messages.find(m => m.t === 'staff.announce');
  check('staff.announce llega a la sala', artBanner);
  check('staff.announce llega también al staff (eco)', ownBanner);
  check('staff.announce trae text/by/role/serverNow', banner?.d?.text === '¡Brindis! 🥂' && banner?.d?.role === 'artist' && !!banner?.d?.by && Number.isFinite(banner?.d?.serverNow));

  // ── attendee NO puede anunciar → forbidden ──
  await wait(1500); // que se recargue el bucket (limits.action: 2/s)
  att.messages.length = 0;
  send(att, 'staff.announce', { text: 'me hago el DJ' });
  const forbid = await waitMsg(att, m => m.t === 'error');
  check('attendee anuncia → error forbidden', forbid && att.messages.find(m => m.t === 'error')?.d?.code === 'forbidden');

  // ── silenciar al artist → ya no puede anunciar (puede accionar igual) ──
  const modCode = (await gen('moderator'))[0];
  const mod = await hello('Mod8'); await redeem(mod, modCode);
  send(mod, 'mod.mute', { userId: artUserId, minutes: 5 });
  await waitMsg(mod, m => m.t === 'mod.ok');
  art.messages.length = 0;
  send(art, 'staff.announce', { text: '¿me devuelven el micrófono?' });
  const mutedErr = await waitMsg(art, m => m.t === 'error');
  check('staff silenciado anuncia → error muted', mutedErr && art.messages.find(m => m.t === 'error')?.d?.code === 'muted');
  send(art, 'action.play', { action: 'wave' });
  const danceWhileMuted = await waitMsg(art, m => m.t === 'room.action' && m.d?.action === 'wave');
  check('staff silenciado SÍ puede accionar (acciones ≠ chat)', danceWhileMuted);
  send(mod, 'mod.unmute', { userId: artUserId });
  await waitMsg(mod, m => m.t === 'mod.ok');

  // ── actions.staffAnnounce=false → micrófono apagado, acciones siguen ──
  await admin('/admin/config', { actions: { staffAnnounce: false } }, 'PUT');
  art.messages.length = 0;
  send(art, 'staff.announce', { text: 'hello?' });
  const staffOff = await waitMsg(art, m => m.t === 'error');
  check('staffAnnounce=false → announce da forbidden', staffOff && art.messages.find(m => m.t === 'error')?.d?.code === 'forbidden');
  await wait(1500);
  art.messages.length = 0;
  send(art, 'action.play', { action: 'wave' });
  const waveOk = await waitMsg(art, m => m.t === 'room.action' || m.t === 'error');
  check('staffAnnounce=false → action.play sigue viva', art.messages.some(m => m.t === 'room.action') && !art.messages.some(m => m.t === 'error'));
  await admin('/admin/config', { actions: { staffAnnounce: true } }, 'PUT');

  // ── actions.enabled=false → todo apagado ──
  await admin('/admin/config', { actions: { enabled: false } }, 'PUT');
  art.messages.length = 0;
  send(art, 'action.play', { action: 'dance' });
  const offErr = await waitMsg(art, m => m.t === 'error');
  check('enabled=false → action.play da actions_disabled', offErr && art.messages.find(m => m.t === 'error')?.d?.code === 'actions_disabled');
  send(art, 'staff.announce', { text: 'hello?' });
  const offAnn = await waitMsg(art, m => m.t === 'staff.announce');
  check('enabled=false → staff.announce da actions_disabled', !offAnn);
  await admin('/admin/config', { actions: { enabled: true } }, 'PUT');

  // ── badge emoji configurable en vivo ──
  await admin('/admin/config', { actions: { badgeEmojis: { badge_artist: '✨' } } }, 'PUT');
  const pub2 = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('PUT badgeEmojis.badge_artist=✨ → público', pub2?.actions?.badgeEmojis?.badge_artist === '✨');
  const badBadge = await admin('/admin/config', { actions: { badgeEmojis: { badge_dj: '' } } }, 'PUT');
  check('badge emoji vacío → 400', badBadge.status === 400);
  await admin('/admin/config', { actions: { badgeEmojis: { badge_artist: '🎙️' } } }, 'PUT');

  // ── rate limit (limits.action: perSec 2, burst 4) — ráfaga castiga ──
  art.messages.length = 0;
  for (let i = 0; i < 8; i++) send(art, 'action.play', { action: 'wave' });
  await wait(700);
  const rl = art.messages.filter(m => m.t === 'error' && m.d?.code === 'rate_limited');
  check(`ráfaga de 8 acciones seguidas → rate_limited (${rl.length} rechazadas)`, rl.length >= 1);

  // ── config.updated se emite ante cambios de acciones ──
  const upd = wsClient();
  await upd.opened;
  send(upd, 'session.hello', { protocol: 1, profile: { name: 'Watcher8', avatarId: 'neon' }, deviceId: 'dev-watcher8' });
  await waitMsg(upd, m => m.t === 'session.state', 4000);
  const from = upd.messages.length;
  await admin('/admin/config', { actions: { staffAnnounce: true } }, 'PUT');
  const gotUpd = await waitMsg({ messages: upd.messages.slice(from) }, m => m.t === 'config.updated', 3000);
  check('PUT actions → config.updated por WS', gotUpd);
  upd.ws.close();

  // ── invite de calle (guest): circuito completo en street ──
  const guest = await hello('Guest8');
  guest.messages.length = 0;
  send(guest, 'action.play', { action: 'dance' });
  const guestDance = await waitMsg(guest, m => m.t === 'room.action' && m.d?.action === 'dance');
  check('guest en la calle puede bailar', guestDance);

  att.ws.close(); art.ws.close(); mod.ws.close(); guest.ws.close();
  await stopServer();
  fs.rmSync(STORAGE, { recursive: true, force: true });

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) { console.error('FALLARON:', failed.map(([n]) => n).join(' | ')); process.exit(1); }
  console.log('SMOKE etapa 8: OK 🎭');
})().catch(async e => {
  console.error('SMOKE etapa 8 FALLÓ:', e);
  await stopServer();
  process.exit(1);
});
