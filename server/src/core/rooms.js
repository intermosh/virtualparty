/* Gestor de salas y movimiento (etapa 3 del contrato):
   - A* determinístico sobre la grilla de config.json + bloqueos del layout/pool
   - camino autoritativo del servidor: room.path { userId, pathOrigin, tiles, pathStart, tileMs }
     (pathStart = ms de reloj del servidor; los clientes interpolan, nadie camina por su cuenta)
   - presencia: room.state al entrar · user.joined/user.left con gracia (session.graceMs)
     y batching a network.tickMs para eventos no urgentes
   - capacidad por sala (capacity.venue/street, topes duros ya aplicados en config)
   - interest radius opcional (network.interestRadiusTiles, 0 = sala completa)
   - reconciliación de grilla: si el admin achica la sala, quien queda fuera o sobre
     un tile bloqueado reaparece en el spawn (teleport por room.path vacío); nada se borra. */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
// 0.10.0: la huella vive en client/ (mismo archivo que usa el juego; hermanos en repo/dev/Docker/zip)
import { footprintCells, blocksCell, seatUnits } from '../../../client/src/core/footprint.js';

const ROOMS = ['street', 'venue'];

// ── heap binario (determinístico) ─────────────────────
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(item) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (compare(a[p], a[i]) <= 0) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    if (a.length === 1) return a.pop();
    const top = a[0];
    a[0] = a.pop();
    let i = 0;
    for (;;) {
      const l = i * 2 + 1, r = l + 1;
      let m = i;
      if (l < a.length && compare(a[l], a[m]) < 0) m = l;
      if (r < a.length && compare(a[r], a[m]) < 0) m = r;
      if (m === i) break;
      [a[m], a[i]] = [a[i], a[m]];
      i = m;
    }
    return top;
  }
}
/** Orden total determinístico: f, luego h, luego y, luego x. */
const compare = (p, q) => (p.f - q.f) || (p.h - q.h) || (p.y - q.y) || (p.x - q.x);
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // N, E, S, W — sin diagonales (no corta esquinas)

/**
 * A* puro sobre grilla rectangular.
 * grid: { cols, rows, isWalkable(x, y) }  — isWalkable ya aplica grilla + tiles + decor
 * Devuelve { ok:true, path:[{x,y}...] } (sin el origen, con el destino),
 *          { ok:false, reason:'out_of_grid'|'blocked'|'too_far'|'unreachable' }
 */
export function findPath(grid, from, to, maxLen = 64) {
  const { cols, rows, isWalkable } = grid;
  const inBounds = (x, y) => x >= 0 && y >= 0 && x < cols && y < rows;
  if (!inBounds(to.x, to.y)) return { ok: false, reason: 'out_of_grid' };
  if (!isWalkable(to.x, to.y)) return { ok: false, reason: 'blocked' };
  if (from.x === to.x && from.y === to.y) return { ok: true, path: [] };
  const h = (x, y) => Math.abs(x - to.x) + Math.abs(y - to.y);
  const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

  const gScore = new Map();
  const parent = new Map();
  const startKey = from.y * cols + from.x;
  gScore.set(startKey, 0);
  const open = new Heap();
  open.push({ x: from.x, y: from.y, f: h(from.x, from.y), h: h(from.x, from.y) });
  const closed = new Uint8Array(cols * rows);

  while (open.size) {
    const cur = open.pop();
    const ck = cur.y * cols + cur.x;
    if (closed[ck]) continue;
    closed[ck] = 1;
    if (cur.x === to.x && cur.y === to.y) {
      const path = [];
      let k = ck;
      while (k !== startKey) {
        const x = k % cols, y = Math.floor(k / cols);
        path.push({ x, y });
        k = parent.get(k);
      }
      path.reverse();
      if (path.length > maxLen) return { ok: false, reason: 'too_far' };
      return { ok: true, path };
    }
    const gCur = gScore.get(ck);
    for (const [dx, dy] of DIRS) {
      const nx = cur.x + dx, ny = cur.y + dy;
      if (!inBounds(nx, ny) || !isWalkable(nx, ny)) continue;
      const nk = ny * cols + nx;
      if (closed[nk]) continue;
      const g = gCur + 1;
      if (gScore.has(nk) && gScore.get(nk) <= g) continue;
      gScore.set(nk, g);
      parent.set(nk, ck);
      const hh = h(nx, ny);
      open.push({ x: nx, y: ny, f: g + hh, h: hh });
    }
  }
  return { ok: false, reason: 'unreachable' };
}

