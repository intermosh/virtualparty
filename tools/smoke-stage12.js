/* Humo de la etapa 14 (0.7.1):
   - migración boot: moderadores quedan con cap chat.read_all aunque el config persistido no lo traiga
   - LED de La Pared configurable: validatePool acepta/rechaza `led` (scrollDir/font/stack/lightColor/lightType)
   - /admin/wall/clear borra el historial y difunde wall.state vacío a la sala
   - moderator recibe chat fuera de rango (chat.read_all) — attendee normal NO
   Uso:  node tools/smoke-stage12.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3142;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test12-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const REPO_POOL = path.join(__dirname, '..', 'client', 'assets', 'objects-pool.json');
const ADMIN = 'test-admin-token';

// pre-seed del storage: config persistido SIN chat.read_all (moderador) → la migración boot lo agrega
const preSeedConfig = {
  schemaVersion: 1,
  version: 41,
  updatedAt: Date.now(),
  roles: {
    moderator: { caps: ['chat.local', 'chat.mention', 'actions.use', 'bubbles.use', 'mod.mute', 'mod.kick', 'mod.ban', 'staff.announce'] },
  },
};
fs.writeFileSync(path.join(STORAGE, 'config.json'), JSON.stringify(preSeedConfig, null, 2));

const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };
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
  child.stdout.on('data', d => { if (process.env.DEBUG) process.stdout.write('[srv] ' + d); });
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
  c.ws.send(JSON.stringify({ t: 'session.hello', d: { protocol: 1, profile: profile || { name: suffix, avatarId: 'neon' }, deviceId: `dev-12-${suffix}` } }));
  await waitMsg(c, m => m.t === 'session.state', 4000);
  return c;
};
const redeem = async (c, code) => { c.messages.length = 0; c.ws.send(JSON.stringify({ t: 'code.redeem', d: { code } })); await waitMsg(c, m => m.t === 'code.ok', 5000); };
const gen = async (role, n = 1) => (await (await admin('/admin/codes/generate', { count: n, role, maxUses: n, prefix: role.slice(0, 4).toUpperCase() })).json()).codes.map(x => x.code);
const send = (c, t, d) => c.ws.send(JSON.stringify({ t, d }));

(async () => {
  console.log('Storage aislado en', STORAGE, '(config pre-seed sin chat.read_all)\n');
  await startServer();

  // ── 1) migración boot: moderator recuperó chat.read_all ──
  const pub = await fetch(`${BASE}/api/config`).then(r => r.json());
  check('migración: moderator tiene chat.read_all en /api/config',
    Array.isArray(pub?.roles?.moderator?.caps) && pub.roles.moderator.caps.includes('chat.read_all'));
  check('migración: attendee NO tiene chat.read_all',
    !(pub?.roles?.attendee?.caps || []).includes('chat.read_all'));

  // ── 2) LED: pool PUT válido e inválido ──
  const seed = JSON.parse(fs.readFileSync(REPO_POOL, 'utf8'));
  const withLed = JSON.parse(JSON.stringify(seed));
  const ledPared = withLed.objects.find(o => o.id === 'pared');
  ledPared.led = { scrollDir: 'ltr', font: 'mono', stack: 3, lightColor: '#facc15', lightType: 'neon' };
  const okPut = await admin('/admin/objects-pool', { pool: withLed }, 'PUT').then(r => r.json());
  const putPared = okPut?.pool?.objects?.find(o => o.id === 'pared');
  check('pool PUT con led válido → 200 y led persistido', okPut?.ok === true && putPared?.led?.stack === 3 && putPared?.led?.scrollDir === 'ltr');

  const badStack = JSON.parse(JSON.stringify(seed));
  badStack.objects.find(o => o.id === 'pared').led = { scrollDir: 'rtl', font: 'retro', stack: 5, lightColor: '#22d3ee', lightType: 'dot' };
  const badStackRes = await admin('/admin/objects-pool', { pool: badStack }, 'PUT');
  check('led.stack = 5 → 400', badStackRes.status === 400);

  const badLedElsewhere = JSON.parse(JSON.stringify(seed));
  badLedElsewhere.objects.find(o => o.id === 'plant').led = { scrollDir: 'rtl', font: 'retro', stack: 2, lightColor: '#22d3ee', lightType: 'dot' };
  const badLedElsewhereRes = await admin('/admin/objects-pool', { pool: badLedElsewhere }, 'PUT');
  check('led en objeto sin interaction «wall» → 400', badLedElsewhereRes.status === 400);

  const badFont = JSON.parse(JSON.stringify(seed));
  badFont.objects.find(o => o.id === 'pared').led = { scrollDir: 'rtl', font: 'comic-sans', stack: 2, lightColor: '#22d3ee', lightType: 'dot' };
  const badFontRes = await admin('/admin/objects-pool', { pool: badFont }, 'PUT').then(r => r.json());
  check('led.font desconocida → clampa a retro (200)', badFontRes?.ok === true && badFontRes?.pool?.objects?.find(o => o.id === 'pared')?.led?.font === 'retro');

  const restore = await admin('/admin/objects-pool', { pool: seed }, 'PUT').then(r => r.json());
  check('pool restaurado (led por defecto de seed, stack 3)', restore?.ok === true && restore?.pool?.objects?.find(o => o.id === 'pared')?.led?.stack === 3);

  // ── 3) wall.post → /admin/wall/clear → wall.state vacío ──
  const codeA = (await gen('attendee'))[0];
  const alice = await hello('Alice12'); await redeem(alice, codeA);
  send(alice, 'wall.post', { text: 'HOLA-LED-STAGE12' });
  const posted = await waitMsg(alice, m => m.t === 'wall.message' && String(m.d?.text || '').includes('HOLA-LED-STAGE12'), 4000);
  check('wall.post → wall.message llega', posted);

  const bob = await hello('Bob12');
  const stateWith = await waitMsg(bob, m => m.t === 'wall.state', 3000);
  const bobWall = bob.messages.find(m => m.t === 'wall.state');
  check('cliente que entra recibe wall.state con el mensaje', stateWith && Array.isArray(bobWall?.d?.messages) && bobWall.d.messages.some(x => String(x?.text || '').includes('HOLA-LED-STAGE12')));

  const clearRes = await admin('/admin/wall/clear', {}, 'POST').then(r => r.json());
  check('POST /admin/wall/clear → ok y borró ≥ 1', clearRes?.ok === true && clearRes?.cleared >= 1, `cleared=${clearRes?.cleared}`);
  // el servidor hace broadcast de wall.state vacío: Alice lo ve en vivo
  const aliceCleared = await waitMsg(alice, m => m.t === 'wall.state' && Array.isArray(m.d?.messages) && m.d.messages.length === 0, 4000);
  check('wall.state vacío llega por broadcast tras el clear', aliceCleared);

  const carol = await hello('Carol12');
  await waitMsg(carol, m => m.t === 'wall.state', 3000);
  const carolWall = carol.messages.find(m => m.t === 'wall.state');
  check('cliente nuevo tras clear recibe wall.state vacío', Array.isArray(carolWall?.d?.messages) && carolWall.d.messages.length === 0);

  // ── 4) moderator lee el chat fuera de rango; attendee común, no ──
  const radiusPut = await admin('/admin/config', { chat: { radius: 1 } }, 'PUT');
  check('PUT chat.radius=1 → ok', radiusPut.ok);

  const attCode = (await gen('attendee'))[0];
  const att2Code = (await gen('attendee'))[0];
  const modCode = (await gen('moderator'))[0];
  const mover = await hello('Mover12'); await redeem(mover, attCode);
  const bystander = await hello('Bystander12'); await redeem(bystander, att2Code);
  const moderator = await hello('Mod12'); await redeem(moderator, modCode);
  check('los tres entraron al venue', [mover, bystander, moderator].every(c => (c.messages.find(m => m.t === 'session.state')?.d?.stage) === 'venue'));

  // mover camina lejos (spawn ≈ (12,11) → (1,11); 11 tiles a 3.5 t/s ≈ 3.2s)
  send(mover, 'move.goto', { x: 1, y: 11 });
  await wait(5200); // viaje + margen

  mover.messages.length = 0; bystander.messages.length = 0; moderator.messages.length = 0;
  send(mover, 'chat.send', { text: 'MOD-VISIBLE-123' });
  await wait(1200);
  const modGot = moderator.messages.some(m => m.t === 'chat.message' && String(m.d?.text || '').includes('MOD-VISIBLE-123'));
  const byGot = bystander.messages.some(m => m.t === 'chat.message' && String(m.d?.text || '').includes('MOD-VISIBLE-123'));
  check('moderator recibe el chat fuera de rango (chat.read_all)', modGot);
  check('attendee en rango normal NO recibe el chat fuera de rango', !byGot);

  mover.ws.close(); bystander.ws.close(); moderator.ws.close();
  alice.ws.close(); bob.ws.close(); carol.ws.close();
  await stopServer();
  fs.rmSync(STORAGE, { recursive: true, force: true });

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) { console.error('FALLARON:', failed.map(([n]) => n).join(' | ')); process.exit(1); }
  console.log('SMOKE etapa 14: OK 💡');
})().catch(async e => {
  console.error('ERROR en smoke etapa 14:', e);
  try { await stopServer(); } catch { /* noop */ }
  try { fs.rmSync(STORAGE, { recursive: true, force: true }); } catch { /* noop */ }
  process.exit(1);
});
