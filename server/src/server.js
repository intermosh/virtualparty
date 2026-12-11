/* Ciberdelia — servidor v2 (etapas 1-3: cimientos, sesión, render, mundo).
   Un solo proceso sirve estáticos, /api/*, /admin/* y WebSocket /ws.
   Contrato técnico v2:
   - adaptador de storage (storage.js)
   - session.hello / time.ping / resume con gracia + ttl, token 128 bits
   - un socket activo por sesión (session.replaced al canjear)
   - config.json persistido + versionado + rollback (config.js)
   - endpoints legacy de v1 detrás de ADMIN_TOKEN para que editor.html/objetos.html no se rompan
   - etapa 3: salas + movimiento A* autoritativo (rooms.js) — room.state al adjuntarse,
     room.path determinístico, user.joined/user.left con gracia, batching network.tickMs,
     capacidad por sala, reconciliación en vivo si el admin achica la grilla */
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { createStorage } from './core/storage.js';
import { createConfigManager } from './core/config.js';
import { createSessionManager } from './core/sessions.js';
import { createRateLimiter } from './core/ratelimit.js';
import { createRouter } from './core/router.js';
import { createRoomManager } from './core/rooms.js';
import { createRoomAssets } from './core/roomAssets.js';
import { createCharactersAssets } from './core/charactersAssets.js';
import { createCodeManager, normalizeCode, formatCode } from './core/codes.js';
import { createModeration } from './core/moderation.js';
import { createChatManager, BUBBLE_SET } from './core/chat.js';
import { createWallManager } from './core/wall.js';
import { createAudioManager } from './core/audio.js';
import { createLegacyApi } from './legacy-http.js';
import { buildBackup } from './core/backup.js';
import { isPoolRelayRequest, acceptPoolUpgrade } from './core/poolRelay.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..');
const CLIENT_DIR = process.env.CLIENT_DIR || path.join(SERVER_DIR, '..', 'client');
// Uploads de audio del DJ: mismo path que legacy-http.js (puede vivir fuera de CLIENT_DIR, p. ej. en el volumen /data)
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(CLIENT_DIR, 'assets', 'uploads');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const STARTED_AT = Date.now();
const APP_VERSION = '0.10.1'; // 0.10.1: fix editor de sala: el preview dibuja los objetos vivos (depthDecor) · 0.10.0: huella + editores + pick unificado + asientos por unidades + profundidad floor/sorted/front (sorted vivo ordenado con avatares) · GRIDOUT en /games · 0.9.13: juegos BLÜTENNACHT + Cyberpool en /games (sin asignar) · relay WS /pool-relay en el mismo puerto · 0.9.12: columna de colores rápidos en objetos (estilo paint) + botón Backup (.zip con fecha de todos los .json) · 0.9.10: orden Z + capa frontal en objetos (z/drawInFront) · tap-to-sit desde cualquier lado (closest-wins vs arcades) · PNG chico con alfa en objetos (≤32px, ≤64KB) · placeholder del chat sin el alcance · 0.9.9: ajustes de brillo por objeto (color/expansión/intensidad/difuminado/altura con deslizables en objetos.html) · 0.9.7: brillo por objeto (checkbox «Brilla» en objetos.html, horneado en sala, sin UI en sala; revierte FX 0.9.6) · 0.9.5: proximidad editable (interaction.radius; boletería+pared exceptuados) + pinch mobile robusto · 0.9.4: puerta calle↔salón (salir conserva la entrada; reingreso sin código) · 0.9.3: botón salir + paneo táctil + DNAVE64 mobile + proximidad en interactivos · 0.9.1: catálogo de fábrica vacío (sin MP3 ni demo) · estado huérfano se resetea al boot · 0.9.0: reproductor de módulos tracker (libopenmpt/WASM) · subida de MP3 anulada tras flag · POST /admin/uploads/delete

// ---------- helpers HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.woff2': 'font/woff2',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
};

/* ── etapa 10: hardening HTTP ──
   CSP básica (sin tocar inline styles/scripts). frame-src 'self' https: cubre YouTube
   (big screen) y el juego del arcade (link configurable desde objetos.html).
   Sin frame-ancestors/X-Frame-Options: el despliegue puede embeberse en iframes
   (previews) y con 'none' se rompería; documentado en docs/DEPLOY.md. */
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    // 0.9.0: 'wasm-unsafe-eval' — libopenmpt (vendored, same-origin) instancia su
    // binario WASM embebido vía WebAssembly.instantiate; sin este token Chromium lo
    // bloquea. No habilita eval()/new Function ni orígenes nuevos.
    "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline' https://www.youtube.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "media-src 'self'",
    "connect-src 'self' ws: wss:",
    "frame-src 'self' https:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '),
};
const withSecHeaders = (headers = {}) => ({ ...SEC_HEADERS, ...headers });

/* CORS para el split cliente/API (opcional). Allowlist por env:
   CORS_ORIGINS="https://party.example.com,https://party-*.vercel.app" ('*' permite todo).
   Sin CORS_ORIGINS: respuestas sin Access-Control-* (misma origen funciona; cross-origin no). */
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const corsHeadersFor = req => {
  const origin = req?.headers?.origin;
  if (!origin || CORS_ORIGINS.length === 0) return {};
  if (!CORS_ORIGINS.includes('*') && !CORS_ORIGINS.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': CORS_ORIGINS.includes('*') ? '*' : origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin',
  };
};
/* ── audio/DJ (etapa 13): los <audio> del navegador EXIGEN Range o no pueden
   buscar/durar bien los mp3 (los MP3 sin header Xing son indurables sin Range).
   Sirve el archivo entero (200) o un tramo (206). Usa el buffer en memoria
   (los archivos son chicos; ya se leía completo). */
