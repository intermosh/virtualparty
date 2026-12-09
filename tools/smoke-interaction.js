/* Humo de proximidad editable (0.9.5, config `interaction.radius` + migración boot).
   Levanta el servidor como proceso hijo con storage aislado. Exit 1 si algo falla.

   Uso:  node tools/smoke-interaction.js */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3146;
const BASE = `http://127.0.0.1:${PORT}`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-testinter-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const ADMIN = 'test-admin-token';

const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const admin = (pathname, body, method = 'POST') => fetch(BASE + pathname, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
  body: body === undefined ? undefined : JSON.stringify(body),
});

let child = null;
let bootLog = '';
async function startServer() {
  bootLog = '';
  child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => { bootLog += d.toString(); });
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
const apiConfig = () => fetch(BASE + '/api/config').then(r => r.json());
const healthVersion = () => fetch(BASE + '/healthz').then(r => r.json()).then(j => j.configVersion);

(async () => {
  await startServer();
  try {
    // ── defaults + schema ──
    const cfg0 = await apiConfig();
    check('default interaction.radius = 2', cfg0?.interaction?.radius === 2, JSON.stringify(cfg0?.interaction));
    const schema = await fetch(BASE + '/admin/config/schema', { headers: { Authorization: 'Bearer ' + ADMIN } }).then(r => r.json());
    const f = schema?.fields?.['interaction.radius'];
    check('schema expone interaction.radius (1..10, default 2)', !!f && f.type === 'integer' && f.min === 1 && f.max === 10 && f.default === 2);

    // ── PUT round-trip + validación ──
    const v0 = await healthVersion();
    const put = await admin('/admin/config', { interaction: { radius: 8 } }, 'PUT');
    const putBody = await put.json().catch(() => ({}));
    check('PUT radius=8 → 200', put.status === 200, 'status=' + put.status);
    check('PUT sube configVersion', putBody.version === v0 + 1, `v${v0}→v${putBody.version}`);
    check('PUT se refleja en /api/config', (await apiConfig())?.interaction?.radius === 8);
    const putBig = await admin('/admin/config', { interaction: { radius: 99 } }, 'PUT');
    const bigBody = await putBig.json().catch(() => ({}));
    check('PUT radius=99 → 400 con máximo', putBig.status === 400 && JSON.stringify(bigBody.details || []).includes('10'), 'status=' + putBig.status);
    const putZero = await admin('/admin/config', { interaction: { radius: 0 } }, 'PUT');
    check('PUT radius=0 → 400 con mínimo', putZero.status === 400, 'status=' + putZero.status);
    check('tras rechazos el valor sigue en 8', (await apiConfig())?.interaction?.radius === 8);
  } finally {
    await stopServer();
  }

  // ── migración: storage viejo sin la clave + edición admin ──
  const defaults = JSON.parse(fs.readFileSync(path.join(SERVER_DIR, 'config.defaults.json'), 'utf8'));
  delete defaults.interaction;
  defaults.capacity.street = 299; // edición del admin que debe sobrevivir
  fs.writeFileSync(path.join(STORAGE, 'config.json'), JSON.stringify({ schemaVersion: 1, version: 61, updatedAt: Date.now(), ...defaults }));
  await startServer();
  try {
    check('migración loguea el backfill', bootLog.includes('interaction.radius backfilleado'));
    check('migración sube a v62', (await healthVersion()) === 62);
    const cfgM = await apiConfig();
    check('migración backfillea radius=2', cfgM?.interaction?.radius === 2);
    check('migración preserva la edición admin', cfgM?.capacity?.street === 299);
  } finally {
    await stopServer();
  }

  // ── idempotencia: segundo boot no re-bumpea ──
  await startServer();
  try {
    check('segundo boot no re-migra (sigue v62)', (await healthVersion()) === 62);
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