/** Heap exportado para tests de determinismo. */
export { Heap as __Heap };

const clampInt = (v, min, max, fallback) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export function createRoomManager({ getConfig, sessions, clientDir, makeSend, assets } = {}) {
  const cfg = () => (getConfig ? getConfig() : {});

  // ── carga de layout y pool ──
  // Etapa 9: si `assets` (roomAssets) está, manda Storage (siempre fresco tras save).
  // Sin `assets`, cae al disco (compat con harnesses/tests viejos).
  const layoutCache = new Map(); // solo para el modo disco: roomId -> { doc, mtimeMs }
  const loadLayout = roomId => {
    if (assets) return assets.getLayout(roomId);
    const file = path.join(clientDir, 'assets', 'rooms', `${roomId}.json`);
    try {
      const st = fs.statSync(file);
      const cached = layoutCache.get(roomId);
      if (cached && cached.mtimeMs === st.mtimeMs) return cached.doc;
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      layoutCache.set(roomId, { doc, mtimeMs: st.mtimeMs });
      return doc;
    } catch {
      return null;
    }
  };
  let poolCache = { defs: null, at: 0 };
  const loadPool = () => {
    if (assets) return assets.getPoolDefs();
    const now = Date.now();
    if (poolCache.defs && now - poolCache.at < 2000) return poolCache.defs;
    const defs = new Map();
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(clientDir, 'assets', 'objects-pool.json'), 'utf8'));
      for (const o of doc.objects || []) defs.set(o.id, o);
    } catch { /* pool ilegible: la decoración no bloquea */ }
    poolCache = { defs, at: now };
    return defs;
  };
  const invalidateLayouts = () => layoutCache.clear(); // en modo assets la caché se actualiza en cada save

  /** Grilla efectiva de una sala desde config + layout. Única fuente de verdad. */
  function buildGrid(roomId) {
    const conf = (cfg().rooms && cfg().rooms[roomId]) || {};
    const fallback = ROOMS.includes(roomId) ? (roomId === 'venue' ? { cols: 24, rows: 20 } : { cols: 18, rows: 12 }) : { cols: 18, rows: 12 };
    const cols = clampInt(conf.grid?.cols, 1, 256, fallback.cols);
    const rows = clampInt(conf.grid?.rows, 1, 256, fallback.rows);
    const layout = loadLayout(roomId);
    const blocked = new Uint8Array(cols * rows);
    if (layout) {
      for (const t of layout.tiles || []) {
        if (!Number.isInteger(t?.x) || !Number.isInteger(t?.y)) continue;
        if (t.x < 0 || t.y < 0 || t.x >= cols || t.y >= rows) continue;
        if (t.walkable === false) blocked[t.y * cols + t.x] = 1;
      }
      const pool = loadPool();
      for (const d of layout.decoration || []) {
        if (!Number.isFinite(d?.x) || !Number.isFinite(d?.y)) continue;
        const def = pool.get(d.spriteId);
        if (!blocksCell(def, d)) continue; // única regla de «bloquea» (huella)
        for (const c of footprintCells(def, d)) {
          if (c.x < 0 || c.y < 0 || c.x >= cols || c.y >= rows) continue; // fuera de grilla: se ignora
          blocked[c.y * cols + c.x] = 1;
        }
      }
    }
    const isWalkable = (x, y) => x >= 0 && y >= 0 && x < cols && y < rows && !blocked[y * cols + x];
    return { roomId, cols, rows, blocked, isWalkable, layout };
  }

  function spawnOf(grid) {
    const { cols, rows, isWalkable } = grid;
    const layout = grid.layout;
    const def = Array.isArray(layout?.spawns) && layout.spawns[0] ? layout.spawns[0] : null;
    let x = clampInt(def?.x, 0, cols - 1, cols >> 1);
    let y = clampInt(def?.y, 0, rows - 1, rows >> 1);
    if (isWalkable(x, y)) return { x, y };
    // espiral hacia afuera hasta encontrar tile libre
    for (let r = 1; r < Math.max(cols, rows); r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = x + dx, ny = y + dy;
          if (isWalkable(nx, ny)) return { x: nx, y: ny };
        }
      }
    }
    return { x: 0, y: 0 };
  }

  // ── movimiento por usuario (en memoria; pos tile se persiste con debounce) ──
  /** Asiento serializado: celda lógica + centro visual + identidad de la unidad. */
  const seatPayload = seat => !seat ? null : {
    x: seat.x, y: seat.y, dir: seat.dir || 's',
    cx: Number.isFinite(seat.cx) ? seat.cx : seat.x,
    cy: Number.isFinite(seat.cy) ? seat.cy : seat.y,
    ax: seat.ax, ay: seat.ay, unit: seat.unit,
  };
  /** userId -> { origin:{x,y}, tiles:[{x,y}], pathStart, tileMs, lastEntered } */
  const movements = new Map();
  /** userId -> timeout de gracia pendiente de user.left */
  const graceTimers = new Map();
  const now = () => Date.now();

  function pathOf(session) {
    return movements.get(session.userId) || null;
  }

  /** Posición flotante (en tiles) a un instante dado. Determinística para servidor y clientes. */
  function positionAt(session, t = now()) {
    const mv = pathOf(session);
    if (!mv) {
      return session.pos ? { x: session.pos.x, y: session.pos.y, done: true } : null;
    }
    const { origin, tiles, pathStart, tileMs } = mv;
    if (!tiles.length || tileMs <= 0) return { x: origin.x, y: origin.y, done: true };
    const elapsed = t - pathStart;
    if (elapsed <= 0) return { x: origin.x, y: origin.y, done: false };
    const step = elapsed / tileMs;
    const i = Math.floor(step);
    if (i >= tiles.length) {
      const last = tiles[tiles.length - 1];
      return { x: last.x, y: last.y, done: true };
    }
    const f = step - i;
    const a = i === 0 ? origin : tiles[i - 1];
    const b = tiles[i];
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, done: false };
  }

  const tileOf = (session, t = now()) => {
    const p = positionAt(session, t);
    if (!p) return null;
    return { x: Math.min(Math.max(Math.round(p.x), 0), 10 ** 6), y: Math.min(Math.max(Math.round(p.y), 0), 10 ** 6) };
  };

  const movementPayload = mv => mv && {
    origin: { x: mv.origin.x, y: mv.origin.y },
    tiles: mv.tiles.map(t => ({ x: t.x, y: t.y })),
    pathStart: mv.pathStart,
    tileMs: mv.tileMs,
  };

  const memberPayload = (session, t = now()) => {
    const tile = tileOf(session, t) || session.pos || { x: 0, y: 0 };
    return {
      userId: session.userId,
      name: session.name,
      avatar: session.avatar,
      role: session.role,
      badge: cfg()?.roles?.[session.role]?.badge || null,
      tile: { x: tile.x, y: tile.y },
      path: movementPayload(pathOf(session)),
      seat: seatPayload(session.seat),
    };
  };

  // ── interés por radio (0 = toda la sala) ─────────────
  const interestRadius = () => clampInt(cfg()?.network?.interestRadiusTiles, 0, 64, 0);
  const withinInterest = (a, b, radius) => !radius || (Math.abs(a.x - b.x) <= radius && Math.abs(a.y - b.y) <= radius);

  // ── envío a sala (inmediato o batched por tickMs) ─────
  const sendTo = (ws, t, d) => { try { return makeSend ? makeSend(ws)(t, d) : false; } catch { return false; } };

  function sendToRoom(stage, t, payload, fromTile, { skipUserId = null, onlyUserId = null } = {}) {
    const radius = interestRadius();
    let sent = 0;
    for (const s of sessions.listStage(stage)) {
      if (skipUserId && s.userId === skipUserId) continue;
      if (onlyUserId && s.userId !== onlyUserId) continue;
      if (fromTile && radius > 0) {
        const rt = tileOf(s) || s.pos || { x: 0, y: 0 };
        if (!withinInterest(fromTile, rt, radius)) continue;
      }
      if (sendTo(s.socket, t, payload)) sent++;
    }
    return sent;
  }

  // batching de eventos no urgentes (network.tickMs, default 100 ms)
  let batchQueue = [];
  let lastFlush = 0;
  const batchTimer = setInterval(() => {
    if (!batchQueue.length) return;
    const tick = clampInt(cfg()?.network?.tickMs, 20, 1000, 100);
    const t = now();
    if (t - lastFlush < tick) return;
    lastFlush = t;
    const queue = batchQueue;
    batchQueue = [];
    for (const item of queue) {
      sendToRoom(item.stage, item.t, item.payload, item.fromTile, item.opts || {});
    }
  }, 50);
  if (batchTimer.unref) batchTimer.unref();

  const queueBatch = (stage, t, payload, fromTile, opts) => {
    if (batchQueue.length > 500) batchQueue.shift(); // tope defensivo
    batchQueue.push({ stage, t, payload, fromTile, opts });
  };

  // ── asientos (sillones) ─────────────────────────────
  const DIR_VEC = { n: [0, -1], e: [1, 0], w: [-1, 0], s: [0, 1] };
  /** Colocación con seat:true cuya huella contiene (x,y), con sus unidades. null si no hay. */
  function seatPlacementAt(layout, pool, x, y) {
    for (const d of layout?.decoration || []) {
      if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y) || !d.spriteId) continue;
      const def = pool.get(d.spriteId);
      if (!def || def.seat !== true) continue;
      const cells = footprintCells(def, d);
      if (!cells.some(c => c.x === x && c.y === y)) continue;
      const units = seatUnits(def, d);
      if (!units.length) continue;
      return { chair: d, def, cells, units, ax: Math.floor(d.x), ay: Math.floor(d.y) };
    }
    return null;
  }
  /** ¿La unidad está ocupada o reservada por OTRO? (las reservas viejas sin unidad equivalen a la unidad 0 del ancla) */
  function seatUnitTaken(stage, ax, ay, unit, selfSession) {
    for (const s of sessions.listStage(stage)) {
      if (s === selfSession) continue;
      for (const held of [s.seat, s.pendingSeat]) {
        if (!held) continue;
        if (held.unit === undefined) {
          if (held.x === ax && held.y === ay && unit === 0) return true; // reserva pre-0.10: el ancla era el asiento
        } else if (held.ax === ax && held.ay === ay && held.unit === unit) return true;
      }
    }
    return false;
  }
  /** Anillo alrededor de la huella: vecinos-8 de cada celda menos la huella, orden determinístico. */
  function footprintRing(cells, ux, uy) {
    const inside = new Set(cells.map(c => c.x + ',' + c.y));
    const ring = new Map();
    for (const c of cells) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        if (!dx && !dy) continue;
        const k = (c.x + dx) + ',' + (c.y + dy);
        if (!inside.has(k) && !ring.has(k)) ring.set(k, { x: c.x + dx, y: c.y + dy });
      }
    }
    return [...ring.values()].sort((a, b) =>
      (Math.max(Math.abs(a.x - ux), Math.abs(a.y - uy)) - Math.max(Math.abs(b.x - ux), Math.abs(b.y - uy))) ||
      (a.y - b.y) || (a.x - b.x));
  }
  /** Saca a la sesión del sillón: frente de la unidad, resto del anillo, spawn. No toca la sala. */
  function standFromSeat(session, { broadcast = true } = {}) {
    const seat = session.seat;
    if (!seat) return null;
    const stage = session.stage;
    const grid = buildGrid(stage);
    const { x, y } = seat;
    const vec = DIR_VEC[seat.dir] || DIR_VEC.s;
    let candidates = [[x + vec[0], y + vec[1]]];
    const layout = grid.layout;
    const pool = loadPool();
    const chair = (seat.ax !== undefined && layout)
      ? (layout.decoration || []).find(d => d && Math.floor(d.x) === seat.ax && Math.floor(d.y) === seat.ay && d.spriteId)
      : null;
    const def = chair ? pool.get(chair.spriteId) : null;
    if (chair && def) {
      const cells = footprintCells(def, chair);
      for (const c of footprintRing(cells, x, y)) candidates.push([c.x, c.y]);
    } else {
      // reserva vieja o colocación borrada: vecinos de la celda lógica, como antes
      for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) candidates.push([x + dx, y + dy]);
    }
    let to = null;
    for (const [nx, ny] of candidates) {
      if (grid.isWalkable(nx, ny)) { to = { x: nx, y: ny }; break; }
    }
    if (!to) to = spawnOf(grid);
    const from = { x, y };
    session.seat = null;
    session.pos = { ...to };
    movements.delete(session.userId);
    sessions.touch();
    if (broadcast) {
      sendToRoom(stage, 'room.path', {
        userId: session.userId, pathOrigin: { x: to.x, y: to.y }, tiles: [], pathStart: now(), tileMs: 0, seat: null,
      }, from);
    }
    return to;
  }

  /** seat.sit: tocar el sofá reserva una unidad y el avatar camina hasta ella. Sin cercanía. */
  function handleSeatSit({ session, send, d }) {
    const stage = session.stage;
    session.pendingSeat = null; // un nuevo sit cancela la reserva anterior
    const grid = buildGrid(stage);
    const found = seatPlacementAt(grid.layout, loadPool(), d.x, d.y);
    if (!found) {
      send('error', { code: 'not_seat', detail: 'Eso no es un asiento' });
      return;
    }
    const { chair, cells, units, ax, ay } = found;
    // unidad tocada: la que contiene la celda (misma partición que seatUnits)
    const touched = units.find(u => {
      const o = u.alongX ? d.x - ax : d.y - ay;
      return o >= u.a && o <= u.b;
    }) || units[0];
    if (session.seat && session.seat.ax === ax && session.seat.ay === ay && session.seat.unit === touched.index) {
      send('seat.ok', { seat: seatPayload(session.seat) }); // ya estaba sentado ahí
      return;
    }
    // unidad objetivo: la tocada, o la libre más cercana del mismo objeto
    const ordered = [...units].sort((a, b) =>
      (Math.max(Math.abs(a.x - d.x), Math.abs(a.y - d.y)) - Math.max(Math.abs(b.x - d.x), Math.abs(b.y - d.y))) ||
      (a.index - b.index));
    const target = ordered.find(u => !seatUnitTaken(stage, ax, ay, u.index, session));
    if (!target) {
      send('error', { code: 'seat_taken', detail: 'Ese sillón está ocupado' });
      return;
    }
    const want = { x: target.x, y: target.y, dir: target.dir, cx: target.cx, cy: target.cy, ax, ay, unit: target.index };
    session.pendingSeat = { ...want }; // reserva inmediata: dos avatares no van al mismo asiento
    if (session.seat) standFromSeat(session, { broadcast: false }); // estaba sentado en otro sillón
    // celda de aproximación: frente de la unidad primero, luego el anillo por distancia al avatar
    const vec = DIR_VEC[want.dir] || DIR_VEC.s;
    const from = moveOrigin(session, grid);
    const seen = new Set();
    const approach = [{ x: want.x + vec[0], y: want.y + vec[1] },
      ...footprintRing(cells, want.x, want.y)
        .sort((a, b) => (Math.max(Math.abs(a.x - from.x), Math.abs(a.y - from.y)) - Math.max(Math.abs(b.x - from.x), Math.abs(b.y - from.y))))]
      .filter(c => { const k = c.x + ',' + c.y; if (seen.has(k)) return false; seen.add(k); return grid.isWalkable(c.x, c.y); });
    const maxLen = clampInt(cfg()?.movement?.maxPathLength, 1, 512, 64);
    let picked = null, sawFar = false;
    for (const c of approach) {
      const res = findPath(grid, from, c, maxLen);
      if (res.ok) { picked = { cell: c, path: res.path }; break; }
      if (res.reason === 'too_far') sawFar = true;
    }
    if (!picked) {
      session.pendingSeat = null;
      send('error', sawFar
        ? { code: 'too_far', detail: 'El sillón está demasiado lejos' }
        : { code: 'unreachable', detail: 'No se puede llegar al sillón' });
      return;
    }
    if (from.x === picked.cell.x && from.y === picked.cell.y) {
      completeSeatSit(session, send); // ya estaba al lado: sentarse de inmediato
      return;
    }
    startPathMove(session, from, picked.path); // misma emisión que move.goto; al llegar, el tick sienta
  }

  /** Completa un sit reservado: valida que la unidad siga libre y emite lo de siempre. */
  function completeSeatSit(session, send) {
    const want = session.pendingSeat;
    session.pendingSeat = null;
    const stage = session.stage;
    if (!want) return;
    // desde el tick no hay send: se habla directo al socket de la sesión
    const tell = typeof send === 'function' ? send : ((t, d) => sendTo(session.socket, t, d));
    if (seatUnitTaken(stage, want.ax, want.ay, want.unit, session)) {
      tell('error', { code: 'seat_taken', detail: 'Ese sillón está ocupado' }); // al llegar, otro la tomó: quedarse parado
      return;
    }
    const from = tileOf(session) || session.pos || { x: want.x, y: want.y };
    movements.delete(session.userId);
    session.seat = { ...want };
    session.pos = { x: want.x, y: want.y };
    sessions.touch();
    sendToRoom(stage, 'room.path', {
      userId: session.userId, pathOrigin: { x: want.x, y: want.y }, tiles: [], pathStart: now(), tileMs: 0,
      seat: seatPayload(session.seat),
    }, from);
    tell('seat.ok', { seat: seatPayload(session.seat) });
  }

  /** seat.stand: levantarse del sillón. */
  function handleSeatStand({ session, send }) {
    session.pendingSeat = null;
    if (!session.seat) { send('seat.ok', { seat: null }); return; }
    standFromSeat(session);
    send('seat.ok', { seat: null });
  }

  // ── gracia → user.left ──────────────────────────────
  function clearGraceTimer(userId) {
    const t = graceTimers.get(userId);
    if (t) { clearTimeout(t); graceTimers.delete(userId); }
  }

  function handleSocketClose(session) {
    if (!session) return;
    session.pendingSeat = null; // desconexión: la reserva no sobrevive
    const userId = session.userId;
    const stage = session.stage;
    const graceMs = clampInt(cfg()?.session?.graceMs, 1000, 10 * 60 * 1000, 30000);
    clearGraceTimer(userId);
    const t = setTimeout(() => {
      graceTimers.delete(userId);
      if (session.socket && session.socket.readyState === 1) return; // volvió justo
      movements.delete(userId);
      sessions.touch();
      queueBatch(stage, 'user.left', { userId, reason: 'left' }, tileOf(session) || session.pos || null);
    }, graceMs);
    if (t.unref) t.unref();
    graceTimers.set(userId, t);
  }

  /** Algunos miembros quedaron fuera de la grilla tras un cambio: reaparecen en el spawn. */
  function reconcileGrids() {
    const out = [];
    for (const roomId of ROOMS) {
      const grid = buildGrid(roomId);
      for (const s of sessions.listStage(roomId)) {
        if (s.seat) continue; // sentado en un sillón: la silla bloquea el tile a propósito
        const p = s.pos;
        const mv = pathOf(s);
        const cur = tileOf(s) || p;
        const outOfBounds = cur && (cur.x >= grid.cols || cur.y >= grid.rows);
        const onBlocked = cur && !outOfBounds && !grid.isWalkable(cur.x, cur.y);
        if (!p || outOfBounds || onBlocked) {
          const spawn = spawnOf(grid);
          movements.set(s.userId, { origin: spawn, tiles: [], pathStart: now(), tileMs: 0, lastEntered: 0 });
          s.pos = { ...spawn };
          sessions.touch();
          sendToRoom(roomId, 'room.path', {
            userId: s.userId, pathOrigin: spawn, tiles: [], pathStart: now(), tileMs: 0,
          }, spawn);
          out.push({ userId: s.userId, roomId, to: spawn });
        } else if (mv && mv.tiles.some(t => t.x >= grid.cols || t.y >= grid.rows || !grid.isWalkable(t.x, t.y))) {
          // el camino en curso cruza la grilla nueva: re-panear desde cero
          movements.set(s.userId, { origin: { x: cur.x, y: cur.y }, tiles: [], pathStart: now(), tileMs: 0, lastEntered: 0 });
          sendToRoom(roomId, 'room.path', {
            userId: s.userId, pathOrigin: { x: cur.x, y: cur.y }, tiles: [], pathStart: now(), tileMs: 0,
          }, { x: cur.x, y: cur.y });
        }
      }
    }
    return out;
  }

  /** Commit de pos al tile entrado + persistencia debounced. Llamado por el tick interno. */
  const commitTimer = setInterval(() => {
    for (const [userId, mv] of movements) {
      // buscar la sesión en las dos salas conocidas (barrido chico)
      let s = null;
      for (const roomId of ROOMS) {
        s = sessions.listStage(roomId).find(x => x.userId === userId) || null;
        if (s) break;
      }
      {
        if (!s) { movements.delete(userId); continue; }
        if (s.socket && s.socket.readyState !== 1) break; // desconectada: conserva mv por si vuelve
        const pos = positionAt(s, now());
        if (!pos) break;
        const tileIdx = mv.tiles.length === 0
          ? -1
          : Math.min(mv.tiles.length - 1, Math.max(-1, Math.floor((now() - mv.pathStart) / Math.max(1, mv.tileMs))));
        const entered = tileIdx < 0 ? mv.origin : mv.tiles[tileIdx];
        const done = pos.done;
        const committedTile = done ? (mv.tiles[mv.tiles.length - 1] || mv.origin) : entered;
        const last = mv.lastEntered;
        if (!last || last.x !== committedTile.x || last.y !== committedTile.y) {
          mv.lastEntered = { ...committedTile };
          s.pos = { x: committedTile.x, y: committedTile.y };
          sessions.touch();
        }
        if (done) {
          movements.delete(userId); // positionAt cae a session.pos (último tile)
          if (s.pendingSeat) completeSeatSit(s, null); // llegó a la aproximación: sentarse (o seat_taken)
        }
        break;
      }
    }
  }, 500);
  if (commitTimer.unref) commitTimer.unref();

  /** Spawn inicial de una sesión que entra a la sala (idempotente). */
  function ensureSpawn(session) {
    const stage = session.stage;
    const grid = buildGrid(stage);
    if (session.seat) {
      // sentado: el tile del sillón está bloqueado a propósito — no reasignar spawn,
      // sólo normalizar pos al asiento por si el storage quedó inconsistente
      if (session.pos?.x === session.seat.x && session.pos?.y === session.seat.y) return session.pos;
      session.pos = { x: session.seat.x, y: session.seat.y };
      sessions.touch();
      return session.pos;
    }
    if (session.pos && Number.isInteger(session.pos.x) && Number.isInteger(session.pos.y)
        && grid.isWalkable(session.pos.x, session.pos.y)) {
      return session.pos;
    }
    const spawn = spawnOf(grid);
    session.pos = { ...spawn };
    movements.set(session.userId, { origin: { ...spawn }, tiles: [], pathStart: now(), tileMs: 0, lastEntered: 0 });
    sessions.touch();
    return session.pos;
  }

  /** room.state (snapshot de miembros) centrado en un espectador. Exportado para el canje de códigos. */
  function buildRoomState(viewer) {
    const stage = viewer.stage;
    const selfTile = tileOf(viewer) || viewer.pos;
    const radius = interestRadius();
    const members = [];
    for (const s of sessions.listStage(stage)) {
      if (s === viewer) continue;
      if (radius > 0) {
        const rt = tileOf(s) || s.pos;
        if (rt && selfTile && !withinInterest(selfTile, rt, radius)) continue;
      }
      members.push(memberPayload(s));
    }
    members.push(memberPayload(viewer)); // el último: el cliente reconoce su userId
    return {
      roomId: stage,
      stage,
      capacity: clampInt(stage === 'venue' ? cfg()?.capacity?.venue : cfg()?.capacity?.street, 1, 10000, 300),
      serverTime: now(),
      members,
    };
  }

  /**
   * Mueve una sesión EN VIVO a otra sala (canje de código, etapa 4):
   * avisa user.left al stage viejo, reposiciona en el spawn nuevo y devuelve el contexto.
   */
  function switchStage(session, newStage) {
    const oldStage = session.stage;
    const oldTile = tileOf(session) || session.pos || null;
    clearGraceTimer(session.userId);
    movements.delete(session.userId);
    session.seat = null; // canje de código / mudanza de sala: nunca viajás sentado
    session.pendingSeat = null;
    if (oldStage !== newStage) {
      sendToRoom(oldStage, 'user.left', { userId: session.userId, reason: 'left' }, oldTile);
    }
    session.stage = newStage;
    const grid = buildGrid(newStage);
    const spawn = spawnOf(grid);
    session.pos = { ...spawn };
    movements.set(session.userId, { origin: { ...spawn }, tiles: [], pathStart: now(), tileMs: 0, lastEntered: 0 });
    sessions.touch();
    return { oldStage, spawn };
  }

  /** room.state para quien acaba de adjuntarse; user.joined en batch para los demás. */
  function attachToRoom(session, ws, { isNew } = {}) {
    const stage = session.stage;
    clearGraceTimer(session.userId);
    if (isNew) {
      const capLimit = stage === 'venue' ? cfg()?.capacity?.venue : cfg()?.capacity?.street;
      const cap = clampInt(capLimit, 1, 10000, stage === 'venue' ? 150 : 300);
      const attached = sessions.listStage(stage).filter(s => s !== session);
      if (attached.length + 1 > cap) {
        sessions.remove(session.token);
        sendTo(ws, 'server.full', { room: stage, retryAfterMs: 5000, message: 'Está lleno, esperá afuera' });
        try { ws.close(1013, 'server_full'); } catch { /* noop */ }
        return 'full';
      }
    }
    ensureSpawn(session);
    // room.state NO se envía acá: el llamador decide el orden (session.state → room.state).
    // El cliente reconstruye el mundo al recibir session.state y encola los mensajes de
    // juego que llegan mientras carga; si room.state se enviara antes que session.state,
    // el engine anterior (a punto de ser descartado) lo procesaría y el mundo nuevo nunca
    // vería quiénes están en la sala (bug: tras un reinicio nadie se veía).
    const selfTile = tileOf(session) || session.pos;
    queueBatch(stage, 'user.joined', { user: memberPayload(session) }, selfTile, { skipUserId: session.userId });
    return 'ok';
  }

  /** Expulsa a la sesión de su sala YA (kick/ban, etapa 5): user.left inmediato, sin gracia. */
  function eject(session, { reason = 'kicked' } = {}) {
    if (!session) return;
    clearGraceTimer(session.userId);
    movements.delete(session.userId);
    queueBatch(session.stage, 'user.left', { userId: session.userId, reason }, tileOf(session) || session.pos || null);
  }

  /** Anuncia user.joined en la sala actual de la sesión (tras canje de códigos, p. ej.). */
  function announceJoin(session) {
    const t = tileOf(session) || session.pos || null;
    queueBatch(session.stage, 'user.joined', { user: memberPayload(session) }, t, { skipUserId: session.userId });
  }

  /** Origen de un movimiento: tile bajo los pies (o pos guardada). Común a move.goto y seat.sit. */
  const moveOrigin = (session, grid) => {
    const cur = positionAt(session, now());
    return cur
      ? {
          x: Math.min(grid.cols - 1, Math.max(0, Math.floor(cur.x))),
          y: Math.min(grid.rows - 1, Math.max(0, Math.floor(cur.y))),
        }
      : (session.pos || { x: grid.cols >> 1, y: grid.rows >> 1 });
  };
  /** Planifica A* hacia target. Devuelve { grid, from, res } (res.ok / res.reason). */
  const planPath = (session, target) => {
    const grid = buildGrid(session.stage);
    const from = moveOrigin(session, grid);
    const maxLen = clampInt(cfg()?.movement?.maxPathLength, 1, 512, 64);
    return { grid, from, res: findPath(grid, from, target, maxLen) };
  };
  /** Arranca un movimiento ya validado y difunde room.path (misma emisión que move.goto). */
  const startPathMove = (session, from, tiles) => {
    const speed = Number(cfg()?.movement?.tilesPerSecond);
    const tilesPerSecond = Number.isFinite(speed) && speed > 0 ? Math.min(20, speed) : 3.5;
    const tileMs = Math.max(20, Math.round(1000 / tilesPerSecond));
    const pathStart = now() + 60; // margen para que el broadcast llegue antes de arrancar
    movements.set(session.userId, { origin: { ...from }, tiles, pathStart, tileMs, lastEntered: null });
    session.pos = { ...from };
    sessions.touch();
    sendToRoom(session.stage, 'room.path', {
      userId: session.userId,
      pathOrigin: { x: from.x, y: from.y },
      tiles: tiles.map(p => ({ x: p.x, y: p.y })),
      pathStart,
      tileMs,
      seat: null,
    }, from);
  };

  /** move.goto: valida y calcula A*; difunde room.path a toda la sala (inmediato). */
  function handleMoveGoto({ session, send, d }) {
    session.pendingSeat = null; // cambiar de destino libera la reserva del asiento
    if (session.seat) standFromSeat(session); // caminar = levantarse primero
    const target = { x: d.x, y: d.y };
    const { from, res } = planPath(session, target);
    if (!res.ok) {
      const code = res.reason === 'too_far' ? 'move_too_far' : 'move_blocked';
      send('error', { code, detail: res.reason === 'too_far' ? 'El destino está demasiado lejos' : 'No se puede caminar ahí' });
      return;
    }
    startPathMove(session, from, res.path);
  }

  function stats() {
    return { moving: movements.size, gracePending: graceTimers.size };
  }

  return {
    buildGrid,
    spawnOf,
    findPath,
    positionAt,
    attachToRoom,
    buildRoomState,
    switchStage,
    handleSeatSit,
    handleSeatStand,
    announceJoin,
    eject,
    handleSocketClose,
    handleMoveGoto,
    ensureSpawn,
    reconcileGrids,
    invalidateLayouts,
    stats,
  };
}
