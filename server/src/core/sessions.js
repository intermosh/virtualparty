/* Gestor de sesiones (núcleo).
   - Token de 128 bits CSPRNG por sesión.
   - Una sesión = un socket activo: hello con token ya conectado transfiere la sesión y
     el socket anterior recibe session.replaced.
   - Desconexión: la sesión conserva cupo y avatar durante session.graceMs (sin leave),
     y sigue válida hasta session.ttlMs desde lastSeen. Las sesiones se PERSISTEN con
     debounce — un reinicio del deploy no expulsa a nadie.
   - Roles: en la etapa 1 todo el que entra queda como guest en la calle (rol 0).
     El canje de códigos y la promoción a asistente/DJ/artista/moderador llegan en etapa 4/5. */
'use strict';

import crypto from 'node:crypto';

const TOKEN_BYTES = 16; // 128 bits
const now = () => Date.now();

export function createSessionManager(storage, { getConfig, isValidAvatar } = {}) {
  const cfg = () => (getConfig ? getConfig() : { session: { graceMs: 30000, ttlMs: 43200000 }, names: { minLength: 2, maxLength: 16, blocklist: [] } });

  /** @type {Map<string, object>} token -> session (objeto persistido; socket es efímero) */
  const sessions = new Map();
  let dirty = false;
  let flushTimer = null;

  const normalizeToken = t => (typeof t === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(t) ? t : null);

  const isValidName = name => {
    const { names } = cfg();
    const minLen = names?.minLength ?? 2;
    const maxLen = names?.maxLength ?? 16;
    if (typeof name !== 'string') return false;
    const trimmed = name.trim();
    if (trimmed.length < minLen || trimmed.length > maxLen) return false;
    const lower = trimmed.toLowerCase();
    const blocklist = Array.isArray(names?.blocklist) ? names.blocklist : [];
    return !blocklist.some(w => String(w).toLowerCase() && lower.includes(String(w).toLowerCase()));
  };

  const newUserId = () => 'u_' + crypto.randomBytes(9).toString('base64url');
  const newToken = () => crypto.randomBytes(TOKEN_BYTES).toString('base64url');

  function validateAvatar(avatarId) {
    if (typeof avatarId !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(avatarId)) return false;
    if (isValidAvatar) {
      try { return !!isValidAvatar(avatarId); } catch { return false; }
    }
    return true;
  }

  async function init() {
    const doc = await storage.get('sessions.json');
    if (doc && typeof doc === 'object' && Array.isArray(doc.sessions)) {
      for (const s of doc.sessions) {
        if (!s || !s.token || !s.userId) continue;
        s.connected = false;
        s.socket = null;
        sessions.set(s.token, s);
      }
    }
    sweep();
    return sessions.size;
  }

  const serialize = () => ({
    schemaVersion: 1,
    savedAt: now(),
    sessions: [...sessions.values()].map(({ socket, connected, ...persist }) => persist),
  });

  function scheduleFlush() {
    dirty = true;
    if (flushTimer) return;
    flushTimer = setTimeout(async () => {
      flushTimer = null;
      if (!dirty) return;
      dirty = false;
      try {
        await storage.set('sessions.json', serialize());
      } catch (e) {
        console.error('[sessions] no se pudo persistir:', e.message);
      }
    }, 1000);
    if (flushTimer.unref) flushTimer.unref();
  }

  async function flushNow() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    dirty = false;
    await storage.set('sessions.json', serialize());
  }

  function sweep() {
    const { session } = cfg();
    const ttl = session?.ttlMs ?? 43200000;
    const cutoff = now() - ttl;
    let removed = 0;
    for (const [token, s] of sessions) {
      if ((s.lastSeen || s.createdAt || 0) < cutoff) {
        sessions.delete(token);
        removed++;
      }
    }
    if (removed) scheduleFlush();
    return removed;
  }

  /**
   * Hello unificado:
   *  - con token válido → resume (misma sesión, otro socket si venía conectado)
   *  - sin token, con profile → crea sesión nueva (stage street, rol guest)
   * Devuelve { session, isNew, replaced } donde `replaced` es la sesión previa conectada (ya desconectada).
   */
  function hello({ token, profile, deviceId } = {}) {
    const normToken = normalizeToken(token);

    if (normToken && sessions.has(normToken)) {
      const session = sessions.get(normToken);
      const { session: sessionCfg } = cfg();
      const ttl = sessionCfg?.ttlMs ?? 43200000;
      if (now() - (session.lastSeen || session.createdAt || 0) > ttl) {
        sessions.delete(normToken);
      } else {
        const replacedSocket = session.socket && session.socket.readyState === 1 ? session.socket : null;
        session.lastSeen = now();
        session.deviceId = deviceId || session.deviceId || null;
        session.connected = false; // el caller conecta el nuevo socket
        session.socket = null;
        scheduleFlush();
        return { session, isNew: false, replacedSocket };
      }
    }

    // nueva sesión: requiere profile
    if (!profile || typeof profile !== 'object') {
      const err = new Error('bad_request');
      err.code = 'bad_profile';
      err.detail = 'Falta el perfil o el token de sesión';
      throw err;
    }
    const name = String(profile.name ?? '').trim().replace(/\s+/g, ' ');
    if (!isValidName(name)) {
      const err = new Error('bad_request');
      err.code = 'bad_name';
      const { names } = cfg();
      err.detail = `El nombre debe tener entre ${names?.minLength ?? 2} y ${names?.maxLength ?? 16} caracteres y no usar palabras bloqueadas`;
      throw err;
    }
    const avatar = String(profile.avatarId ?? '').trim();
    if (!validateAvatar(avatar)) {
      const err = new Error('bad_request');
      err.code = 'bad_avatar';
      err.detail = 'Elegí un avatar válido';
      throw err;
    }
    const session = {
      userId: newUserId(),
      token: newToken(),
      avatar,
      name,
      stage: 'street',
      role: 'guest',
      muted: false,
      mutedUntil: 0,
      codeId: null,
      pos: null,
      action: null,
      holding: null,
      deviceId: deviceId || null,
      createdAt: now(),
      lastSeen: now(),
      connected: false,
      socket: null,
    };
    sessions.set(session.token, session);
    scheduleFlush();
    return { session, isNew: true, replacedSocket: null };
  }

  /** Asocia el socket recién conectado a la sesión. */
  function attach(session, socket) {
    session.socket = socket;
    session.connected = true;
    session.lastSeen = now();
    scheduleFlush();
    return session;
  }

  /** El socket se desconectó: la sesión sobrevive (gracia + ttl).
      Si la sesión ya fue retomada por otro socket (session.replaced),
      no se toca el socket vigente. */
  function detach(session, socket) {
    if (!session) return;
    if (socket) {
      if (session.socket === socket) {
        session.socket = null;
        session.connected = false;
      }
    } else {
      session.socket = null;
      session.connected = false;
    }
    session.lastSeen = now();
    scheduleFlush();
  }

  /** Mensaje session.state público (nunca expone el token a otros; al propio cliente sí hace falta para persistirlo). */
  function statePayload(session, { includeToken = false } = {}) {
    const d = {
      stage: session.stage,
      role: session.role,
      avatar: session.avatar,
      name: session.name,
      userId: session.userId,
      pos: session.pos || null,
      seat: session.seat ? { x: session.seat.x, y: session.seat.y, dir: session.seat.dir || 's', cx: session.seat.cx, cy: session.seat.cy, ax: session.seat.ax, ay: session.seat.ay, unit: session.seat.unit } : null,
      muted: isMuted(session),
      mutedUntil: Number(session.mutedUntil) || 0,
      serverTime: now(),
    };
    if (includeToken) d.token = session.token;
    return d;
  }

  function stats() {
    let active = 0;
    for (const s of sessions.values()) if (s.socket && s.socket.readyState === 1) active++;
    return { total: sessions.size, active };
  }

  /** Busca una sesión por userId en TODAS las salas (conectadas o en gracia). */
  function findByUserId(userId) {
    const uid = String(userId ?? '');
    for (const s of sessions.values()) if (s.userId === uid) return s;
    return null;
  }

  /** ms restantes de silencio (0 = no silenciada). */
  function muteLeftMs(session) {
    return Math.max(0, (Number(session?.mutedUntil) || 0) - now());
  }
  function isMuted(session) {
    return muteLeftMs(session) > 0;
  }
  /** Silencia hasta untilMs (o quita el silencio con untilMs = 0). Persiste. */
  function setMuted(session, untilMs) {
    session.mutedUntil = untilMs > 0 ? Math.floor(untilMs) : 0;
    session.muted = session.mutedUntil > now();
    scheduleFlush();
    return session.muted;
  }

  /** ¿Hay otra sesión EN la sala con ese nombre (case/space-insensitive)? Incluye desconectadas en gracia. */
  function nameTaken(stage, name, exceptUserId = null) {
    const norm = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!norm) return false;
    for (const s of sessions.values()) {
      if (s.stage !== stage) continue;
      if (exceptUserId && s.userId === exceptUserId) continue;
      const other = String(s.name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (other === norm) return true;
    }
    return false;
  }

  /** Sesiones de una etapa/sala con socket activo. Referencias vivas: uso interno. */
  function listStage(stage) {
    const out = [];
    for (const s of sessions.values()) {
      if (s.stage === stage && s.socket && s.socket.readyState === 1) out.push(s);
    }
    return out;
  }

  /** Marca el almacen como sucio (persistencia con debounce). Para cambios de pos en etapa 3. */
  const touch = () => scheduleFlush();

  /** Descarta una sesión sin emitir nada (p. ej. huérfana tras server.full). */
  function remove(token) {
    if (sessions.delete(token)) scheduleFlush();
  }

  /** Busca una sesión por su token (HTTP-side, timing-safe). */
  function findByToken(token) {
    if (typeof token !== 'string' || !token) return null;
    const a = Buffer.from(token);
    for (const s of sessions.values()) {
      if (typeof s?.token !== 'string') continue;
      const b = Buffer.from(s.token);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return s;
    }
    return null;
  }

  const sweepTimer = setInterval(sweep, 60 * 1000);
  if (sweepTimer.unref) sweepTimer.unref();

  return { init, hello, attach, detach, statePayload, stats, flushNow, sweep, listStage, touch, remove, nameTaken, isMuted, muteLeftMs, setMuted, findByUserId, findByToken };
}
