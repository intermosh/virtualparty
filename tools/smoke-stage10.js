/* Humo de la etapa 10 (endurecimiento + cierre con cuenta regresiva).
   Servidor aislado: storage temporal · RESTART_NOTICE_MS=1200 · CORS_ORIGINS=allowlist.
   Exit 1 si algo falla.
   Uso:  node tools/smoke-stage10.js   (requiere 'ws' en server/node_modules) */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('../server/node_modules/ws');

const PORT = 3141;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-test10-'));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const ALLOWED = 'http://allowed.example';
const EVIL = 'http://evil.example';

const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));

const child = spawn(process.execPath, ['src/server.js'], {
  cwd: SERVER_DIR,
  env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: 'smoke10-admin', HOST: '127.0.0.1', CORS_ORIGINS: `${ALLOWED},http://other.allowed.example`, RESTART_NOTICE_MS: '1200' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', d => process.env.DEBUG && process.stdout.write('[srv] ' + d));
child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));

const http = pathname => fetch(BASE + pathname).then(r => r).catch(() => null);

(async () => {
  console.log('Storage aislado en', STORAGE, '· aviso de reinicio: 1200 ms\n');
  for (let i = 0; i < 120 && !(await http('/healthz'))?.ok; i++) await wait(250);

  // ── 1) /healthz con RSS ──
  {
    const r = await http('/healthz');
    const body = r ? await r.json().catch(() => null) : null;
    check('/healthz 200 con rssMb numérico', !!body && Number.isFinite(body.rssMb));
    check('/healthz reporta connections', !!body && Number.isFinite(body.connections));
  }

  // ── 2) /env.js (split CDN) ──
  {
    const r = await http('/env.js');
    const text = r ? await r.text() : '';
    check('/env.js servido y define vppApi/VPP_ENV', r?.status === 200 && /vppApi/.test(text) && /VPP_ENV/.test(text));
  }

  // ── 3) headers de seguridad en estáticos ──
  {
    const r = await http('/');
    const h = n => r?.headers.get(n) || '';
    check('X-Content-Type-Options: nosniff', h('x-content-type-options') === 'nosniff');
    check('Content-Security-Policy presente (default-src)', /default-src 'self'/.test(h('content-security-policy')));
    check('CSP permite frame-src de YouTube', /youtube\.com/.test(h('content-security-policy')));
    check('Referrer-Policy presente', h('referrer-policy') === 'strict-origin-when-cross-origin');
    check('Permissions-Policy presente', /camera=\(\)/.test(h('permissions-policy')));
  }

  // ── 4) 404 y 403 también llevan headers de seguridad ──
  {
    const r = await http('/ruta-que-no-existe');
    check('404 lleva X-Content-Type-Options', r?.headers.get('x-content-type-options') === 'nosniff');
  }

  // ── 5) CORS allowlist ──
  {
    const h = o => fetch(BASE + '/api/config', { headers: o ? { origin: o } : {} });
    const allowed = await h(ALLOWED);
    check('origen permitido recibe Access-Control-Allow-Origin', allowed?.headers.get('access-control-allow-origin') === ALLOWED);
    const evil = await h(EVIL);
    check('origen NO permitido no recibe ACAO', evil?.headers.get('access-control-allow-origin') === null);
    const none = await h(null);
    check('misma origen (sin header Origin) funciona y no lleva ACAO', none?.status === 200 && none?.headers.get('access-control-allow-origin') === null);
  }

  // ── 6) preflight OPTIONS ──
  {
    const opt = (pathname, origin) => fetch(BASE + pathname, { method: 'OPTIONS', headers: { origin, 'Access-Control-Request-Method': 'GET' } });
    const a = await opt('/api/config', ALLOWED);
    check('OPTIONS preflight (público, origen ok) → 204 con ACAO', a?.status === 204 && a?.headers.get('access-control-allow-origin') === ALLOWED);
    const b = await opt('/admin/codes/generate', ALLOWED);
    check('OPTIONS preflight sobre admin → 204 (sin 401 en preflight)', b?.status === 204);
    const c = await opt('/api/config', EVIL);
    check('OPTIONS preflight (origen prohibido) → 204 sin ACAO', c?.status === 204 && c?.headers.get('access-control-allow-origin') === null);
  }

  // ── 7) WS: allowlist de Origin ──
  const wsTry = origin => new Promise(resolve => {
    let verdict = null;
    try {
      const ws = new WebSocket(WS_URL, origin ? { headers: { origin } } : undefined);
      ws.on('open', () => { verdict = 'open'; try { ws.close(); } catch {} resolve(verdict); });
      ws.on('error', err => { verdict = 'rejected'; resolve(verdict); });
      ws.on('close', code => { if (!verdict) { verdict = 'close_' + code; resolve(verdict); } });
      setTimeout(() => resolve(verdict || 'timeout'), 2500);
    } catch { resolve('threw'); }
  });
  check('WS con Origin permitido conecta', (await wsTry(ALLOWED)) === 'open');
  check('WS sin header Origin conecta (clientes no-browser)', (await wsTry(null)) === 'open');
  check('WS con Origin ajeno es rechazado', (await wsTry(EVIL)) !== 'open');

  // ── 8) reinicio con aviso: server.restarting + cierre 1012 + HTTP vivo durante el aviso ──
  {
    const messages = [];
    const ws = new WebSocket(WS_URL);
    await new Promise(r => { ws.once('open', r); ws.once('error', r); });
    ws.on('message', raw => { try { messages.push(JSON.parse(raw)); } catch { /* noop */ } });
    const closeInfo = new Promise(resolve => ws.once('close', (code, reason) => resolve({ code, reason: String(reason || '') })));
    const t0 = Date.now();
    child.kill('SIGTERM');
    // durante el aviso, el HTTP debe seguir vivo
    await wait(300);
    const during = await http('/healthz');
    check('HTTP sigue vivo durante la cuenta regresiva', !!during && during.status === 200);
    const gotFrame = await (async () => {
      for (let i = 0; i < 100 && !messages.some(m => m.t === 'server.restarting'); i++) await wait(40);
      return messages.find(m => m.t === 'server.restarting');
    })();
    check('server.restarting recibido con inMs=1200', !!gotFrame && Number(gotFrame.d?.inMs) === 1200);
    const closed = await Promise.race([closeInfo, wait(8000).then(() => null)]);
    const closeMs = Date.now() - t0;
    check('socket cerrado con 1012 al terminar el aviso', !!closed && closed.code === 1012);
    check(`el aviso duró lo que dice (±700 ms) [${closeMs} ms]`, closeMs >= 1200 && closeMs <= 2600);
    const exited = await Promise.race([new Promise(r => child.once('exit', r)), wait(6000).then(() => 'timeout')]);
    check('el proceso terminó tras el cierre', exited !== 'timeout');
  }

  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) {
    console.log('FALLARON:\n' + failed.map(([n]) => ' - ' + n).join('\n'));
    process.exit(1);
  }
  console.log('SMOKE etapa 10: OK 🛡️');
  process.exit(0);
})().catch(async e => {
  console.error('SMOKE etapa 10: ERROR —', e);
  try { child.kill('SIGKILL'); } catch {}
  process.exit(1);
});
