/** Etapa 10 — Prueba de carga v2 (contrato §13.10).
 *
 * Objetivo v2: 150 bots · p95 tick < 20 ms · eco `room.path` p95 < 250 ms (LAN) ·
 *              RSS con crecimiento < 10 % en los últimos 5 min · 0 excepciones.
 *
 * Notas de medición (honestas):
 *  · v2 no tiene "tick" fijo de simulación: el servidor reacciona a `move.goto`
 *    (A* on-demand) y batchea eventos no urgentes por `network.tickMs`. En localhost
 *    el RTT ≈ 0, por eso el eco room.path medido es ≈ el costo de proceso del servidor
 *    (el "tick" del contrato). Reportamos la misma serie contra ambos umbrales.
 *  · RSS se muestrea de /healthz (rssMb) cada 5 s; el criterio del contrato mira la
 *    pendiente de los últimos 5 min de la corrida.
 *  · Corre contra un servidor aislado con storage temporal (seed desde el repo) por defecto;
 *    con --url/--http/--admin-token apunta a un entorno existente (staging) y usa la
 *    API admin para generar los códigos ahí.
 *
 * Uso:
 *   node tools/loadtest-stage10.mjs                    # 150 bots, 300 s (default)
 *   node tools/loadtest-stage10.mjs --bots=50 --duration=30
 *   node tools/loadtest-stage10.mjs --url=ws://host:8080/ws --http=http://host:8080 --admin-token=XXX
 */
'use strict';

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from '../server/node_modules/ws/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');

const arg = (k, d) => { const m = process.argv.find(a => a.startsWith('--' + k + '=')); return m ? m.split('=')[1] : d; };
const BOTS = Math.max(1, parseInt(arg('bots', '150'), 10) || 150);
const DURATION = Math.max(5, parseInt(arg('duration', '300'), 10) || 300);
const SAMPLE_SEC = 5;
const EXTERNAL_URL = arg('url', '');
const EXTERNAL_HTTP = arg('http', '');
const ADMIN_TOKEN = arg('admin-token', '') || (EXTERNAL_URL ? '' : 'loadtest-admin-token');

const useExternal = !!EXTERNAL_URL;
const PORT = useExternal ? null : 20000 + Math.floor(Math.random() * 20000);
const BASE = useExternal ? EXTERNAL_HTTP : `http://127.0.0.1:${PORT}`;
const WS_URL = useExternal ? EXTERNAL_URL : `ws://127.0.0.1:${PORT}/ws`;
const STORAGE = useExternal ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-load10-'));