const parseRange = (header, total) => {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m) return null;
  let [, a, b] = m;
  if (a === '' && b === '') return null;
  let start, end;
  if (a === '') { const n = Number(b); start = Math.max(0, total - n); end = total - 1; }
  else { start = Number(a); end = b === '' ? total - 1 : Math.min(Number(b), total - 1); }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return { invalid: true };
  return { start, end };
};
const sendFileWithRange = (req, res, absPath, contentType, cacheControl) => {
  fs.readFile(absPath, (err, data) => {
    if (err) {
      res.writeHead(404, withSecHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
      return res.end('404');
    }
    const total = data.length;
    const rangeHeader = req.headers && req.headers.range;
    const baseHeaders = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      ...(cacheControl ? { 'Cache-Control': cacheControl } : {}),
    };
    if (rangeHeader) {
      const parsed = parseRange(rangeHeader, total);
      if (parsed && parsed.invalid) {
        res.writeHead(416, withSecHeaders({ ...baseHeaders, 'Content-Range': `bytes */${total}`, 'Content-Length': '0' }));
        return res.end();
      }
      if (parsed) {
        const { start, end } = parsed;
        res.writeHead(206, withSecHeaders({ ...baseHeaders, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': String(end - start + 1) }));
        return res.end(req.method === 'HEAD' ? undefined : data.subarray(start, end + 1));
      }
    }
    res.writeHead(200, withSecHeaders({ ...baseHeaders, 'Content-Length': String(total) }));
    return res.end(req.method === 'HEAD' ? undefined : data);
  });
};

const isPublicGetPath = p => p === '/api/config' || p === '/api/tracks' || p === '/assets/objects-pool.json'
  || /^\/assets\/rooms\/(street|venue)\.json$/.test(p);

const sendJson = (res, code, obj, headers = {}) => {
  const body = JSON.stringify(obj);
  const cors = res.__cors !== undefined ? res.__cors : {};
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...withSecHeaders({ ...cors, ...headers }),
  });
  res.end(body);
};
const readBody = (req, cap) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  req.on('data', c => {
    size += c.length;
    if (size > cap) {
      reject(Object.assign(new Error('body_too_big'), { code: 'body_too_big' }));
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});

/** Bearer token admin, comparación en tiempo constante. */
function isAdminRequest(req) {
  if (!ADMIN_TOKEN) return false;
  const header = String(req.headers.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const provided = match ? match[1].trim() : '';
  const a = Buffer.from(provided);
  const b = Buffer.from(ADMIN_TOKEN);
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}
function requireAdmin(req, res) {
  if (!ADMIN_TOKEN) {
    sendJson(res, 503, { error: 'admin_disabled', detail: 'El servidor no tiene ADMIN_TOKEN definido: API admin deshabilitada' });
    return false;
  }
  if (!isAdminRequest(req)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return false;
  }
  return true;
}

// ---------- storage + config + sesiones ----------
const storage = createStorage();

let configManager;
const clients = new Set(); // sockets activos (para config.updated y server.restarting)
const broadcast = (t, d) => {
  const frame = JSON.stringify({ t, d });
  for (const ws of clients) {
    if (ws.readyState === 1) {
      try { ws.send(frame); } catch { /* socket en mal estado: se cierra en heartbeat */ }
    }
  }
};

let rooms = null; // se crea más abajo (necesita router.makeSend? no — makeSend propio)
configManager = createConfigManager(storage, {
  onSave({ version }) {
    broadcast('config.updated', { version });
    try {
      if (rooms) {
        rooms.invalidateLayouts();
        rooms.reconcileGrids();
      }
    } catch (e) {
      console.error('[rooms] reconciliación tras guardar config falló:', e);
    }
  },
});
await configManager.init();
const getConfig = () => configManager.get();

const charactersAssets = createCharactersAssets({ storage, repoClientDir: CLIENT_DIR });
await charactersAssets.loadAll();
const charactersDoc = charactersAssets.get() || {};
const characterIds = new Set((charactersDoc.characters || []).map(c => c.id));
// ids compuestos del customizer (cabeza × ropa × color / disfraz × color):
// el cliente los descompone al hornear; el servidor solo los acepta (espeja client/assets/characters.json)
{
  const tops = charactersDoc.outfitTops || ['tee', 'buzo', 'tank'];
  const colors = (charactersDoc.outfitColors || []).map(c => c.id);
  const heads = Object.keys(charactersDoc.heads || {});
  const costumes = (charactersDoc.characters || []).filter(c => c?.meta?.kind === 'disfraz').map(c => c.id);
  for (const h of heads) for (const t of tops) for (const col of colors) characterIds.add(`${h}-${t}-${col}`);
  for (const cst of costumes) for (const col of colors) characterIds.add(`${cst}-${col}`);
}
// variantes de piel: `<id>-<tono>` con el índice 1 de la paleta remapeado en el cliente
for (const c of [...characterIds]) {
  for (const t of charactersDoc.skinTones || []) {
    if (c && t?.id) characterIds.add(`${c}-${t.id}`);
  }
}
const isValidAvatar = id => characterIds.has(id);

const sessions = createSessionManager(storage, { getConfig, isValidAvatar });
const resumedCount = await sessions.init();

const rateLimit = createRateLimiter({ getConfig });
/** send {t, d} tolerante a sockets en mal estado (misma forma que router.makeSend). */
const routerSend = ws => (t, d) => {
  if (!ws || ws.readyState !== 1) return false;
  try {
    ws.send(JSON.stringify({ t, d }));
    return true;
  } catch {
    return false;
  }
};
const roomAssets = createRoomAssets({ storage, repoClientDir: CLIENT_DIR, uploadDir: UPLOAD_DIR });
const seeded = await roomAssets.seedIfMissing();
await roomAssets.loadAll();
if (seeded.length) console.log('[roomAssets] seed inicial:', seeded.join(', '));
rooms = createRoomManager({ getConfig, sessions, clientDir: CLIENT_DIR, makeSend: routerSend, assets: roomAssets });
const codesManager = createCodeManager(storage, { getConfig });
const codesCount = await codesManager.init();
const moderation = createModeration(storage, { getConfig });
const moderationCount = await moderation.init();
const chatManager = createChatManager({ getConfig, sessions, rooms, makeSend: (ws) => routerSend(ws) });
const wallManager = createWallManager({ storage, sanitizeText: chatManager.sanitizeText });
await wallManager.load();
const audioManager = createAudioManager({
  getConfig,
  storageDir: process.env.STORAGE_DIR || path.join(process.cwd(), 'data'),
  broadcast: (t, d) => broadcast(t, d),
  log: (kind, entry) => moderation.log({ kind, ...entry }).catch(() => {}),
});

/** Chequeo de capability por nombre de rol (config.roles). */
function can(session, cap) {
  if (!session) return false;
  const cfg = getConfig();
  const role = cfg.roles?.[session.role];
  return !!role && Array.isArray(role.caps) && role.caps.includes(cap);
}
const roleRank = session => Number(getConfig()?.roles?.[session?.role]?.rank ?? 0);

/** Subida de audio del DJ: admin del sitio, o sesión viva con capability audio.upload. */
const requireAudioUpload = (req, res) => {
  if (isAdminRequest(req)) return true;
  const match = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  const session = match ? sessions.findByToken(match[1].trim()) : null;
  if (session && can(session, 'audio.upload')) return true;
  sendJson(res, 401, { error: 'unauthorized', detail: 'Necesitás un rol con permiso audio.upload (DJ/Artista) o un token admin.' });
  return false;
};

const router = createRouter({ getConfig, can });

// Schemas de mensajes núcleo (etapa 1).
const intField = (d, key, opts = {}) => {
  const x = d?.[key];
  if (x === undefined) return opts.required ? { error: `${key}: requerido` } : {};
  const n = Number(x);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return { error: `${key}: se esperaba entero` };
  if (opts.min !== undefined && n < opts.min) return { error: `${key}: mínimo ${opts.min}` };
  if (opts.max !== undefined && n > opts.max) return { error: `${key}: máximo ${opts.max}` };
  return { value: n };
};
const numField = (d, key, opts = {}) => {
  const x = d?.[key];
  if (x === undefined) return opts.required ? { error: `${key}: requerido` } : {};
  const n = Number(x);
  if (!Number.isFinite(n)) return { error: `${key}: se esperaba número` };
  if (opts.min !== undefined && n < opts.min) return { error: `${key}: mínimo ${opts.min}` };
  if (opts.max !== undefined && n > opts.max) return { error: `${key}: máximo ${opts.max}` };
  return { value: n };
};
const strField = (d, key, opts = {}) => {
  const x = d?.[key];
  if (x === undefined) return opts.required ? { error: `${key}: requerido` } : {};
  if (typeof x !== 'string') return { error: `${key}: se esperaba texto` };
  const minLen = opts.minLen ?? 0;
  const maxLen = opts.maxLen ?? 1024;
  if (x.length < minLen || x.length > maxLen) return { error: `${key}: largo fuera de rango (${minLen}..${maxLen})` };
  return { value: x };
};
const objField = (d, key, opts = {}) => {
  const x = d?.[key];
  if (x === undefined) return opts.required ? { error: `${key}: requerido` } : {};
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return { error: `${key}: se esperaba objeto` };
  return { value: x };
};

// Map para limpiar el ctx del socket reemplazado
const socketContexts = new Map();
const redeemFails = new Map(); // userId -> [timestamps] (ventana 60 s)

router.register('time.ping', {
  rate: 'global',
  requireSession: false,
  schema: { c: d => numField(d, 'c', { min: 0, max: Number.MAX_SAFE_INTEGER, required: true }) },
  handler: ({ send, d }) => {
    send('time.pong', { c: d.c, s: Date.now() });
  },
});

router.register('session.hello', {
  rate: 'global',
  requireSession: false,
  schema: {
    protocol: d => intField(d, 'protocol', { min: 1, max: 99 }),
    token: d => strField(d, 'token', { minLen: 20, maxLen: 64 }),
    profile: d => objField(d, 'profile'),
    configVersion: d => intField(d, 'configVersion', { min: 1 }),
    deviceId: d => strField(d, 'deviceId', { maxLen: 64 }),
  },
  handler: ({ ws, ctx, send, d }) => {
    let profile = null;
    if (d.profile) {
      profile = {
        name: typeof d.profile.name === 'string' ? d.profile.name.slice(0, 128) : '',
        avatarId: typeof d.profile.avatarId === 'string' ? d.profile.avatarId.slice(0, 64) : '',
      };
    }
    // nombre único por sala (etapa 4): solo al CREAR (las reanudaciones conservan el propio)
    // kick/ban por deviceId (sobrevive reinicios): aplica también a reanudaciones
    if (d.deviceId) {
      if (moderation.isBanned(d.deviceId)) {
        send('error', { code: 'banned', detail: 'Este dispositivo está baneado de la fiesta' });
        return;
      }
      const left = moderation.kickLeftMs(d.deviceId);
      if (left > 0) {
        const minutes = Math.ceil(left / 60000);
        send('error', { code: 'kicked', detail: `Te echaron — podés volver en ${minutes} min`, retryAfterMs: left });
        return;
      }
    }
    const creating = !d.token;
    if (creating && profile?.name) {
      const normName = profile.name.trim().replace(/\s+/g, ' ');
      if (sessions.nameTaken('street', normName, null)) {
        send('error', { code: 'bad_name', detail: 'Ese nombre ya está en uso en la calle' });
        return;
      }
    }
    try {
      const { session, isNew, replacedSocket } = sessions.hello({ token: d.token, profile, deviceId: d.deviceId });
      if (replacedSocket) {
        const oldCtx = socketContexts.get(replacedSocket);
        if (oldCtx) oldCtx.session = null; // el socket viejo ya no representa a nadie
        try { router.makeSend(replacedSocket)('session.replaced', { reason: 'taken' }); } catch {}
        try { replacedSocket.close(4001, 'replaced'); } catch {}
      }
      const attached = sessions.attach(session, ws);
      const outcome = rooms.attachToRoom(attached, ws, { isNew });
      if (outcome === 'full') {
        ctx.session = null; // la capacidad la decidió la sala: se cierra sin sesión adjunta
        return;
      }
      ctx.session = attached;
      // orden deliberado: session.state primero → el cliente monta el mundo y encola
      // los mensajes de juego que sigan; room.state después entra a esa cola y el
      // engine NUEVO lo procesa al montar (flushGameMessages).
      send('session.state', sessions.statePayload(attached, { includeToken: true }));
      send('audio.state', audioManager.stateFor());
      send('room.state', rooms.buildRoomState(attached));
      send('wall.state', wallManager.state()); // historial de la pared (venue)
    } catch (e) {
      if (e && e.code) {
        send('error', { code: e.code, detail: e.detail || 'hello rechazado' });
        return;
      }
      throw e;
    }
  },
});

router.register('code.redeem', {
  rate: 'global',
  schema: { code: d => strField(d, 'code', { minLen: 1, maxLen: 64, required: true }) },
  handler: async ({ ctx, ws, session, send, d }) => {
    const normalized = normalizeCode(d.code);
    if (normalized.length < 4) {
      send('error', { code: 'invalid_code', detail: 'Código inválido' });
      return;
    }
    const c = getConfig();
    const limit = Number(c?.limits?.redeemFailsPerMinute) || 5;
    const uid = session.userId;
    const recentFails = (redeemFails.get(uid) || []).filter(t => Date.now() - t < 60000);
    if (recentFails.length >= limit) {
      send('error', { code: 'redeem_limited', detail: 'Demasiados intentos — esperá un minuto' });
      return;
    }
    const fail = reason => {
      recentFails.push(Date.now());
      redeemFails.set(uid, recentFails);
    };
    // 1) ¿el código sirve? (sin consumir todavía)
    const inspected = await codesManager.inspect(normalized);
    if (!inspected.ok) {
      fail(inspected.reason);
      const detail = inspected.reason === 'spent' ? 'El código ya no tiene usos'
        : inspected.reason === 'revoked' ? 'Ese código fue revocado'
        : inspected.reason === 'expired' ? 'El código expiró'
        : 'Código inválido';
      send('error', { code: 'invalid_code', detail, reason: inspected.reason });
      return;
    }
    // 2) capacidad del salón ANTES de consumir (la puerta cerrada no gasta usos)
    const venueCap = Number(c?.capacity?.venue) || 150;
    if (sessions.listStage('venue').length >= venueCap) {
      send('error', { code: 'venue_full', detail: c?.ui?.strings?.venueFull || 'Está lleno, esperá afuera' });
      return;
    }
    // 3) consumir un uso (doble validación dentro de redeem)
    const redeemed = await codesManager.redeem(normalized);
    if (!redeemed.ok) {
      fail(redeemed.reason);
      send('error', { code: 'invalid_code', detail: 'Código inválido' });
      return;
    }
    redeemFails.delete(uid);
    // 4) ascender rol + mover en vivo al salón
    session.role = inspected.role;
    session.codeId = redeemed.codeId;
    rooms.switchStage(session, 'venue');
    rooms.announceJoin(session);
    sessions.touch();
    send('code.ok', { role: session.role, stage: 'venue', pos: session.pos });
    send('session.state', sessions.statePayload(session, { includeToken: false }));
    send('room.state', rooms.buildRoomState(session));
    send('audio.state', audioManager.stateFor());
    send('wall.state', wallManager.state());
  },
});

// ── puerta calle ↔ salón (0.9.4): salir conserva rol/entrada; reentrar no pide código ──
router.register('stage.go', {
  rate: 'global',
  schema: { stage: d => strField(d, 'stage', { minLen: 1, maxLen: 16, required: true }) },
  handler: ({ ctx, ws, session, send, d }) => {
    const to = d.stage;
    if (to !== 'street' && to !== 'venue') {
      send('error', { code: 'bad_stage', detail: 'Sala inválida' });
      return;
    }
    if (to === session.stage) return; // noop: ya estás ahí
    const c = getConfig();
    if (to === 'venue') {
      // reingreso: exige entrada ya canjeada (el rol sube solo con code.redeem)
      if (session.role === 'guest' || !session.codeId) {
        send('error', { code: 'no_ticket', detail: 'Necesitás una entrada — canjeala en la boletería' });
        return;
      }
      const venueCap = Number(c?.capacity?.venue) || 150;
      if (sessions.listStage('venue').length >= venueCap) {
        send('error', { code: 'venue_full', detail: c?.ui?.strings?.venueFull || 'Está lleno, esperá afuera' });
        return;
      }
    }
    rooms.switchStage(session, to);
    rooms.announceJoin(session);
    sessions.touch();
    send('stage.ok', { stage: to, pos: session.pos });
    send('session.state', sessions.statePayload(session, { includeToken: false }));
    send('room.state', rooms.buildRoomState(session));
    send('audio.state', audioManager.stateFor());
    if (to === 'venue') send('wall.state', wallManager.state());
  },
});

router.register('move.goto', {
  rate: 'move',
  schema: {
    x: d => intField(d, 'x', { min: 0, max: 1024, required: true }),
    y: d => intField(d, 'y', { min: 0, max: 1024, required: true }),
  },
  handler: ({ ctx, ws, session, send, d }) => rooms.handleMoveGoto({ session, send, d }),
});

// ── asientos (sillones): tocar el sofá camina y sienta (0.10.0, sin cercanía ni botón) ──
router.register('seat.sit', {
  rate: 'move',
  schema: {
    x: d => intField(d, 'x', { min: 0, max: 255, required: true }),
    y: d => intField(d, 'y', { min: 0, max: 255, required: true }),
  },
  handler: ({ ctx, ws, session, send, d }) => rooms.handleSeatSit({ session, send, d }),
});
router.register('seat.stand', {
  rate: 'move',
  schema: {},
  handler: ({ ctx, ws, session, send }) => rooms.handleSeatStand({ session, send }),
});

router.register('chat.send', {
  rate: 'chat',
  schema: {
    text: d => strField(d, 'text', { minLen: 1, maxLen: 1024, required: true }),
    scope: d => strField(d, 'scope', { maxLen: 16 }),
  },
  handler: ({ session, send, d }) => {
    const c = getConfig();
    const stage = session.stage;
    if (sessions.isMuted(session)) {
      const leftMin = Math.ceil(sessions.muteLeftMs(session) / 60000);
      return send('error', { code: 'muted', detail: `Estás silenciado (${leftMin} min más)` });
    }
    if (!c?.rooms?.[stage]?.chat) {
      return send('error', { code: 'chat_disabled', detail: 'Acá no hay chat — tirale una burbuja 🫧' });
    }
    if (!can(session, 'chat.local')) {
      return send('error', { code: 'forbidden', detail: 'Necesitás una entrada para chatear' });
    }
    let scope = d.scope === 'global' ? 'global' : 'local';
    if (scope === 'global' && !can(session, 'chat.global')) {
      return send('error', { code: 'forbidden', detail: 'Solo artistas le hablan a toda la sala' });
    }
    const maxLen = Number(c?.chat?.maxLength) || 140;
    const text = chatManager.sanitizeText(d.text).slice(0, maxLen);
    if (text.length < 1) return send('error', { code: 'bad_message', detail: 'Mensaje vacío' });
    const members = sessions.listStage(stage);
    const mentions = can(session, 'chat.mention')
      ? chatManager.parseMentions(text, members, Number(c?.chat?.maxMentions) || 2)
      : [];
    const mentionIds = new Set(mentions.map(m => m.userId));
    const badge = c?.roles?.[session.role]?.badge || null;
    const senderTile = chatManager.tileOfLive(session);
    const radius = scope === 'global' ? 0 : (Number(c?.chat?.radius) || 3);
    const payload = {
      userId: session.userId, name: session.name, role: session.role, badge,
      text, ts: Date.now(),
      mentions: mentions.map(m => m.userId),
      mentionNames: mentions.map(m => m.name),
      global: scope === 'global',
    };
    chatManager.deliver(stage, senderTile, 'chat.message', payload, { radius, mentionIds });
    moderation.log({ kind: 'chat', stage, scope, actorId: session.userId, actorName: session.name, text }).catch(() => {});
  },
});

router.register('bubble.send', {
  rate: 'bubble',
  schema: { emoji: d => strField(d, 'emoji', { minLen: 1, maxLen: 16, required: true }) },
  handler: ({ session, send, d }) => {
    const c = getConfig();
    const stage = session.stage;
    if (sessions.isMuted(session) && c?.moderation?.muteBlocksBubbles) {
      return send('error', { code: 'muted', detail: 'Estás silenciado — tampoco podés tirar burbujas' });
    }
    if (!c?.rooms?.[stage]?.bubbles) return send('error', { code: 'bubbles_disabled', detail: 'Las burbujas están deshabilitadas acá' });
    if (!can(session, 'bubbles.use')) return send('error', { code: 'forbidden', detail: 'Sin permiso para burbujas' });
    const emoji = String(d.emoji || '').trim();
    if (!BUBBLE_SET.includes(emoji)) return send('error', { code: 'bad_message', detail: 'Ese gesto no está en la lista' });
    const senderTile = chatManager.tileOfLive(session);
    const payload = { userId: session.userId, name: session.name, emoji, ts: Date.now() };
    chatManager.deliver(stage, senderTile, 'bubble.show', payload, { radius: 0 });
  },
});

// ── audio del DJ (etapa 6): cap audio.control; estado autoritativo en el servidor ──
router.register('audio.set', {
  rate: 'action',
  schema: { trackId: d => strField(d, 'trackId', { minLen: 1, maxLen: 80, required: true }) },
  handler: ({ session, send, d }) => {
    if (!can(session, 'audio.control')) {
      return send('error', { code: 'forbidden', detail: 'Solo el DJ controla el audio' });
    }
    const track = audioManager.findTrack(d.trackId);
    if (!track) return send('error', { code: 'not_found', detail: 'Pista no encontrada' });
    audioManager.setTrack(track, 0);
  },
});

router.register('audio.control', {
  rate: 'action',
  schema: { action: d => strField(d, 'action', { minLen: 2, maxLen: 16, required: true }) },
  handler: ({ session, send, d }) => {
    if (!can(session, 'audio.control')) {
      return send('error', { code: 'forbidden', detail: 'Solo el DJ controla el audio' });
    }
    const res = audioManager.control(d.action);
    if (!res.ok) {
      if (res.error === 'bad_action') return send('error', { code: 'bad_message', detail: 'Acción de audio desconocida' });
      return send('error', { code: 'not_found', detail: res.error === 'no_tracks' ? 'No hay pistas cargadas' : (res.error || 'No se pudo') });
    }
  },
});

// ── acciones de avatar + micrófono de staff (etapa 8; etapa 14: toggles) ──
// 💃/👋/🦘: cualquier sesión con cap actions.use (todos los roles por defecto),
// rate-limited por limits.action; el servidor es la fuente de verdad del estado
// (userId → acción activa) y hace broadcast a la sala (radius 0) — el array del
// cliente solo pinta. Son INTERRUPTORAS: tocar de nuevo corta la acción;
// tocar otra la reemplaza (una acción a la vez por avatar).
const ACTION_DEFS = new Set(['dance', 'wave', 'jump']);
const activeActions = new Map(); // userId -> action ('dance' | 'wave' | 'jump')

/** Suelta la acción activa (si hay) y avisa a la sala que terminó. */
function clearAvatarAction(session, actionHint = null) {
  if (!session) return;
  const userId = session.userId;
  const current = activeActions.get(userId);
  if (!current) return;
  if (actionHint && current !== actionHint) return;
  activeActions.delete(userId);
  chatManager.deliver(session.stage, null, 'room.action', {
    userId,
    name: session.name,
    action: current,
    active: false,
    serverNow: Date.now(),
  }, { radius: 0 });
}

router.register('action.play', {
  rate: 'action',
  schema: { action: d => strField(d, 'action', { minLen: 2, maxLen: 16, required: true }) },
  handler: ({ session, send, d }) => {
    const c = getConfig();
    if (c?.actions?.enabled === false) return send('error', { code: 'actions_disabled', detail: 'Las acciones están deshabilitadas' });
    if (!can(session, 'actions.use')) return send('error', { code: 'forbidden', detail: 'Sin permiso para acciones' });
    const action = ACTION_DEFS.has(d.action) ? d.action : null;
    if (!action) return send('error', { code: 'bad_message', detail: 'Acción desconocida' });
    const userId = session.userId;
    const current = activeActions.get(userId);
    const next = current === action ? null : action; // toggle: la misma → apagar; otra → reemplazar
    if (next) activeActions.set(userId, next); else activeActions.delete(userId);
    const payload = { userId, name: session.name, action, active: !!next, serverNow: Date.now() };
    chatManager.deliver(session.stage, null, 'room.action', payload, { radius: 0 });
  },
});

// 🎙️ Micrófono del venue: anuncio del staff para toda la sala (cap staff.announce).
// No se bloquea por silenciado (es acción, no chat) pero sí se audita.
router.register('staff.announce', {
  rate: 'action',
  schema: { text: d => strField(d, 'text', { minLen: 1, maxLen: 160, required: true }) },
  handler: ({ session, send, d }) => {
    const c = getConfig();
    if (c?.actions?.enabled === false) return send('error', { code: 'actions_disabled', detail: 'Las acciones están deshabilitadas' });
    if (c?.actions?.staffAnnounce === false) return send('error', { code: 'forbidden', detail: 'El micrófono está apagado' });
    if (!can(session, 'staff.announce')) return send('error', { code: 'forbidden', detail: 'Solo el staff puede tomar el micrófono' });
    if (sessions.isMuted(session)) return send('error', { code: 'muted', detail: 'Estás silenciado — tampoco podés anunciar' });
    const text = chatManager.sanitizeText(d.text).slice(0, 140);
    if (!text) return send('error', { code: 'bad_message', detail: 'El anuncio está vacío' });
    const stage = session.stage;
    const payload = { text, by: session.name, role: session.role, serverNow: Date.now() };
    chatManager.deliver(stage, null, 'staff.announce', payload, { radius: 0 });
    moderation.log({ kind: 'announce', stage, actorId: session.userId, actorName: session.name, text }).catch(() => {});
  },
});

// 🖊️ La Pared: cualquiera puede dejar un mensaje; se persiste (ring buffer en storage)
// y se difunde a TODAS las salas — la pared del venue lo muestra pasando, dot-graphic.
// No es chat: no requiere cap, pero sí sesión viva y no estar silenciado. Rate: limits.wall.
router.register('wall.post', {
  rate: 'wall',
  schema: { text: d => strField(d, 'text', { minLen: 1, maxLen: 200, required: true }) },
  handler: ({ session, send, d }) => {
    if (sessions.isMuted(session)) {
      const leftMin = Math.ceil(sessions.muteLeftMs(session) / 60000);
      return send('error', { code: 'muted', detail: `Estás silenciado (${leftMin} min más) — tampoco podés escribir en la pared` });
    }
    const msg = wallManager.post({ text: d.text, by: session.name, role: session.role });
    if (!msg) return send('error', { code: 'bad_message', detail: 'El mensaje está vacío' });
    const payload = { ...msg };
    chatManager.deliver('venue', null, 'wall.message', payload, { radius: 0 });
    chatManager.deliver('street', null, 'wall.message', payload, { radius: 0 });
  },
});

// ── moderación (roles con caps mod.*) — el servidor valida rango ──
const findRankGuard = (actor, target) => roleRank(target) >= roleRank(actor);

router.register('mod.mute', {
  rate: 'global',
  cap: 'mod.mute',
  schema: {
    userId: d => strField(d, 'userId', { minLen: 1, maxLen: 64, required: true }),
    minutes: d => intField(d, 'minutes', { min: 1, max: 10080, required: true }),
  },
  handler: ({ session, send, d }) => {
    const c = getConfig();
    const options = (Array.isArray(c?.moderation?.muteMinutes) ? c.moderation.muteMinutes : [5, 15, 60]).map(Number);
    if (!options.includes(d.minutes)) {
      return send('error', { code: 'bad_message', detail: `Opciones válidas: ${options.join(', ')} minutos` });
    }
    const target = sessions.findByUserId(d.userId);
    if (!target) return send('error', { code: 'not_found', detail: 'No está en la fiesta' });
    if (findRankGuard(session, target)) return send('error', { code: 'forbidden', detail: 'No podés silenciar a alguien de tu rango o mayor' });
    const until = Date.now() + d.minutes * 60000;
    sessions.setMuted(target, until);
    if (target.socket) {
      try { routerSend(target.socket)('moderated', { action: 'mute', minutes: d.minutes, by: session.name }); } catch {}
      try { routerSend(target.socket)('session.state', sessions.statePayload(target, { includeToken: false })); } catch {}
    }
    moderation.log({ kind: 'mute', stage: target.stage, minutes: d.minutes, actorId: session.userId, actorName: session.name, targetId: target.userId, targetName: target.name }, { audit: true }).catch(() => {});
    send('mod.ok', { action: 'mute', userId: target.userId, minutes: d.minutes });
  },
});

router.register('mod.unmute', {
  rate: 'global',
  cap: 'mod.mute',
  schema: { userId: d => strField(d, 'userId', { minLen: 1, maxLen: 64, required: true }) },
  handler: ({ session, send, d }) => {
    const target = sessions.findByUserId(d.userId);
    if (!target) return send('error', { code: 'not_found', detail: 'No está en la fiesta' });
    sessions.setMuted(target, 0);
    if (target.socket) {
      try { routerSend(target.socket)('moderated', { action: 'unmute', by: session.name }); } catch {}
      try { routerSend(target.socket)('session.state', sessions.statePayload(target, { includeToken: false })); } catch {}
    }
    moderation.log({ kind: 'unmute', stage: target.stage, actorId: session.userId, actorName: session.name, targetId: target.userId, targetName: target.name }, { audit: true }).catch(() => {});
    send('mod.ok', { action: 'unmute', userId: target.userId });
  },
});

router.register('mod.kick', {
  rate: 'global',
  cap: 'mod.kick',
  schema: { userId: d => strField(d, 'userId', { minLen: 1, maxLen: 64, required: true }) },
  handler: ({ session, send, d }) => {
    const c = getConfig();
    const target = sessions.findByUserId(d.userId);
    if (!target) return send('error', { code: 'not_found', detail: 'No está en la fiesta' });
    if (findRankGuard(session, target)) return send('error', { code: 'forbidden', detail: 'No podés echar a alguien de tu rango o mayor' });
    if (target.deviceId) {
      moderation.kick(target.deviceId, { by: session.userId, cooldownMs: Number(c?.moderation?.kickCooldownMs) || 600000 }).catch(() => {});
    }
    rooms.eject(target, { reason: 'kicked' });
    if (target.socket) {
      try { routerSend(target.socket)('kicked', { reason: 'kick', by: session.name }); } catch {}
      try { target.socket.close(4003, 'kicked'); } catch {}
    }
    sessions.remove(target.token);
    moderation.log({ kind: 'kick', stage: target.stage, actorId: session.userId, actorName: session.name, targetId: target.userId, targetName: target.name }, { audit: true }).catch(() => {});
    send('mod.ok', { action: 'kick', userId: target.userId });
  },
});

router.register('mod.ban', {
  rate: 'global',
  cap: 'mod.ban',
  schema: { userId: d => strField(d, 'userId', { minLen: 1, maxLen: 64, required: true }) },
  handler: ({ session, send, d }) => {
    const target = sessions.findByUserId(d.userId);
    if (!target) return send('error', { code: 'not_found', detail: 'No está en la fiesta' });
    if (findRankGuard(session, target)) return send('error', { code: 'forbidden', detail: 'No podés banear a alguien de tu rango o mayor' });
    if (!target.deviceId) return send('error', { code: 'no_device', detail: 'La sesión no tiene deviceId — no se puede banear' });
    moderation.ban(target.deviceId, { by: session.userId }).catch(() => {});
    rooms.eject(target, { reason: 'banned' });
    if (target.socket) {
      try { routerSend(target.socket)('kicked', { reason: 'ban', by: session.name }); } catch {}
      try { target.socket.close(4003, 'banned'); } catch {}
    }
    sessions.remove(target.token);
    moderation.log({ kind: 'ban', stage: target.stage, actorId: session.userId, actorName: session.name, targetId: target.userId, targetName: target.name }, { audit: true }).catch(() => {});
    send('mod.ok', { action: 'ban', userId: target.userId });
  },
});

router.register('mod.log', {
  rate: 'global',
  cap: 'mod.mute',
  schema: { limit: d => intField(d, 'limit', { min: 1, max: 300 }) },
  handler: ({ send, d }) => {
    send('mod.log', { entries: moderation.recent(d?.limit || 100) });
  },
});

// ---------- HTTP ----------
const legacy = createLegacyApi({
  CLIENT_DIR, requireAdmin, requireUpload: requireAudioUpload, sendJson, getConfig, readBody,
  // 0.9.0: /admin/uploads/delete responde 409 si la pista está sonando
  isTrackPlaying: id => {
    try {
      const s = audioManager.stateFor();
      return s && s.status === 'playing' && String(s.trackId) === String(id);
    } catch { return false; }
  },
});

const server = http.createServer(async (req, res) => {
  try {
    res.__cors = corsHeadersFor(req); // todas las respuestas JSON heredan CORS allowlist
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);

    // ── público ──
    if (req.method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
        connections: clients.size,
        sessions: sessions.stats(),
        movement: rooms.stats(),
        codes: codesManager.list().total,
        configVersion: configManager.getVersion(),
        version: APP_VERSION,
        rssMb: Math.round(process.memoryUsage().rss / 1048576),
      });
    }
    if (req.method === 'GET' && pathname === '/api/config') {
      // config público: NUNCA incluye secretos (codes.json, tokens, auditoría viven aparte)
      return sendJson(res, 200, { ...getConfig(), configVersion: configManager.getVersion() });
    }

    // ── admin ──
    if (pathname === '/admin/config' && req.method === 'PUT') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8'));
      } catch (e) {
        return sendJson(res, 400, { error: e.code === 'body_too_big' ? 'body_too_big' : 'bad_json' });
      }
      try {
        const result = await configManager.save(body);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (e) {
        return sendJson(res, 400, { error: 'config inválida', details: e.details || [String(e.message)] });
      }
    }
    if (pathname === '/admin/config/import' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8'));
      } catch (e) {
        return sendJson(res, 400, { error: e.code === 'body_too_big' ? 'body_too_big' : 'bad_json' });
      }
      try {
        const result = await configManager.replaceAll(body && body.config ? body.config : body);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (e) {
        return sendJson(res, 400, { error: 'config inválida', details: e.details || [String(e.message)] });
      }
    }
    if (pathname === '/admin/config/schema' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      try {
        const schema = JSON.parse(fs.readFileSync(path.join(SERVER_DIR, 'config.schema.json'), 'utf8'));
        return sendJson(res, 200, schema);
      } catch {
        return sendJson(res, 500, { error: 'schema no disponible' });
      }
    }
    if (pathname === '/admin/config/history' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, { history: await configManager.history() });
    }
    if (pathname === '/admin/config/rollback' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
      } catch {
        return sendJson(res, 400, { error: 'bad_json' });
      }
      try {
        const result = await configManager.rollback(body?.version);
        return sendJson(res, 200, { ok: true, ...result });
      } catch (e) {
        return sendJson(res, e.statusCode || 400, { error: String(e.message) });
      }
    }

    // ── sala (etapa 9) — editor de sala + pool en Storage; live-apply por WS ──
    const mAdminRoom = pathname.match(/^\/admin\/room-layout\/(street|venue)$/);
    if (mAdminRoom && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const doc = roomAssets.getLayout(mAdminRoom[1]);
      if (!doc) return sendJson(res, 404, { error: 'layout no encontrado' });
      return sendJson(res, 200, { ok: true, roomId: mAdminRoom[1], layout: doc });
    }
    if (mAdminRoom && req.method === 'PUT') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8'));
      } catch (e) {
        return sendJson(res, 400, { error: e.code === 'body_too_big' ? 'body_too_big' : 'bad_json' });
      }
      const { errors, clean } = roomAssets.validateLayout(mAdminRoom[1], body && body.layout ? body.layout : body);
      if (errors.length) return sendJson(res, 400, { error: 'layout inválido', details: errors });
      await roomAssets.saveLayout(mAdminRoom[1], clean);
      broadcast('rooms.updated', { roomId: mAdminRoom[1] });
      return sendJson(res, 200, { ok: true, roomId: mAdminRoom[1], layout: clean });
    }
    if (pathname === '/admin/wall/clear' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const cleared = wallManager.clear();
      const state = wallManager.state(); // { messages: [] }
      for (const stage of ['venue', 'street']) {
        chatManager.deliver(stage, null, 'wall.state', state, { radius: 0 });
      }
      console.log(`[wall] historial reseteado por admin (${cleared} mensajes borrados)`);
      return sendJson(res, 200, { ok: true, cleared });
    }

    if (pathname === '/admin/characters' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const doc = charactersAssets.get();
      if (!doc) return sendJson(res, 404, { error: 'characters no encontrado' });
      return sendJson(res, 200, { ok: true, characters: doc, seed: charactersAssets.getSeed() });
    }
    if (pathname === '/admin/characters' && req.method === 'PUT') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8'));
      } catch (e) {
        return sendJson(res, 400, { error: e.code === 'body_too_big' ? 'body_too_big' : 'bad_json' });
      }
      const { errors, clean } = charactersAssets.validateCharacters(body && body.characters ? body.characters : body);
      if (errors.length) return sendJson(res, 400, { error: 'characters inválido', details: errors });
      await charactersAssets.save(clean);
      broadcast('characters.updated', { heads: true }); // los clientes re-hornean los sprites en vivo
      return sendJson(res, 200, { ok: true, characters: clean });
    }
    if (pathname === '/admin/objects-pool' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const doc = roomAssets.getPool();
      if (!doc) return sendJson(res, 404, { error: 'pool no encontrado' });
      return sendJson(res, 200, { ok: true, pool: doc });
    }
    if (pathname === '/admin/objects-pool' && req.method === 'PUT') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8'));
      } catch (e) {
        return sendJson(res, 400, { error: e.code === 'body_too_big' ? 'body_too_big' : 'bad_json' });
      }
      const { errors, clean } = roomAssets.validatePool(body && body.pool ? body.pool : body);
      if (errors.length) return sendJson(res, 400, { error: 'pool inválido', details: errors });
      await roomAssets.savePool(clean);
      broadcast('rooms.updated', { roomId: null, pool: true }); // el cliente recarga pool + layout
      return sendJson(res, 200, { ok: true, pool: clean });
    }

    // ── backup de personalización (0.9.12): todos los .json del storage en un .zip con fecha ──
    if (pathname === '/admin/backup' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      try {
        const { filename, buffer } = await buildBackup({ storage, uploadDir: UPLOAD_DIR, version: APP_VERSION });
        res.writeHead(200, withSecHeaders({
          'Content-Type': 'application/zip',
          'Content-Length': buffer.length,
          'Content-Disposition': `attachment; filename="${filename}"`,
        }));
        return res.end(buffer);
      } catch (e) {
        return sendJson(res, 500, { error: 'no se pudo armar el backup', detail: e.message });
      }
    }

    // ── códigos de entrada (etapa 4) — codes.json nunca sale del servidor; el listado va redactado ──
    if (pathname === '/admin/codes/generate' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8'));
      } catch {
        return sendJson(res, 400, { error: 'bad_json' });
      }
      try {
        const result = await codesManager.generate({
          count: body?.count,
          role: body?.role || 'attendee',
          maxUses: body?.maxUses === null ? null : (body?.maxUses ?? 1),
          prefix: body?.prefix || '',
          expiresAt: body?.expiresAt || null,
        });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (e) {
        return sendJson(res, 400, { error: e.code || 'bad_request', detail: String(e.message) });
      }
    }
    if (pathname === '/admin/codes' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, { ok: true, ...codesManager.list() });
    }
    if (pathname === '/admin/codes/revoke' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
      } catch {
        return sendJson(res, 400, { error: 'bad_json' });
      }
      const result = await codesManager.revoke(String(body?.id || ''));
      return sendJson(res, result.ok ? 200 : 404, result);
    }
    if (pathname === '/admin/codes/revoke-batch' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      let body;
      try {
        body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
      } catch {
        return sendJson(res, 400, { error: 'bad_json' });
      }
      const result = await codesManager.revokeBatch(String(body?.batchId || ''));
      return sendJson(res, 200, result);
    }

    if (pathname === '/admin/moderation/log' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, { ok: true, entries: moderation.recent(200) });
    }

    // ── legacy (v1) detrás de admin ──
    if (legacy.handle(req, res, pathname, url)) return;

    // ── preflight CORS (split deploy) ──
    if (req.method === 'OPTIONS' && (isPublicGetPath(pathname) || pathname.startsWith('/admin/') || pathname.startsWith('/api/'))) {
      const cors = corsHeadersFor(req);
      res.writeHead(204, withSecHeaders(cors));
      return res.end();
    }

    // ── estáticos ──
    // HEAD sobre estáticos/uploads (probadores de medios); el resto ya devolvió su respuesta
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'method_not_allowed' });
    }
    let rel = pathname === '/' ? '/index.html' : (pathname.endsWith('/') ? pathname + 'index.html' : pathname);
    // etapa 9: assets de sala y pool viven en Storage — intercepto antes que el disco
    if (rel === '/assets/characters.json') {
      const doc = charactersAssets.get();
      if (!doc) return sendJson(res, 404, { error: 'characters no encontrado' });
      res.writeHead(200, withSecHeaders({ ...(res.__cors || {}), 'Content-Type': MIME['.json'] || 'application/json', 'Cache-Control': 'no-cache' }));
      return res.end(JSON.stringify(doc));
    }
    if (rel === '/assets/objects-pool.json') {
      const pool = roomAssets.getPool();
      if (!pool) return sendJson(res, 404, { error: 'pool no encontrado' });
      res.writeHead(200, withSecHeaders({ ...(res.__cors || {}), 'Content-Type': MIME['.json'] || 'application/json', 'Cache-Control': 'no-cache' }));
      return res.end(JSON.stringify(pool));
    }
    // uploads de audio del DJ: el archivo vive en UPLOAD_DIR (volumen en producción), no en el disco del cliente
    if (rel.startsWith('/assets/uploads/')) {
      const base = path.basename(rel); // sin subdirectorios: sólo el archivo
      if (!base || base.startsWith('.') || base === 'uploads.json') { // el manifiesto no es público (/api/tracks lo expone ya)
        res.writeHead(404, withSecHeaders());
        return res.end('404');
      }
      const ext = path.extname(base).toLowerCase();
      sendFileWithRange(req, res, path.join(UPLOAD_DIR, base), MIME[ext] || 'application/octet-stream', 'public, max-age=3600');
      return;
    }
    const mStaticRoom = rel.match(/^\/assets\/rooms\/(street|venue)\.json$/);
    if (mStaticRoom) {
      const layout = roomAssets.getLayout(mStaticRoom[1]);
      if (!layout) return sendJson(res, 404, { error: 'layout no encontrado' });
      res.writeHead(200, withSecHeaders({ ...(res.__cors || {}), 'Content-Type': MIME['.json'] || 'application/json', 'Cache-Control': 'no-cache' }));
      return res.end(JSON.stringify(layout));
    }
    const filePath = path.join(CLIENT_DIR, path.normalize(rel));
    if (!filePath.startsWith(CLIENT_DIR)) {
      res.writeHead(403, withSecHeaders());
      return res.end();
    }
    const ext = path.extname(filePath).toLowerCase();
    const base = path.basename(filePath);
    const longCache = ext === '.mp3' || ext === '.png' || ext === '.jpg' || rel.startsWith('/assets/uploads/');
    const medCache = !longCache && ext === '.json' && base !== 'room-config.json' && base !== 'uploads.json' && base !== 'objects-pool.json' && base !== 'characters.json' && !rel.startsWith('/assets/rooms/');
    const cache = longCache ? 'public, max-age=3600' : medCache ? 'public, max-age=300' : 'no-cache';
    sendFileWithRange(req, res, filePath, MIME[ext] || 'application/octet-stream', cache);
  } catch (e) {
    console.error('[http] error inesperado:', e);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal' });
    else res.end();
  }
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: Number(getConfig()?.limits?.maxFrameBytes) || 4096,
  // etapa 10: si hay allowlist, el Origin del handshake debe estar — clientes no-browser (sin Origin) pasan
  verifyClient: ({ req }) => {
    if (CORS_ORIGINS.length === 0) return true;
    const origin = req?.headers?.origin;
    if (!origin) return true;
    return CORS_ORIGINS.includes('*') || CORS_ORIGINS.includes(origin);
  },
});

wss.on('connection', ws => {
  const ctx = { session: null, rateLimit, ip: null, isAlive: true, replaced: false };
  socketContexts.set(ws, ctx);
  clients.add(ws);
  ws.on('pong', () => { ctx.isAlive = true; });

  ws.on('message', raw => {
    try {
      router.handle(ws, ctx, raw);
    } catch (e) {
      // el router nunca debería lanzar; esto es la última red de contención
      console.error('[ws] excepción no capturada en handler:', e);
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    socketContexts.delete(ws);
    rateLimit.reset(ws);
    if (ctx.session) {
      sessions.detach(ctx.session, ws);
      rooms.handleSocketClose(ctx.session);
      clearAvatarAction(ctx.session); // etapa 14: la conexión se cierra → la acción activa termina
    }
  });
  ws.on('error', () => {});
});

// 0.9.13: ws aborta con 400 los upgrades a paths ajenos a '/ws', así que el
// relay del pool (/pool-relay, mismo puerto) se rutea a mano — patrón noServer
// de la doc de ws: un solo listener decide; /ws sigue idéntico que antes.
server.removeAllListeners('upgrade');
server.on('upgrade', (req, sock, head) => {
  try {
    if (isPoolRelayRequest(req)) { acceptPoolUpgrade(req, sock); return; }
  } catch (e) { try { sock.destroy(); } catch {} return; }
  wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req));
});