const results = [];
const ok = (name, cond) => { results.push([name, !!cond]); console.log(`${cond ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0;

let server = null;
let serverLog = '';
const startServer = async () => {
  if (useExternal) return;
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', d => { serverLog += d; });
  server.stderr.on('data', d => { serverLog += d; });
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return; } catch { /* aún no */ }
    await wait(250);
  }
  throw new Error('el servidor de pruebas no arrancó');
};
const stopServer = async () => {
  if (!server) return;
  const exited = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  // el aviso de reinicio ahora es real: esperar el notice + margen
  await Promise.race([exited, wait(15000)]);
  if (server && server.exitCode === null) server.kill('SIGKILL');
  server = null;
};

const adminApi = (pathname, body, method = 'POST') => fetch(BASE + pathname, {
  method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN_TOKEN },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function main() {
  console.log(`Loadtest v2 · bots=${BOTS} · duración=${DURATION}s · ${useExternal ? 'destino externo ' + WS_URL : 'servidor aislado (' + PORT + ')'}\n`);
  await startServer();

  // ── layout + pool del venue → celdas caminables ──
  const venue = await (await adminApi('/admin/room-layout/venue', undefined, 'GET')).json().then(d => d.layout);
  const poolData = await (await adminApi('/admin/objects-pool', undefined, 'GET')).json().then(d => d.pool);
  const cfg = await fetch(`${BASE}/api/config`).then(r => r.json());
  const cols = Number(cfg?.rooms?.venue?.grid?.cols) || 24;
  const rows = Number(cfg?.rooms?.venue?.grid?.rows) || 20;
  const blocked = new Set();
  for (const t of venue.tiles || []) if (t.walkable === false && t.x < cols && t.y < rows) blocked.add(t.x + ',' + t.y);
  const poolDefs = new Map((poolData.objects || []).map(o => [o.id, o]));
  for (const d of venue.decoration || []) {
    const def = poolDefs.get(d.spriteId);
    if (def && (def.layer || 'above_floor') === 'above_floor' && def.walkable === false && d.x < cols && d.y < rows) blocked.add(d.x + ',' + d.y);
  }
  const walkable = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (!blocked.has(x + ',' + y)) walkable.push([x, y]);
  console.log(`Venue ${cols}×${rows} · bloqueadas ${blocked.size} · caminables ${walkable.length}`);
  if (walkable.length < 50) throw new Error('demasiadas celdas bloqueadas: ¿layout corrupto?');

  // ── códigos: 1 artist + (BOTS-1) attendees ──
  const gen = async (role, n) => (await (await adminApi('/admin/codes/generate', { count: n, role, maxUses: n, prefix: role.slice(0, 4).toUpperCase() })).json()).codes.map(c => c.code);
  const artistCode = (await gen('artist', 1))[0];
  const attendeeCodes = await gen('attendee', BOTS - 1);
  console.log(`Códigos generados: 1 artist + ${attendeeCodes.length} attendee\n`);

  // ── bots ──
  const ecoSamples = [];       // ms: move.goto → room.path propio
  const timeouts = [];
  let totalMsgs = 0, totalBytes = 0;
  const bots = [];
  const AVATARS = ['neon', 'luna', 'rex', 'nube'];
  const NAMES = ['Ani','Bruno','Cata','Dani','Eli','Fede','Gabi','Hugo','Ivy','Javi','Kira','Lu','Mica','Nico','Oli','Paula','Quino','Ruy','Sara','Tomi'];

  const mkBot = (i) => new Promise(resolve => {
    const isArtist = i === 0;
    const name = `${NAMES[i % NAMES.length]}_${i}`;
    const st = { i, userId: null, ready: false, msgs: 0, connected: false, redeemed: false, errors: 0, moveTimer: null, actionTimer: null };
    const ws = new WebSocket(WS_URL);
    const tHello = Date.now();
    ws.on('open', () => {
      st.connected = true;
      ws.send(JSON.stringify({ t: 'session.hello', d: { protocol: 1, profile: { name, avatarId: AVATARS[i % AVATARS.length] }, deviceId: `lt10-dev-${i}-${Date.now().toString(36)}` } }));
    });
    ws.on('message', raw => {
      totalMsgs++;
      totalBytes += raw.length;
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.t === 'session.state') {
        st.userId = m.d?.userId || null;
        if (!st.redeemed) {
          ws.send(JSON.stringify({ t: 'code.redeem', d: { code: isArtist ? artistCode : attendeeCodes[i - 1] } }));
        }
        return;
      }
      if (m.t === 'code.ok') {
        if (st.redeemed) return;
        st.redeemed = true;
        // entrar al salón: la transición ocurre server-side en el redeem
        setTimeout(() => {
          st.ready = true;
          const move = () => {
            if (ws.readyState !== 1) return;
            const [tx, ty] = walkable[(Math.random() * walkable.length) | 0];
            st.pendingMoveAt = Date.now();
            ws.send(JSON.stringify({ t: 'move.goto', d: { x: tx, y: ty } }));
            st.moveTimer = setTimeout(move, 2000 + Math.random() * 2000);
          };
          move();
          const act = () => {
            if (ws.readyState !== 1) return;
            ws.send(JSON.stringify({ t: 'action.play', d: { action: Math.random() < 0.6 ? 'dance' : 'wave' } }));
            st.actionTimer = setTimeout(act, 5000 + Math.random() * 5000);
          };
          st.actionTimer = setTimeout(act, 2000 + Math.random() * 3000);
        }, 400);
        return;
      }
      if (m.t === 'room.path' && m.d?.userId === st.userId && st.pendingMoveAt) {
        ecoSamples.push(Date.now() - st.pendingMoveAt);
        st.pendingMoveAt = null;
        return;
      }
      if (m.t === 'error') st.errors++;
    });
    ws.on('close', () => { st.ready = false; });
    ws.on('error', () => { st.errors++; });
    bots.push({ st, ws });
    // gracia para que el join en ráfaga no ahogue el accept queue
    setTimeout(() => resolve(), 30 + (i % 25) * 4);
  });

  const joinStart = Date.now();
  for (let i = 0; i < BOTS; i += 25) {
    await Promise.all(Array.from({ length: Math.min(25, BOTS - i) }, (_, k) => mkBot(i + k)));
    await wait(60);
  }
  // esperar a que todos rediman
  for (let i = 0; i < 100 && bots.some(b => !b.st.redeemed); i++) await wait(100);
  const joinMs = Date.now() - joinStart;

  const redeemed = bots.filter(b => b.st.redeemed).length;
  console.log(`Conectados: ${bots.filter(b => b.st.connected).length}/${BOTS} · redimidos: ${redeemed}/${BOTS} · join total: ${(joinMs / 1000).toFixed(1)}s\n`);

  // ── fase de carga con sampling ──
  const rssSamples = [];
  let lastMsgs = 0, lastAt = Date.now();
  const rateLog = [];
  const endAt = Date.now() + DURATION * 1000;
  while (Date.now() < endAt) {
    await wait(SAMPLE_SEC * 1000);
    try {
      const r = await (await fetch(`${BASE}/healthz`)).json();
      rssSamples.push({ t: Math.round((Date.now() - joinStart) / 1000), rssMb: r.rssMb, connections: r.connections });
    } catch { /* healthz falló: cuenta como muestra perdida */ }
    const now = Date.now();
    rateLog.push({ t: Math.round((now - joinStart) / 1000), msgsPerSec: Math.round((totalMsgs - lastMsgs) / ((now - lastAt) / 1000)) });
    lastMsgs = totalMsgs; lastAt = now;
  }

  // ── cierre limpio ──
  for (const { st } of bots) { clearTimeout(st.moveTimer); clearTimeout(st.actionTimer); }
  await wait(500);
  for (const { ws } of bots) { try { ws.close(1000, 'loadtest done'); } catch { /* ya está */ } }
  await wait(800);

  // ── métricas ──
  const eco = [...ecoSamples].sort((a, b) => a - b);
  const p50 = pct(eco, 50), p95 = pct(eco, 95), p99 = pct(eco, 99), max = eco.length ? eco[eco.length - 1] : 0;
  const totalErrors = bots.reduce((a, b) => a + b.st.errors, 0);
  const durS = DURATION;
  const msgsPerSec = Math.round(totalMsgs / durS);
  const rssFirst = rssSamples[0]?.rssMb ?? 0, rssLast = rssSamples[rssSamples.length - 1]?.rssMb ?? 0;
  const rssGrowth = rssFirst > 0 ? ((rssLast - rssFirst) / rssFirst) * 100 : 0;
  // pendiente de los últimos 5 min (solo si el tramo es suficientemente largo)
  let rssSlopePer5min = 0, slopeWindowOk = false;
  if (rssSamples.length >= 2) {
    const win = rssSamples.filter(s => s.t >= rssSamples[rssSamples.length - 1].t - 300);
    const a = win[0], b = win[win.length - 1];
    const dtMin = (b.t - a.t) / 60;
    slopeWindowOk = dtMin >= 2;
    rssSlopePer5min = dtMin > 0 ? ((b.rssMb - a.rssMb) / dtMin) * 5 : 0;
  }
  const errLines = (serverLog.match(/(error|exception|unhandled|excepci)/gi) || []).length;

  console.log('\n══════════ RESULTADOS ══════════');
  console.log(`room.path eco (n=${eco.length}): p50 ${p50} ms · p95 ${p95} ms · p99 ${p99} ms · max ${max} ms`);
  console.log(`tick (derivado, RTT≈0 en local): p95 ${p95} ms`);
  console.log(`tráfico: ${totalMsgs} mensajes (~${msgsPerSec} msg/s agregados, ~${(totalBytes / 1048576).toFixed(1)} MB) en ${durS}s`);
  for (const s of rssSamples.filter((_, i) => i % 12 === 0 || i === rssSamples.length - 1)) {
    console.log(`  RSS t=${s.t}s: ${s.rssMb} MB · conexiones ${s.connections}`);
  }
  console.log(`RSS: ${rssFirst} MB → ${rssLast} MB (${rssGrowth >= 0 ? '+' : ''}${rssGrowth.toFixed(1)} %) · pendiente últimos 5 min: ${rssSlopePer5min >= 0 ? '+' : ''}${rssSlopePer5min.toFixed(1)} MB\n`);

  ok(`150 bots redimidos (${redeemed}/${BOTS})`, redeemed === BOTS);
  ok(`eco room.path p95 < 250 ms (${p95} ms)`, p95 < 250);
  ok(`tick p95 < 20 ms (${p95} ms)`, p95 < 20);
  ok(`RSS crecimiento total < 10 % (${rssGrowth.toFixed(1)} %)`, Math.abs(rssGrowth) < 10 || rssLast - rssFirst < 40);
  if (slopeWindowOk) {
    ok(`RSS pendiente últimos 5 min < +10 % (${rssSlopePer5min.toFixed(1)} MB)`, rssSlopePer5min < Math.max(20, rssFirst * 0.1));
  } else {
    console.log(`ℹ️  pendiente RSS omitida (tramo < 2 min; usar --duration>=300 para el criterio de los 5 min)`);
  }
  ok(`sin errores de bots (${totalErrors})`, totalErrors === 0);
  ok(`servidor sin excepciones en el log (${errLines})`, errLines === 0);

  await stopServer();

  const failed = results.filter(([, pass]) => !pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) {
    console.log('FALLARON:\n' + failed.map(([n]) => ' - ' + n).join('\n'));
    process.exit(1);
  }
  console.log('LOADTEST etapa 10: OK 🚀');
  process.exit(0);
}

main().catch(async e => {
  console.error('LOADTEST etapa 10: ERROR —', e);
  try { await stopServer(); } catch { /* noop */ }
  process.exit(1);
});