// heartbeat: ping cada 15 s; dos perdidos → terminate
const heartbeat = setInterval(() => {
  for (const ws of clients) {
    const ctx = socketContexts.get(ws);
    if (!ctx) continue;
    if (ctx.isAlive === false) {
      try { ws.terminate(); } catch {}
      continue;
    }
    ctx.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 15000);
if (heartbeat.unref) heartbeat.unref();

// ---------- cierre ordenado ----------
let shuttingDown = false;
const restartNoticeMs = () => Math.min(30000, Math.max(1000, Number(process.env.RESTART_NOTICE_MS) || 5000));
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  const inMs = restartNoticeMs();
  console.log(`\n[server] ${signal} — cerrando en orden (aviso de ${inMs} ms)…`);
  const frame = JSON.stringify({ t: 'server.restarting', d: { inMs } });
  for (const ws of clients) {
    try { ws.send(frame); } catch {}
  }
  clearInterval(heartbeat);
  try { await sessions.flushNow(); } catch (e) { console.error('[server] no se pudo persistir sesiones:', e.message); }
  // etapa 10: el aviso dura lo que dice — los clientes cuentan regresiva y reconectan solos
  await new Promise(r => setTimeout(r, inMs));
  for (const ws of clients) {
    try { ws.close(1012, 'server_restart'); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, HOST, () => {
  console.log(`Ciberdelia — http://${HOST}:${PORT}  (ws: /ws)  storage: ${process.env.STORAGE_DIR || path.join(process.cwd(), 'data')}`);
    const audioBoot = audioManager.bootSummary();
  console.log(`Sesiones vigentes al arrancar: ${resumedCount} · códigos cargados: ${codesCount} · bloqueos moderación: ${moderationCount} · audio: ${audioBoot.status}${audioBoot.name ? ' — ' + audioBoot.name : ''}`);
  if (!ADMIN_TOKEN) console.log('⚠  ADMIN_TOKEN no definido: /admin/* y mutaciones de la API deshabilitadas');
});
