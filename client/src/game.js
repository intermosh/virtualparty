/* Vista del mundo v2 (etapa 4): canvas iso + cámara + input táctil/rueda/pinch.
   El mundo se construye desde config.json (grilla) + rooms/<id>.json (layout).
   En la calle hay multitud NPC determinística y la boletería (prop interactivo de píxeles del pool, interaction «booth»):
   tocarla abre el canje de código; si sale bien, la app carga el salón. */
'use strict';

import { loadRoom, decorSpriteRect } from './core/world.js';
import { objectPool } from './core/pool.js';
import { distToFootprint } from './core/footprint.js';
import { compareDepth, compareRects } from './core/depth.js';
import { createIsoCamera, isoCorner, tileCenter, TILE_W, TILE_H, WALL_H } from './core/camera.js';
import { loadCharacters, bakeSprite, invalidateCharactersCache } from './core/sprites.js';
import { prefs } from './core/prefs.js';

const BASE_SPRITE_SCALE = 6;
const TAP_MAX_MS = 260;
const TAP_MAX_MOVE = 10;
const BADGE_EMOJI = { badge_dj: '🎧', badge_mod: '🛡️', badge_artist: '🎙️' }; // fallback; la config (actions.badgeEmojis) manda
const ACTION_FRAMES = { dance: ['dance_a', 'dance_b'], wave: ['wave_a', 'wave_b'] };
const ACTION_RATE_MS = { dance: 350, wave: 280 };
const ACTION_EMOJI = { dance: '💃', wave: '👋', jump: '🦘' };

let engine = null;

const $ = (sel, root = document) => root.querySelector(sel);

export async function enterGame({ roomId, session, serverNow, send, onOpenRedeem, onAvatarTap, onOpenMic, onSeatState, onOpenWall, onOpenArcade, onNotice, onExit }) {
  moduleExitGame(); // idempotente: cerrar una sesión de mundo anterior si existe

  const canvas = $('#gameCanvas');
  const ctx = canvas.getContext('2d');
  const tapHint = $('#tapHint');
  const els = {
    exit: $('#gameExit'),
  };
  // reloj del servidor (los caminos llegan con pathStart en ms del servidor)
  const clock = () => (typeof serverNow === 'function' ? serverNow() : Date.now());
  const selfId = session.userId || null;

  // ── mundo desde config + layout ──
  const world = await loadRoom(roomId);
  const cfgSnapshot = world.cfg;
  const ROLL_BADGE = b => cfgSnapshot.actions?.badgeEmojis?.[b] || BADGE_EMOJI[b] || '';
  // badge mapping configurable en vivo: se relee del cfgSnapshot actualizado en applyConfigUpdate
  const getCam = () => cfgSnapshot.camera || {};

  // ── cámara ──
  const camera = createIsoCamera();
  const dprCap = () => Math.min(cfgSnapshot.performance?.dprMax ?? 2, window.devicePixelRatio || 1);

  // interpolación determinística de caminos (misma fórmula que positionAt del servidor)
  const interpPath = (mv, t) => {
    if (!mv) return null;
    const { origin, tiles, pathStart, tileMs } = mv;
    if (!Array.isArray(tiles) || !tiles.length || tileMs <= 0) return { x: origin.x, y: origin.y };
    const elapsed = t - pathStart;
    if (elapsed <= 0) return { x: origin.x, y: origin.y };
    const step = elapsed / tileMs;
    const i = Math.floor(step);
    if (i >= tiles.length) { const last = tiles[tiles.length - 1]; return { x: last.x, y: last.y }; }
    const f = step - i;
    const a = i === 0 ? origin : tiles[i - 1];
    const b = tiles[i];
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  };

  const spawnTile = () => world.getSpawn();
  const startTile = (session.pos && Number.isFinite(session.pos.x) && Number.isFinite(session.pos.y))
    ? { x: session.pos.x, y: session.pos.y }
    : spawnTile();
  const selfPos = { x: startTile.x, y: startTile.y }; // flotante (tiles)
  let selfPath = null; // { origin, tiles, pathStart, tileMs }
  let selfSeat = null; // {x,y,dir,cx,cy,...} — la posición lógica (selfPos) sigue entera al sentarse
  // centro visual de un asiento (puede ser .5): dónde se DIBUJA el avatar sentado
  const seatVisual = seat => ({
    x: Number.isFinite(seat?.cx) ? seat.cx : seat.x,
    y: Number.isFinite(seat?.cy) ? seat.cy : seat.y,
  });
  // normaliza seat del servidor (una sola versión para self, remotos y room.state)
  const cleanSeat = s => (s && Number.isFinite(s.x) && Number.isFinite(s.y)
    ? {
        x: s.x | 0, y: s.y | 0,
        dir: ['n', 's', 'e', 'w'].includes(String(s.dir)) ? s.dir : 's',
        cx: Number.isFinite(s.cx) ? s.cx : (s.x | 0),
        cy: Number.isFinite(s.cy) ? s.cy : (s.y | 0),
        ax: Number.isFinite(s.ax) ? s.ax : (s.x | 0),
        ay: Number.isFinite(s.ay) ? s.ay : (s.y | 0),
        unit: Number.isInteger(s.unit) ? s.unit : 0,
      }
    : null);
  // posición propia en px (pies), recalculada por frame
  const selfFeet = () => {
    if (selfSeat && (!selfPath || !selfPath.tiles || !selfPath.tiles.length)) {
      const v = seatVisual(selfSeat); // sentado: pies en el centro visual de la unidad
      const iso = tileCenter(v.x, v.y);
      return { x: iso.x, y: iso.y + TILE_H * 0.42, tx: v.x, ty: v.y };
    }
    const p = interpPath(selfPath, clock()) ?? selfPos;
    const iso = tileCenter(p.x, p.y);
    return { x: iso.x, y: iso.y + TILE_H * 0.42, tx: p.x, ty: p.y };
  };
  const avatarPosLike = (t) => {
    const iso = tileCenter(t.x, t.y);
    return { x: iso.x, y: iso.y + TILE_H * 0.42 };
  };
  // la cámara arranca encuadrando al avatar (aire para la cabeza)
  {
    const f0 = selfFeet();
    camera.setFocus(f0.x, f0.y - 40);
  }
  const savedPrefs = prefs.load();
  const initialZoom = savedPrefs.zoom || getCam().zoomDefault || 2;
  camera.zoomTo(initialZoom, { keepFocus: false });

  const boundsMarginPx = () => (getCam().edgeMarginTiles ?? 1) * TILE_W;

  const resize = () => {
    const parent = canvas.parentElement;
    const w = parent.clientWidth, h = parent.clientHeight;
    const dpr = dprCap();
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    camera.setView(w, h);
    camera.clamp(world.bounds, boundsMarginPx());
  };
  resize();
  window.addEventListener('resize', resize);

  // ── sprites de avatar (cache por avatarId: propio y ajenos) ──
  let charactersDoc = await loadCharacters();
  const spriteCache = new Map();
  const spriteFor = id => {
    if (!id) return null;
    if (!spriteCache.has(id)) {
      spriteCache.set(id, charactersDoc ? bakeSprite(charactersDoc, id, 'idle_s', BASE_SPRITE_SCALE) : null);
    }
    return spriteCache.get(id);
  };
  const sitSpriteFor = (id, dir) => {
    if (!id) return null;
    const frame = ['n', 's', 'e', 'w'].includes(dir) ? dir : 's';
    const key = `${id}|sit_${frame}`;
    if (!spriteCache.has(key)) {
      spriteCache.set(key, charactersDoc ? bakeSprite(charactersDoc, id, 'sit_' + frame, BASE_SPRITE_SCALE) : null);
    }
    return spriteCache.get(key);
  };
  const selfBadge = cfgSnapshot.roles?.[session.role]?.badge || null;
  const avatarSprite = () => spriteFor(session.avatar);
  const avatarBob = (t, phase = 0) => Math.sin(t * 2.1 + phase) * 1.4;

  // ── acciones de avatar (etapa 8): 💃/👋 con frames alternos de characters.json ──
  /** clave: 'self' | userId -> { action, until: performance.now()+durationMs } */
  const actionState = new Map();
  const actionSpriteFor = (id, action, t) => {
    if (!id) return null;
    if (action === 'jump') return spriteFor(id); // salto = rebote vertical del avatar base (sin frames propios)
    const fr = ACTION_FRAMES[action] || ACTION_FRAMES.wave;
    const rate = ACTION_RATE_MS[action] || 300;
    const frame = fr[Math.floor((t * 1000) / rate) % fr.length];
    const key = `${id}|${frame}`;
    if (!spriteCache.has(key)) {
      spriteCache.set(key, charactersDoc ? bakeSprite(charactersDoc, id, frame, BASE_SPRITE_SCALE) : null);
    }
    return spriteCache.get(key);
  };
  const activeAction = key => {
    const a = actionState.get(key);
    if (a && a.until > performance.now()) return a.action;
    if (a) actionState.delete(key); // vencida
    return null;
  };
  /** MIC stand (etapa 8/9): el venue lo define con decor mic_stand; el editor manda y aplica en vivo. */
  const micStandTileOf = () => (world.micStandTile ? { ...world.micStandTile } : null);
  // punto en pantalla que cae sobre un píxel opaco del sprite (misma fuente que el
  // pick: decorSpriteRect + máscara alfa). Los helpers viejos apuntaban medio tile
  // más abajo y caían en píxeles transparentes — con el pick preciso eso ya no abre.
  const spriteHitPt = c => {
    if (!c || !c.spriteId) return null;
    const canvas = objectPool.getCanvas(c.spriteId);
    const def = objectPool.getDef(c.spriteId);
    if (!canvas || !def) return null;
    const r = decorSpriteRect(def, canvas, { x: c.x, y: c.y, layer: c.layer });
    if (!r) return null;
    const cx = r.w >> 1, cy = r.h >> 1;
    const ok = (ix, iy) => ix >= 0 && iy >= 0 && ix < r.w && iy < r.h && alphaAt(canvas, ix, iy);
    if (ok(cx, cy)) return camera.worldToScreen(r.x + cx + 0.5, r.y + cy + 0.5);
    for (let rad = 1; rad < Math.max(r.w, r.h); rad++) // espiral desde el centro
      for (let dx = -rad; dx <= rad; dx++)
        for (const dy of [-rad, rad]) {
          if (ok(cx + dx, cy + dy)) return camera.worldToScreen(r.x + cx + dx + 0.5, r.y + cy + dy + 0.5);
          if (ok(cx + dy, cy + dx)) return camera.worldToScreen(r.x + cx + dy + 0.5, r.y + cy + dx + 0.5);
        }
    return camera.worldToScreen(r.x + cx + 0.5, r.y + cy + 0.5); // sin píxeles: el centro igual
  };
  const micStandScreen = () => {
    const micStand = micStandTileOf();
    return micStand ? spriteHitPt(micStand) : null;
  };
  /** Interactivo «La Pared» (etapa 11): decor con interaction 'wall'.
   *  Etapa 12: el LED público vive en el muro OESTE (x=0) — el muro norte quedó para el TV 3×. */
  const wallTileOf = () => (world.wallTile ? { ...world.wallTile } : null);
  /** Interactivo «Arcade» (etapa 11): decor con interaction 'arcade'; url desde el pool.
      Etapa 13: puede haber varias máquinas; cada una abre su juego (def.url). */
  const arcadeTileOf = () => (world.arcadeTile ? { ...world.arcadeTile } : null);
  /** Interactivo «Boletería» (etapa 15): decor con interaction 'booth'; el mismo objeto de La Calle. */
  const boothTileOf = () => (world.boothTile ? { ...world.boothTile } : null);
  const arcadeDecorsOf = () => (Array.isArray(world.arcadeDecors) ? world.arcadeDecors.map(d => ({ ...d }))
    : (world.arcadeTile ? [{ ...world.arcadeTile, url: world.arcadeUrl || '/games/arcade-demo.html' }] : []));
  const arcadeScreenOf = a => spriteHitPt(a);
  const arcadeScreen = () => {
    const a = arcadeTileOf();
    return a ? arcadeScreenOf(a) : null;
  };
  // sillas (0.10.0): punto sobre el sprite del sofá cuya unidad lógica es (x,y); legado si no se halla
  const seatScreenOf = s => {
    const u = (world.seats || []).find(u => (u.x | 0) === (s.x | 0) && (u.y | 0) === (s.y | 0));
    const dec = u && (world.seatDecors || []).find(d => d.x === u.ax && d.y === u.ay);
    const pt = dec ? spriteHitPt({ ...dec, layer: dec.layer }) : null;
    if (pt) return pt;
    const iso = tileCenter(s.x + 0.5, s.y + 0.5);
    return camera.worldToScreen(iso.x, iso.y + TILE_H * 0.42 - 45);
  };
  /** ¿Punto de mundo isométrico dentro de la banda del muro norte? A=(0,0) → B=(cols·32, cols·16), alto WALL_H */
  const inNorthWall = (wx, wy) => {
    const bx = world.cols * (TILE_W / 2), by = world.cols * (TILE_H / 2);
    const u = wx / bx;
    if (u < -0.02 || u > 1.02) return false;
    const v = (u * by - wy) / WALL_H;
    return v >= -0.02 && v <= 1.02;
  };
  /** ¿Punto de mundo isométrico dentro de la banda del muro OESTE? A=(0,0) → B=isoCorner(0,rows), alto WALL_H */
  const inWestWall = (wx, wy) => {
    const bx = -world.rows * (TILE_W / 2), by = world.rows * (TILE_H / 2);
    if (bx === 0) return false;
    const u = wx / bx;
    if (u < -0.02 || u > 1.02) return false;
    const v = (u * by - wy) / WALL_H;
    return v >= -0.02 && v <= 1.02;
  };
  /** La pared interactiva se toca donde está el LED: oeste si el decor está en x=0, norte si está en y=0. */
  const inWallBand = (wx, wy) => {
    const t = wallTileOf();
    if (t && t.x === 0 && t.y !== 0) return inWestWall(wx, wy);
    return inNorthWall(wx, wy);
  };
  // ── La Pared: mensajes que pasan por el muro como LED dot-matrix (tapa configurable — etapa 14) ──
  // La config del LED vive en el objeto del pool con interaction 'wall' (clave `led`),
  // editable en el Editor de objetos. Defaults: como hasta hoy (derecha→izquierda, 2 filas).
  const WALL_MAX = 8;
  let wallMessages = [];
  const LED_DEFAULTS = { scrollDir: 'rtl', font: 'retro', stack: 2, lightColor: '#22d3ee', lightType: 'dot' };
  const ledCfg = () => world.wallLed || LED_DEFAULTS;
  const MARQUEE_FONTS = {
    retro: 'bold 15px "Eurostile", "Bank Gothic", "Orbitron", "Courier New", monospace',
    mono: 'bold 15px "Courier New", monospace',
    block: '900 15px "Arial Black", Arial, sans-serif',
    serif: 'bold 15px Georgia, "Times New Roman", serif',
  };
  // texto para wallDebug / e2e: últimas filas apiladas, unidas por ✦
  const marqueeText = () => {
    const n = ledCfg().stack;
    return wallMessages
      .slice(-n)
      .map(m => ((m.by ? m.by + ' · ' : '') + m.text).toUpperCase())
      .join('   ✦   ')
      .slice(-110);
  };
  const hexRgb = hex => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  };
  const mixWhite = (c, k) => `rgb(${Math.round(c.r + (255 - c.r) * k)},${Math.round(c.g + (255 - c.g) * k)},${Math.round(c.b + (255 - c.b) * k)})`;
  const rgbStr = (c, a) => `rgba(${c.r},${c.g},${c.b},${a})`;
  // muestreo en un canvas con margen de ascensores: antes 15px sobre baseline 13 en 16px de alto
  // recortaba la parte alta de los glifos (los acentos y el tope de la mayúscula caían fuera del
  // canvas o en una fila de anti-aliasing bajo el umbral alpha>100) → faltaba la primera fila de
  // puntos arriba de las letras. Ahora hay 5px útiles arriba del ascender típico y el rayado entra sano.
  const MARQUEE_H = 24, MARQUEE_STEP = 2, MARQUEE_BASELINE = 19;
  const ledRowCache = new Map(); // `${font}|${text}` -> { dots: [{x,y}], rawWidth }
  const buildLedRow = (text, fontKey) => {
    const key = fontKey + '|' + text;
    const hit = ledRowCache.get(key);
    if (hit) return hit;
    const font = MARQUEE_FONTS[fontKey] || MARQUEE_FONTS.retro;
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    const tw = Math.max(8, Math.ceil(probe.measureText(text).width) + 6);
    const c = document.createElement('canvas');
    c.width = tw; c.height = MARQUEE_H;
    const g = c.getContext('2d');
    g.font = font; g.fillStyle = '#fff';
    g.fillText(text, 3, MARQUEE_BASELINE);
    const img = g.getImageData(0, 0, tw, MARQUEE_H).data;
    const dots = [];
    for (let y = 0; y < MARQUEE_H; y += MARQUEE_STEP) {
      for (let x = 0; x < tw; x += MARQUEE_STEP) {
        if (img[(y * tw + x) * 4 + 3] > 100) dots.push({ x, y });
      }
    }
    const row = { dots, rawWidth: tw };
    ledRowCache.set(key, row);
    if (ledRowCache.size > 24) ledRowCache.delete(ledRowCache.keys().next().value);
    return row;
  };
  const drawWallMarquee = t => {
    if (roomId !== 'venue' || !wallTileOf() || wallMessages.length === 0) return;
    const led = ledCfg();
    const stack = Math.max(1, Math.min(4, led.stack | 0));
    const fontKey = MARQUEE_FONTS[led.font] ? led.font : 'retro';
    const rgb = hexRgb(led.lightColor) || { r: 34, g: 211, b: 238 };
    const rowH = WALL_H / stack;
    const rowScale = rowH / MARQUEE_H;
    const S = rowScale;
    const CYCLE_MS = 17000;
    const A = { x: 0, y: 0 };
    const B = isoCorner(0, world.rows);
    const wallLen = Math.hypot(B.x - A.x, B.y - A.y);
    const ux = (B.x - A.x) / wallLen, uy = (B.y - A.y) / wallLen; // eje del muro (unitario)
    // filas: la más reciente arriba, hacia abajo las más viejas
    const recent = wallMessages.slice(-stack).reverse();
    ctx.save();
    // clip a la banda del muro oeste (A→B, alto WALL_H)
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.lineTo(B.x, B.y - WALL_H);
    ctx.lineTo(A.x, A.y - WALL_H);
    ctx.closePath();
    ctx.clip();
    const DOT = MARQUEE_STEP * S * (led.lightType === 'bar' ? 0.88 : 0.82);
    const HALO = led.lightType === 'neon' ? 1.3 : 0.95;
    const haloAlpha = led.lightType === 'neon' ? 0.14 : 0.2;
    const coreLight = led.lightType === 'neon' ? 0.3 : 0.45;
    if (led.lightType === 'neon') ctx.globalCompositeOperation = 'lighter';
    // colocación manual (shear): las columnas de puntos quedan VERTICALES sobre el muro
    recent.forEach((m, row) => {
      const text = ((m.by ? m.by + ' · ' : '') + m.text).toUpperCase().slice(-90);
      const data = buildLedRow(text, fontKey);
      const dataWidth = data.rawWidth * S;
      const SPAN = wallLen + dataWidth + 120;
      const frac = (((t * 1000 + row * 2600) % CYCLE_MS) / CYCLE_MS);
      // rtl: entra por la derecha → sale por la izquierda (clásico); ltr: al revés
      const x = led.scrollDir === 'ltr'
        ? -dataWidth - 60 + frac * SPAN
        : wallLen + dataWidth + 60 - frac * SPAN;
      const rowTop = -WALL_H + row * rowH; // relativo al piso del muro
      const dotAt = (d, halo) => {
        const sDist = x - d.x * S;
        if (sDist < -DOT * 2 || sDist > wallLen + DOT * 2) return;
        const px = A.x + ux * sDist;
        const py = A.y + uy * sDist + rowTop + d.y * S;
        if (led.lightType === 'bar') { // bloques anchos tipo panel industrial
          const w = DOT * 1.72;
          if (halo) { ctx.fillRect(px - w / 2, py - DOT * HALO, w, DOT * HALO * 2); return; }
          ctx.fillRect(px - w / 2, py - DOT / 2, w, DOT);
          return;
        }
        if (halo) ctx.fillRect(px - DOT * HALO, py - DOT * HALO, DOT * HALO * 2, DOT * HALO * 2);
        else ctx.fillRect(px - DOT / 2, py - DOT / 2, DOT, DOT);
      };
      // halo + núcleo — look dot-graphic (neon: aditivo, halo amplio)
      ctx.fillStyle = rgbStr(rgb, haloAlpha);
      for (const d of data.dots) dotAt(d, true);
      ctx.fillStyle = mixWhite(rgb, coreLight);
      for (const d of data.dots) dotAt(d, false);
    });
    ctx.restore();
  };

  // ── presencia: miembros remotos ──
  /** userId -> { name, avatar, role, tile:{x,y}, path|null, seat|null } */
  const remotes = new Map();
  const normalizeMv = o => {
    if (!o || !o.origin) return null;
    const origin = { x: Number(o.origin.x) || 0, y: Number(o.origin.y) || 0 };
    const tiles = Array.isArray(o.tiles) ? o.tiles.map(p => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 })) : [];
    return { origin, tiles, pathStart: Number(o.pathStart) || 0, tileMs: Number(o.tileMs) || 200 };
  };
  const remoteFromMember = m => ({
    name: m.name || '…',
    avatar: m.avatar,
    role: m.role || 'guest',
    badge: m.badge || null,
    tile: m.tile ? { x: Number(m.tile.x) || 0, y: Number(m.tile.y) || 0 } : { x: 0, y: 0 },
    path: m.path ? normalizeMv(m.path) : null,
    seat: cleanSeat(m.seat),
  });
  const remotePos = (r, t) => {
    if (r.seat && (!r.path || !r.path.tiles || !r.path.tiles.length)) return { ...seatVisual(r.seat) };
    return interpPath(r.path, t) ?? r.tile;
  };
  const phaseOf = id => {
    let h = 0;
    for (let i = 0; i < String(id).length; i++) h = (h * 31 + String(id).charCodeAt(i)) | 0;
    return (h % 100) / 100 * Math.PI * 2;
  };
  // update: el tag superior muestra CONECTADOS en la sala (antes: nombre de sala y RTT)
  const updateChip = () => {
    const el = document.getElementById('connText');
    if (el) el.textContent = `en línea · ${remotes.size + 1} conectado${remotes.size === 0 ? '' : 's'}`;
  };
  const chatTtlMs = () => Number(cfgSnapshot.chat?.ttlMs) || 5000;
  const nameLabelsMode = () => cfgSnapshot.performance?.nameLabels ?? 'near';
  const nameLabelsRadius = () => Number(cfgSnapshot.performance?.nameLabelRadiusTiles) || 6;

  // ── boletería (solo la calle) ──
  const isStreet = roomId === 'street';
  const boothTile = boothTileOf();
  if (isStreet && tapHint) tapHint.textContent = 'Acercate a la boletería y tocala para canjear';
  const rr = (c, x, y, w, h, r) => {
    const rad = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rad, y);
    c.arcTo(x + w, y, x + w, y + h, rad);
    c.arcTo(x + w, y + h, x, y + h, rad);
    c.arcTo(x, y + h, x, y, rad);
    c.arcTo(x, y, x + w, y, rad);
    c.closePath();
  };

  // ── multitud NPC determinística (solo la calle) ──
  const mulberry32 = seed => {
    let a = (seed >>> 0) || 1;
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const crowdCfg = isStreet ? (cfgSnapshot.rooms?.street?.crowd || {}) : {};
  const crowdCount = Math.max(0, Math.min(120, Number(crowdCfg.count) || 0));
  const crowdSeed = Number(crowdCfg.seed) || 1;
  const skinTones = charactersDoc?.skinTones || [];
  // pool de la multitud: ids compuestos (cabeza × ropa × color / disfraz × color)
  // + los legacy horneados; cada uno con sus variantes de piel
  const comboPool = [];
  {
    const colors = (charactersDoc?.outfitColors || []).map(c => c.id);
    const tops = charactersDoc?.outfitTops || ['tee', 'buzo', 'tank'];
    for (const h of Object.keys(charactersDoc?.heads || {}))
      for (const t of tops) for (const col of colors) comboPool.push(`${h}-${t}-${col}`);
    const costumes = (charactersDoc?.characters || []).filter(c => c?.meta?.kind === 'disfraz').map(c => c.id);
    for (const cst of costumes) for (const col of colors) comboPool.push(`${cst}-${col}`);
  }
  const basePool = [...(charactersDoc?.characters || []).map(c => c.id), ...comboPool];
  const avatarPool = basePool.flatMap(id => [id, ...skinTones.map(t => `${id}-${t.id}`)]);
  const crowd = [];
  if (crowdCount > 0 && avatarPool.length > 0) {
    const rng = mulberry32(crowdSeed * 2654435761 >>> 0);
    for (let i = 0; i < crowdCount; i++) {
      let cx = 1 + rng() * (world.cols - 2);
      const cy = 2.5 + rng() * (world.rows - 4);
      if (boothTile && Math.hypot(cx - boothTile.x, cy - boothTile.y) < 1.6) cx = Math.min(world.cols - 1.5, cx + 2.4);
      crowd.push({
        cx, cy,
        ax: 0.5 + rng() * 1.15,
        ay: 0.5 + rng() * 1.15,
        wx: 0.22 + rng() * 0.38,
        wy: 0.19 + rng() * 0.36,
        px: rng() * Math.PI * 2,
        py: rng() * Math.PI * 2,
        avatar: avatarPool[Math.floor(rng() * avatarPool.length)],
        phase: rng() * Math.PI * 2,
      });
    }
  }
  // multitud reactiva al DJ (etapas 6): fracción de NPCs que "sienten" el bajo
  const REACT_CROWD_SHARE = 0.55; // fracción de la multitud que siente el bajo
  const reactCrowd = () => crowdCfg.reactToAudio !== false && !!(window.__vpp && window.__vpp.audioEnergy);

  const crowdPos = (npc, t) => ({
    x: npc.cx + npc.ax * Math.sin(t * npc.wx + npc.px),
    y: npc.cy + npc.ay * Math.cos(t * npc.wy + npc.py),
  });

  // ── burbujas del mundo (voz corta + gestos) ──
  /** { id, userId|null (null = propia), text? | emoji?, until, mention } */
  const worldBubbles = [];
  let bubbleId = 0;
  const pushBubble = (userId, data, ttlMs) => {
    // self userId o null = propio; igual que el resto de mensajes, nunca confiamos en otra posición
    worldBubbles.push({ id: ++bubbleId, userId, until: performance.now() + ttlMs, ...data });
    if (worldBubbles.length > 40) worldBubbles.shift();
  };

  // ── estado dinámico ──
  const markers = []; // {x, y, t0}
  let raf = 0;
  let lastT = 0;
  let fpsAcc = 0;
  let markerId = 0;
  let hintDismissed = false;
  let disposed = false;

  const cfgZoomMin = () => getCam().zoomMin ?? 1;
  const cfgZoomMax = () => getCam().zoomMax ?? 4;
  const cfgLerp = () => getCam().followLerp ?? 8;

  const addMarker = (tx, ty) => {
    markers.push({ x: tx, y: ty, t0: performance.now(), id: ++markerId });
    if (markers.length > 8) markers.shift();
    if (tapHint && !hintDismissed) {
      hintDismissed = true;
      tapHint.classList.add('gone');
    }
  };

  // ── input: rueda, pinch, tap ──
  const clampZoom = z => camera.zoomTo(Math.max(cfgZoomMin(), Math.min(cfgZoomMax(), z)), { keepFocus: true });
  const onWheel = e => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0016);
    clampZoom(camera.getState().zoom * factor);
    prefs.save({ zoom: Math.round(camera.getState().zoom * 100) / 100 });
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });

  const pointers = new Map(); // pointerId -> {x, y}
  let pinch = null; // {d0, zoom0}
  let tapStart = null;
  // ── paneo manual (0.9.3): arrastrar con un dedo desplaza la cámara para mirar
  // otras áreas; el seguimiento al avatar vuelve solo cuando el avatar se mueve.
  const panOffset = { x: 0, y: 0 }; // px mundo, sumado al foco cada frame
  let panLast = null; // última pos de pantalla del dedo que panea
  const resetPan = () => { panOffset.x = 0; panOffset.y = 0; };

  const pos = e => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = e => {
    canvas.setPointerCapture?.(e.pointerId);
    const p = pos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom0: camera.getState().zoom };
      tapStart = null;
      panLast = null;
    } else if (pointers.size > 2) {
      pinch = null; // 3er dedo: se cancela el pinch (sin salto al volver a 2)
    } else if (pointers.size === 1) {
      tapStart = { ...p, t: performance.now() };
      panLast = { ...p };
    }
  };
  const onPointerMove = e => {
    if (!pointers.has(e.pointerId)) return;
    const p = pos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      clampZoom(pinch.zoom0 * (d / pinch.d0));
      prefs.save({ zoom: Math.round(camera.getState().zoom * 100) / 100 });
      return;
    }
    if (pointers.size !== 1) return;
    if (!panLast) { panLast = { ...p }; return; } // dedo que quedó de un pinch: re-anclar sin salto
    const zoom = camera.getState().zoom || 1;
    // solo panea si ya superó el umbral de tap (si no, todavía puede ser un tap)
    if (tapStart && Math.hypot(p.x - tapStart.x, p.y - tapStart.y) >= TAP_MAX_MOVE) {
      panOffset.x -= (p.x - panLast.x) / zoom;
      panOffset.y -= (p.y - panLast.y) / zoom;
    }
    panLast = { ...p };
  };
  const onPointerUp = e => {
    const p = pos(e);
    const wasPinch = pinch !== null;
    pointers.delete(e.pointerId);
    if (pointers.size === 2) {
      // de 3 a 2 dedos: retomar el pinch desde la distancia actual (sin salto)
      const [a, b] = [...pointers.values()];
      pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom0: camera.getState().zoom };
      tapStart = null;
      panLast = null;
      return;
    }
    if (pointers.size < 2) pinch = null;
    if (pointers.size > 0) { panLast = null; return; } // queda un dedo: re-anclar sin salto
    if (wasPinch) prefs.save({ zoom: Math.round(camera.getState().zoom * 100) / 100 }); // persistir como la rueda
    panLast = null;
    if (wasPinch) { tapStart = null; return; }
    if (tapStart) {
      const dt = performance.now() - tapStart.t;
      const moved = Math.hypot(p.x - tapStart.x, p.y - tapStart.y);
      if (dt < TAP_MAX_MS && moved < TAP_MAX_MOVE) handleTap(p);
    }
    tapStart = null;
  };
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  // iOS Safari: suprimir su zoom de página en gestos de 2 dedos sobre el canvas
  const onGesture = e => { if (e.cancelable) e.preventDefault(); };
  canvas.addEventListener('gesturestart', onGesture, { passive: false });
  canvas.addEventListener('gesturechange', onGesture, { passive: false });
  canvas.addEventListener('gestureend', onGesture, { passive: false });

  /** Devuelve el remoto más cercano a (x, y) en px CSS del canvas, o null. */
  function avatarAtScreen(x, y, opts = null) {
    const zoom = camera.getState().zoom || 2;
    const hitR = 26 + 22 * (zoom / 2);
    let best = null;
    for (const [userId, r] of remotes) {
      if (opts && opts.skipSeated && r.seat) continue; // sentado + tap al sofá: el sofá gana
      const ppos = remotePos(r, clock());
      if (ppos.x < -1 || ppos.y < -1) continue;
      const iso = tileCenter(ppos.x, ppos.y);
      const s = camera.worldToScreen(iso.x, iso.y + TILE_H * 0.42);
      const fy = s.y - 34 * (zoom / 2); // torso/cabeza
      const d = Math.hypot(x - s.x, y - fy);
      if (d < hitR && (!best || d < best.d)) best = { userId, name: r.name, role: r.role, d };
    }
    return best;
  }

  /** Proximidad Chebyshev (0.9.3; radio editable `interaction.radius` desde 0.9.5, en vivo).
      Solo micrófono y arcades: boletería y pared están exceptuados (0.9.5, se usan desde cualquier lado). */
  const interactRadius = () => {
    const v = Number(cfgSnapshot.interaction?.radius);
    return Number.isFinite(v) ? Math.max(0, Math.min(12, v)) : 2;
  };
  const selfTileLive = () => {
    const f = selfFeet();
    return { x: Math.round(f.tx), y: Math.round(f.ty) };
  };
  const nearTo = (cells, r = interactRadius()) => distToFootprint(selfTileLive(), cells) <= r;
  const notice = msg => { try { if (typeof onNotice === 'function') onNotice(msg); } catch { /* UI opcional */ } };

  // ── pick unificado de interactivos (0.10.0): acierta si el tile bajo el cursor
  // está en la huella, o si el píxel bajo el cursor es opaco en el sprite
  // (probando de adelante hacia atrás). Reemplaza los círculos hechos a mano.
  const alphaMaskCache = new WeakMap(); // canvas -> {w,h,data|null}
  const alphaAt = (canvas, ix, iy) => {
    let m = alphaMaskCache.get(canvas);
    if (!m || m.w !== canvas.width || m.h !== canvas.height) {
      m = { w: canvas.width, h: canvas.height, data: null };
      try {
        const img = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, m.w, m.h).data;
        const data = new Uint8Array(m.w * m.h);
        for (let i = 0; i < data.length; i++) data[i] = img[i * 4 + 3] > 0 ? 1 : 0;
        m.data = data;
      } catch { m.data = null; }
      alphaMaskCache.set(canvas, m);
    }
    if (!m.data) return true; // ilegible: el rect cuenta como opaco (fallback generoso)
    return m.data[iy * m.w + ix] === 1;
  };
  const pixelOpaque = (c, wpt) => {
    if (!c.spriteId) return false;
    const canvas = objectPool.getCanvas(c.spriteId);
    const def = objectPool.getDef(c.spriteId);
    if (!canvas || !def) return false;
    const r = decorSpriteRect(def, canvas, { x: c.x, y: c.y, layer: c.layer });
    if (!r) return false;
    const ix = Math.floor(wpt.x - r.x), iy = Math.floor(wpt.y - r.y);
    if (ix < 0 || iy < 0 || ix >= r.w || iy >= r.h) return false;
    return alphaAt(canvas, ix, iy);
  };
  // «más cerca de la cámara» = mayor x+y (etapa 5 lo generaliza a avatares)
  const pickKey = c => {
    let m = -Infinity;
    for (const cl of c.cells || []) m = Math.max(m, cl.x + cl.y);
    return m;
  };
  function pickDecorAt(p, kinds = ['booth', 'mic', 'arcade', 'seat']) {
    const cands = [];
    if (isStreet) {
      if (kinds.includes('booth') && world.boothTile) cands.push({ kind: 'booth', ...world.boothTile });
    } else {
      if (kinds.includes('mic') && world.micStandTile) cands.push({ kind: 'mic', ...world.micStandTile });
      if (kinds.includes('arcade')) for (const a of world.arcadeDecors || []) cands.push({ kind: 'arcade', ...a });
      if (kinds.includes('seat')) for (const s of world.seatDecors || []) cands.push({ kind: 'seat', ...s });
    }
    const live = cands.filter(c => c.cells && c.cells.length);
    if (!live.length) return null;
    const w = camera.screenToWorld(p.x, p.y);
    const fx = (w.x / (TILE_W / 2) + w.y / (TILE_H / 2)) / 2;
    const fy = (w.y / (TILE_H / 2) - w.x / (TILE_W / 2)) / 2;
    const tx = Math.floor(fx), ty = Math.floor(fy);
    const ordered = live.map((c, i) => ({ c, i }))
      .sort((a, b) => (pickKey(b.c) - pickKey(a.c)) || (a.i - b.i)).map(o => o.c);
    const tileHits = ordered.filter(c => c.cells.some(cl => cl.x === tx && cl.y === ty));
    const withTile = h => (h ? { ...h, tx, ty } : null); // la celda tocada viaja en el hit (seat.sit la envía)
    if (tileHits.length === 1) return withTile(tileHits[0]);
    if (tileHits.length > 1) {
      for (const c of tileHits) if (pixelOpaque(c, w)) return withTile(c);
      return withTile(tileHits[0]); // empate total: el de adelante
    }
    for (const c of ordered) if (pixelOpaque(c, w)) return withTile(c);
    return null;
  }
  const closestCellTo = (cells, from) => {
    let best = null, bestD = Infinity;
    for (const c of cells || []) {
      const d = Math.max(Math.abs(c.x - from.x), Math.abs(c.y - from.y));
      if (d < bestD) { best = c; bestD = d; }
    }
    return best;
  };

  function handleTap(p) {
    // 0.10.0: si el tap pega en un sofá, los sentados no lo bloquean (tocar la mitad
    // ocupada sienta en la libre; a un sentado se lo toca en la cabeza, fuera del sofá)
    const seatFirst = isStreet ? null : pickDecorAt(p, ['seat']);
    const tapped = avatarAtScreen(p.x, p.y, seatFirst ? { skipSeated: true } : null);
    if (tapped) {
      // tap sobre un avatar: app decide (moderación si sos mod; toast si no)
      if (typeof onAvatarTap === 'function') onAvatarTap({ ...tapped, x: p.x, y: p.y });
      return; // no camina
    }
    const w = camera.screenToWorld(p.x, p.y);
    const fx = (w.x / (TILE_W / 2) + w.y / (TILE_H / 2)) / 2;
    const fy = (w.y / (TILE_H / 2) - w.x / (TILE_W / 2)) / 2;
    const tx = Math.floor(fx), ty = Math.floor(fy);
    // boletería: tocar su huella o su sprite abre el canje
    if (isStreet) {
      const hit = pickDecorAt(p, ['booth']);
      if (hit) {
        // 0.9.5: exceptuada de proximidad — el canje abre estés donde estés
        const m = closestCellTo(hit.cells, selfTileLive()) || hit;
        addMarker(m.x, m.y);
        if (typeof onOpenRedeem === 'function') onOpenRedeem();
        return;
      }
    } else {
      // sillones (0.10.0): pick unificado; tocar el sofá camina y sienta, sin cercanía ni botón.
      const seatHit = seatFirst; // calculado arriba (cede avatares sentados)
      // micrófono del staff (venue) + arcades: pick unificado (huella o píxel opaco)
      const hit = pickDecorAt(p, ['mic', 'arcade']);
      if (hit && hit.kind === 'mic') {
        if (!nearTo(hit.cells)) { notice('Acercate al micrófono para usarlo 🎙️'); return; }
        const m = closestCellTo(hit.cells, selfTileLive()) || hit;
        addMarker(m.x, m.y);
        if (typeof onOpenMic === 'function') onOpenMic();
        return;
      }
      if (hit && hit.kind === 'arcade') {
        // sofá vs arcade (0.9.10 closest-wins, 0.10.0 con huellas): la celda tocada manda
        // si cae en una sola huella; si cae en ambas o en ninguna, gana el sprite más cercano.
        let seatWins = false;
        if (seatHit) {
          const inSeat = seatHit.cells.some(c => c.x === hit.tx && c.y === hit.ty);
          const inArcade = hit.cells.some(c => c.x === hit.tx && c.y === hit.ty);
          if (inSeat && !inArcade) seatWins = true;
          else if (!(inArcade && !inSeat)) {
            const ap = arcadeScreenOf(hit);
            const sp = spriteHitPt(seatHit);
            seatWins = !!(sp && Math.hypot(p.x - sp.x, p.y - sp.y) < Math.hypot(p.x - ap.x, p.y - ap.y));
          }
        }
        if (!seatWins) {
          if (!nearTo(hit.cells)) { notice('Acercate al arcade para jugar 🕹️'); return; }
          const m = closestCellTo(hit.cells, selfTileLive()) || hit;
          addMarker(m.x, m.y);
          if (typeof onOpenArcade === 'function') onOpenArcade(hit.url || '/games/arcade-demo.html');
          return;
        }
      }
      if (seatHit) {
        // celda tocada (si el pick fue por píxel fuera de la huella, la celda más cercana de ella)
        const touched = seatHit.cells.some(c => c.x === seatHit.tx && c.y === seatHit.ty)
          ? { x: seatHit.tx, y: seatHit.ty }
          : (closestCellTo(seatHit.cells, selfTileLive()) || seatHit);
        addMarker(touched.x, touched.y);
        if (selfSeat && seatHit.cells.some(c => c.x === selfSeat.x && c.y === selfSeat.y)) {
          if (typeof send === 'function') send('seat.stand', {}); // tap en tu sillón = pararse
          return;
        }
        if (typeof send === 'function') send('seat.sit', { x: touched.x, y: touched.y });
        return;
      }
      // La Pared: banda completa donde esté montada (oeste por defecto desde la etapa 12)
      const wt = wallTileOf();
      if (wt) {
        const wpt = camera.screenToWorld(p.x, p.y);
        if (inWallBand(wpt.x, wpt.y)) {
          // 0.9.5: exceptuada de proximidad — se escribe estés donde estés
          if (typeof onOpenWall === 'function') onOpenWall();
          return;
        }
      }
    }
    if (tx >= 0 && ty >= 0 && tx < world.cols && ty < world.rows) {
      addMarker(tx, ty);
      resetPan(); // caminar reanuda el seguimiento de cámara
      if (typeof send === 'function') send('move.goto', { x: tx, y: ty }); // el servidor valida y responde room.path
    }
  }

  // ── botones HUD ──
  const exitFallback = () => {
    try { sessionStorage.removeItem('vpp.session'); } catch { /* noop */ }
    try { localStorage.removeItem('vpp.profile'); } catch { /* noop */ }
    location.reload();
  };
  // 0.9.4: la app decide a dónde sale (salón → calle con entrada; calle → creador)
  if (els.exit) els.exit.onclick = () => { if (typeof onExit === 'function') onExit(); else exitFallback(); }; // asignación: idempotente entre mundos
  // ── asientos (0.10.0): sin escaneo ni cercanía; solo se avisa sentado/parado ──
  let lastSeatKey = '__init__';
  const emitSeatState = () => {
    const st = selfSeat ? { mode: 'stand', seat: { ...selfSeat } } : null;
    const key = st ? `stand:${st.seat.x},${st.seat.y}` : 'none';
    if (key === lastSeatKey) return;
    lastSeatKey = key;
    try { if (typeof onSeatState === 'function') onSeatState(st); } catch { /* UI opcional */ }
  };

  // ── dibujo del frame ──
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  // hash determinístico para fase de LEDs
  const ledHash = (i, j) => {
    let h = (i * 374761393 + j * 668265263) | 0;
    h = (h ^ (h >> 13)) | 0;
    h = Math.imul(h, 1274126177);
    return ((h ^ (h >> 16)) >>> 0) / 4294967295;
  };
  /* luces LED del salón: pared del fondo (norte) con grilla de dots estroboscópicos
     + tiras verticales de luces de colores corriendo (chase rainbow). Dinámico por frame. */
  const LED_HUES = [318, 187, 45, 96, 268, 0]; // magenta, cyan, ámbar, verde, violeta, rojo
  const drawVenueLights = t => {
    if (roomId !== 'venue') return;
    const p00 = isoCorner(0, 0), pC0 = isoCorner(world.cols, 0), p0R = isoCorner(0, world.rows);
    const burst = Math.pow(Math.max(0, Math.sin(t * 1.05 + 1.7)), 9); // ráfaga estroboscópica global cada ~6s
    ctx.save();
    // ── pared norte: grilla de dots LED ──
    const COLS = 26, ROWS = 6, DOT = 4.1;
    for (let i = 0; i < COLS; i++) {
      const u = 0.045 + ((i + 0.5) / COLS) * 0.91;
      const bx = p00.x + (pC0.x - p00.x) * u;
      const by = p00.y + (pC0.y - p00.y) * u;
      for (let j = 0; j < ROWS; j++) {
        const v = 0.17 + ((j + 0.5) / ROWS) * 0.66;
        const y = by - WALL_H + v * WALL_H;
        const h = ledHash(i * 3 + 11, j * 7 + 5);
        const hue = LED_HUES[(i * 7 + j * 5 + 3) % LED_HUES.length];
        let inten = Math.pow(0.5 + 0.5 * Math.sin(t * (2.1 + h * 2.6) + h * Math.PI * 2), 3.1);
        inten = Math.max(inten, burst * (h > 0.3 ? 1 : 0.22));
        const dotW = DOT;
        if (inten < 0.055) {
          ctx.fillStyle = '#1d1d34';
          ctx.fillRect(bx - dotW / 2, y - dotW / 2, dotW, dotW);
        } else {
          ctx.fillStyle = `hsla(${hue}, 100%, ${56 + burst * 22}%, ${0.3 + 0.7 * inten})`;
          ctx.fillRect(bx - dotW / 2, y - dotW / 2, dotW, dotW);
          if (inten > 0.62) { // halo sutil para los más brillantes
            ctx.globalAlpha = (inten - 0.62) * 0.6;
            ctx.fillStyle = `hsl(${hue}, 100%, 62%)`;
            ctx.fillRect(bx - dotW, y - dotW, dotW * 2, dotW * 2);
            ctx.globalAlpha = 1;
          }
        }
      }
    }
    // ── tiras verticales: 4 en el muro norte (los flancos), 2 en el oeste ──
    const strips = [
      { A: p00, B: pC0, u: 0.06 }, { A: p00, B: pC0, u: 0.21 },
      { A: p00, B: pC0, u: 0.79 }, { A: p00, B: pC0, u: 0.94 },
      { A: p00, B: p0R, u: 0.16 }, { A: p00, B: p0R, u: 0.78 },
    ];
    for (let sIdx = 0; sIdx < strips.length; sIdx++) {
      const { A, B, u } = strips[sIdx];
      const bx = A.x + (B.x - A.x) * u;
      const by = A.y + (B.y - A.y) * u;
      const yTop = by - WALL_H + 7, yBot = by - 5;
      const colH = yBot - yTop;
      // halo de la tira (cambia de color)
      ctx.globalAlpha = 0.15 + 0.12 * (0.5 + 0.5 * Math.sin(t * 2.6 + sIdx * 1.9)) + burst * 0.12;
      ctx.fillStyle = `hsl(${(t * 75 + sIdx * 125) % 360}, 95%, 55%)`;
      ctx.fillRect(bx - 5.5, yTop, 11, colH);
      ctx.globalAlpha = 1;
      // celdas (chase descendente)
      const cells = 9, ch = colH / cells - 3;
      for (let c = 0; c < cells; c++) {
        const cy = yTop + (c + 0.5) * (colH / cells);
        const hue = (t * 105 + c * 42 + sIdx * 96) % 360;
        let inten = Math.pow(0.5 + 0.5 * Math.sin(t * 4.6 - c * 0.58 + sIdx * 1.35), 2.4);
        inten = Math.max(inten, burst);
        ctx.fillStyle = `hsla(${hue}, 100%, ${54 + inten * 28}%, ${0.3 + 0.7 * inten})`;
        ctx.fillRect(bx - 3.8, cy - ch / 2, 7.6, ch);
      }
    }
    ctx.restore();
  };
  /* «Strobe» del piso (etapa 12): degradado circular arcoíris sobre los tiles pintados con
     «floor_strobe», latiendo con el audio (binario __vpp.audioEnergy: hay/no hay tema).
     En silencio queda un pulso ambiental lento. Se dibuja ANTES de las entidades. */
  const drawStrobeFloor = t => {
    const tiles = world.strobeTiles;
    if (!tiles || !tiles.length) return;
    const djOn = !!(window.__vpp && window.__vpp.audioEnergy);
    // ~120 BPM: doble beat por ciclo (2 Hz); en silencio, respiración lenta
    const beat = Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 4), 2.4);
    const idle = 0.5 + 0.5 * Math.sin(t * 0.7);
    const pulse = djOn ? beat : idle * 0.45;
    const alphaBase = djOn ? 0.38 + 0.6 * pulse : 0.16 + 0.22 * idle;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const s of tiles) {
      const c = tileCenter(s.x, s.y);
      const hue = ((t * 95 + s.h0 * 360) % 360 + 360) % 360;
      const r = (TILE_W / 2) * (0.3 + 0.85 * pulse * (djOn ? 1 : 0.7));
      // clip al rombo del tile para que el brillo no «sangre» al piso vecino
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(c.x, c.y - TILE_H / 2);
      ctx.lineTo(c.x + TILE_W / 2, c.y);
      ctx.lineTo(c.x, c.y + TILE_H / 2);
      ctx.lineTo(c.x - TILE_W / 2, c.y);
      ctx.closePath();
      ctx.clip();
      const g = ctx.createRadialGradient(c.x, c.y, 1, c.x, c.y, Math.max(2, r));
      g.addColorStop(0, `hsla(${hue}, 100%, ${62 + pulse * 14}%, ${alphaBase})`);
      g.addColorStop(0.45, `hsla(${(hue + 45) % 360}, 100%, 56%, ${alphaBase * 0.5})`);
      g.addColorStop(1, 'hsla(280, 90%, 50%, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(c.x - TILE_W / 2, c.y - TILE_H / 2, TILE_W, TILE_H);
      ctx.restore();
    }
    ctx.restore();
  };
  const drawMarkers = now => {
    for (let i = markers.length - 1; i >= 0; i--) {
      const m = markers[i];
      const age = (now - m.t0) / 650;
      if (age >= 1) { markers.splice(i, 1); continue; }
      const c = tileCenter(m.x, m.y);
      const grow = 0.35 + age * 0.75;
      ctx.save();
      ctx.globalAlpha = (1 - age) * 0.9;
      ctx.strokeStyle = '#22d3ee';
      ctx.shadowColor = '#22d3ee';
      ctx.shadowBlur = 10;
      ctx.lineWidth = 2;
      const tw = TILE_W * grow, th = TILE_H * grow;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y - th / 2);
      ctx.lineTo(c.x + tw / 2, c.y);
      ctx.lineTo(c.x, c.y + th / 2);
      ctx.lineTo(c.x - tw / 2, c.y);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  };

  const drawEntityAvatar = (px, py, sprite, label, labelVisible, phase, t, action, seated = false) => {
    if (!sprite) return;
    const bob = seated ? 0 : avatarBob(t, phase);
    const jumpBob = action === 'jump' && !seated ? -Math.abs(Math.sin(t * 5.4 + phase)) * 17 : 0;
    const dx = Math.round(px - sprite.width / 2);
    const dy = Math.round(py - sprite.height + bob + jumpBob);
    ctx.drawImage(sprite, dx, dy);
    if (action && ACTION_EMOJI[action]) {
      const bounce = 1 + 0.14 * Math.sin(t * 6 + phase);
      ctx.save();
      ctx.font = `${Math.round(22 * bounce)}px ui-rounded, Apple Color Emoji, system-ui`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(ACTION_EMOJI[action], px, dy - 4);
      ctx.restore();
    }
    if (!labelVisible || !label) return;
    ctx.save();
    ctx.font = '700 11px ui-rounded, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const ly = dy - 6;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(5,5,12,0.85)';
    ctx.strokeText(label, px, ly);
    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(label, px, ly);
    ctx.restore();
  };

  const drawEntities = t => {
    const self = selfFeet();
    const selfTile = { x: self.tx, y: self.ty };
    // recolectar entidades visibles y ordenar por y de pies (dolor isométrico)
    const list = [];
    if (isStreet) {
      // multitud NPC (deriva suave, determinística; sin etiquetas)
      for (const npc of crowd) {
        const p = crowdPos(npc, t);
        if (p.x < -0.5 || p.y < -0.5 || p.x >= world.cols + 0.5 || p.y >= world.rows + 0.5) continue;
        const iso = tileCenter(p.x, p.y);
        list.push({ kind: 'npc', fy: iso.y + TILE_H * 0.42, px: iso.x, py: iso.y + TILE_H * 0.42, tile: { x: p.x, y: p.y }, sprite: spriteFor(npc.avatar), phase: npc.phase });
      }
    }
    const selfAction = activeAction('self');
    const selfSprite = selfSeat
      ? (sitSpriteFor(session.avatar, selfSeat.dir) || avatarSprite())
      : (selfAction ? (actionSpriteFor(session.avatar, selfAction, t) || avatarSprite()) : avatarSprite());
    list.push({ kind: 'self', fy: self.y + (selfSeat ? 0.5 : 0), px: self.x, py: self.y, tile: { x: selfTile.x, y: selfTile.y }, label: (ROLL_BADGE(selfBadge) ? ROLL_BADGE(selfBadge) + ' ' : '') + (session.name || ''), sprite: selfSprite, phase: 0, action: selfAction, seated: !!selfSeat });
    for (const [userId, r] of remotes) {
      const p = remotePos(r, clock());
      if (p.x < -1 || p.y < -1 || p.x >= world.cols + 1 || p.y >= world.rows + 1) continue; // fuera de la sala: no se dibuja
      const iso = tileCenter(p.x, p.y);
      const remoteAction = activeAction(userId);
      const remoteSprite = r.seat
        ? (sitSpriteFor(r.avatar, r.seat.dir) || spriteFor(r.avatar))
        : (remoteAction ? (actionSpriteFor(r.avatar, remoteAction, t) || spriteFor(r.avatar)) : spriteFor(r.avatar));
      list.push({ kind: 'remote', userId, fy: iso.y + TILE_H * 0.42 + (r.seat ? 0.5 : 0), px: iso.x, py: iso.y + TILE_H * 0.42, label: (ROLL_BADGE(r.badge) ? ROLL_BADGE(r.badge) + ' ' : '') + r.name, sprite: remoteSprite, phase: phaseOf(userId), tile: p, action: remoteAction, seated: !!r.seat });
    }
    // objetos sorted (0.10.0): misma lista que los avatares (los front van aparte, al final)
    for (const dd of world.depthDecor || []) {
      if (dd.mode !== 'sorted') continue;
      if (dd.x1 < -1 || dd.y1 < -1 || dd.x0 > world.cols || dd.y0 > world.rows) continue; // fuera de sala
      list.push({ kind: 'decor', rect: dd, sprite: dd.canvas, x: dd.x, y: dd.y, w: dd.w, h: dd.h });
    }
    // orden: avatar-avatar por pies (como siempre); avatar-objeto y objeto-objeto por compareDepth/compareRects
    list.sort((a, b) => {
      const aD = a.kind === 'decor' ? 1 : 0, bD = b.kind === 'decor' ? 1 : 0;
      if (aD !== bD) {
        const c = aD ? compareDepth(b.tile, a.rect) : compareDepth(a.tile, b.rect);
        return aD ? -c : c; // 1 = el avatar va después (delante)
      }
      if (aD) return compareRects(a.rect, b.rect);
      return a.fy - b.fy;
    });
    const mode = nameLabelsMode();
    const radius = nameLabelsRadius();
    for (const e of list) {
      if (e.kind === 'decor') { // objeto sorted: sprite vivo ya tintado, misma posición del horneado
        if (e.sprite) ctx.drawImage(e.sprite, e.x, e.y, e.w, e.h);
        continue;
      }
      if (e.kind === 'npc') {
        const npcSprite = e.sprite;
        // multitud reactiva: suena el DJ → rebotan al ritmo y tiran notitas
        const reacting = reactCrowd() && (e.phase / (Math.PI * 2)) < REACT_CROWD_SHARE;
        if (npcSprite) {
          const bob = reacting ? avatarBob(t * 1.9, e.phase) * 1.7 + Math.abs(Math.sin(t * 2.6 + e.phase * 3)) * -2.2 : avatarBob(t, e.phase) * 0.6;
          ctx.save();
          ctx.globalAlpha = reacting ? 0.78 : 0.55;
          ctx.drawImage(npcSprite, Math.round(e.px - npcSprite.width / 2), Math.round(e.py - npcSprite.height + bob));
          ctx.restore();
        }
        if (reacting) {
          const pulse = (Math.sin(t * 2.1 + e.phase * 5) + 1) / 2;
          ctx.save();
          ctx.globalAlpha = 0.35 + pulse * 0.5;
          ctx.font = `${10 + pulse * 5}px ui-rounded, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillStyle = '#f0abfc';
          ctx.fillText('♪', e.px + 10, e.py - (npcSprite ? npcSprite.height : 34) - 6 - pulse * 4);
          ctx.restore();
        }
        continue;
      }
      let labelVisible = true;
      if (e.kind === 'remote') {
        if (mode === 'none') labelVisible = false;
        else if (mode === 'near') {
          const d = Math.hypot(e.tile.x - selfTile.x, e.tile.y - selfTile.y);
          labelVisible = d <= radius;
        }
      }
      drawEntityAvatar(e.px, e.py, e.sprite, e.label, labelVisible, e.phase, t, e.action || null, !!e.seated);
    }
    // objetos front (0.10.0): después de TODOS los avatares
    for (const dd of world.depthDecor || []) {
      if (dd.mode !== 'front') continue;
      if (dd.x1 < -1 || dd.y1 < -1 || dd.x0 > world.cols || dd.y0 > world.rows) continue;
      ctx.drawImage(dd.canvas, dd.x, dd.y, dd.w, dd.h);
    }
  };

  // burbuja de voz: redondeada, cola abajo, borde dorado si menciona
  const drawWorldBubbles = () => {
    if (!worldBubbles.length) return;
    const t = performance.now();
    for (let i = worldBubbles.length - 1; i >= 0; i--) {
      if (worldBubbles[i].until < t) worldBubbles.splice(i, 1);
    }
    if (!worldBubbles.length) return;
    const selfFeetPos = selfFeet();
    const targets = [];
    for (const b of worldBubbles) {
      if (!b.userId) targets.push({ b, px: selfFeetPos.x, py: selfFeetPos.y });
      else {
        const r = remotes.get(b.userId);
        if (!r) continue;
        const ppos = remotePos(r, clock());
        const iso = tileCenter(ppos.x, ppos.y);
        targets.push({ b, px: iso.x, py: iso.y + TILE_H * 0.42 });
      }
    }
    for (const { b, px, py } of targets) {
      const fade = Math.min(1, (b.until - t) / 600); // fundido final
      ctx.save();
      ctx.globalAlpha = Math.max(0, fade);
      if (b.emoji) {
        ctx.font = '30px ui-rounded, Apple Color Emoji, system-ui';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        const bounce = 1 + 0.12 * Math.sin(t / 140);
        ctx.translate(px, py - 78);
        ctx.scale(bounce, bounce);
        ctx.fillText(b.emoji, 0, 0);
        ctx.restore();
        continue;
      }
      const text = String(b.text || '').slice(0, 72);
      ctx.font = '600 11px ui-rounded, system-ui, sans-serif';
      // wrap por palabras: máximo 3 líneas; lo que no entra se elide con «…» (nunca se comprime el glifo)
      const MAX_W = 186, LINE_H = 14, MAX_LINES = 3;
      const words = text.split(' ');
      const lines = [];
      let cur = '';
      let idx = 0;
      while (idx < words.length) {
        const trial = cur ? `${cur} ${words[idx]}` : words[idx];
        if (!cur || ctx.measureText(trial).width <= MAX_W) { cur = trial; idx += 1; continue; }
        lines.push(cur); cur = '';
        if (lines.length === MAX_LINES) break;
      }
      if (lines.length < MAX_LINES && cur) lines.push(cur);
      const elided = idx < words.length || (lines.length === MAX_LINES && !!cur); // quedaron palabras fuera
      if (elided) {
        let last = lines[MAX_LINES - 1];
        while (last.length > 1 && ctx.measureText(`${last}…`).width > MAX_W) last = last.slice(0, -1);
        lines[MAX_LINES - 1] = `${last}…`;
      }
      const textW = Math.max(...lines.map(l => ctx.measureText(l).width));
      const w = Math.min(210, Math.max(46, textW + 18));
      const h = lines.length * LINE_H + 10;
      const bx = px - w / 2, by = py - 68 - h;
      ctx.fillStyle = 'rgba(16,16,28,0.92)';
      rr(ctx, bx, by, w, h, 8); ctx.fill();
      ctx.strokeStyle = b.mention ? '#fde047' : 'rgba(148,163,184,0.45)';
      ctx.lineWidth = b.mention ? 2 : 1.2;
      rr(ctx, bx, by, w, h, 8); ctx.stroke();
      // cola
      ctx.fillStyle = 'rgba(16,16,28,0.92)';
      ctx.beginPath();
      ctx.moveTo(px - 6, by + h - 0.5);
      ctx.lineTo(px + 6, by + h - 0.5);
      ctx.lineTo(px, by + h + 8);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#f1f5f9';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      lines.forEach((line, i) => ctx.fillText(line, px, by + 5 + LINE_H * i + LINE_H / 2));
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  };

  const frame = now => {
    raf = requestAnimationFrame(frame);
    if (document.hidden) { lastT = now; return; }
    const dt = Math.min(0.05, lastT ? (now - lastT) / 1000 : 0.016);
    lastT = now;

    // etapa 10 (presupuesto de foco/blur): ventana sin foco pero visible → 12 fps máx.
    // (document.hidden ya congela el render; la presencia/WS nunca se corta)
    const targetFps = document.hasFocus() ? (cfgSnapshot.performance?.targetFps ?? 60) : 12;
    fpsAcc += dt;
    if (targetFps < 60 && fpsAcc < 1 / targetFps - 0.004) return;
    fpsAcc = 0;

    // cámara: el foco sigue al avatar propio + paneo manual (el servidor define dónde
    // está; el paneo se resetea cuando el avatar se mueve)
    {
      const f = selfFeet();
      camera.setFocus(f.x + panOffset.x, f.y - 40 + panOffset.y);
    }
    // cámara: seguir + limitar
    camera.follow(dt, cfgLerp());
    camera.clamp(world.bounds, boundsMarginPx());

    const dpr = dprCap();
    camera.resetTransform(ctx, dpr);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    camera.apply(ctx, dpr);

    // fondo prerenderizado
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(world.bg, world.bounds.minX, world.bounds.minY, world.bounds.w, world.bounds.h);

    // neón dinámico (calle) + LEDs del salón (strobes y pared de dots)
    const t = now / 1000;
    drawVenueLights(t);
    drawWallMarquee(t);
    drawStrobeFloor(t);

    // Los floor viven DENTRO de bg (son planos: alfombras, marcas de piso) y por eso
    // quedan debajo de las luces/LED/strobes, que los bañan como al resto del piso.
    // Los sorted/front van en vivo dentro de drawEntities (ordenados / al frente).
    // marcadores de tap + entidades (remotos y propio, ordenados por profundidad)
    drawMarkers(now);
    drawEntities(t);
    drawWorldBubbles();
  };
  raf = requestAnimationFrame(frame);

  // reconstruye la sala desde cero (rooms.updated o cambio estructural de config):
  // layout + pool vienen siempre frescos del servidor (Storage), el bg se re-hornea
  async function rebuildWorld() {
    const rebuilt = await loadRoom(roomId);
    Object.assign(cfgSnapshot, rebuilt.cfg); // números de cámara/perf se leen en vivo
    world.bounds = rebuilt.bounds;
    world.cols = rebuilt.cols;
    world.rows = rebuilt.rows;
    world.grid = rebuilt.grid;
    world.tileMap = rebuilt.tileMap;
    world.bg = rebuilt.bg;
    world.depthDecor = rebuilt.depthDecor;
    world.bgScale = rebuilt.bgScale;
    world.roomName = rebuilt.roomName;
    world.theme = rebuilt.theme;
    world.cfg = rebuilt.cfg;
    world.getSpawn = rebuilt.getSpawn;
    world.getTile = rebuilt.getTile;
    world.isWalkable = rebuilt.isWalkable;
    world.tileSprite = rebuilt.tileSprite;
    world.micStandTile = rebuilt.micStandTile;
    world.strobeTiles = rebuilt.strobeTiles;
    world.wallTile = rebuilt.wallTile;
    world.wallLed = rebuilt.wallLed; // LED sigue en vivo tras guardar el pool en el editor de objetos
    world.arcadeTile = rebuilt.arcadeTile;
    world.arcadeUrl = rebuilt.arcadeUrl;
    world.arcadeDecors = rebuilt.arcadeDecors;
    world.seats = rebuilt.seats;
    world.seatDecors = rebuilt.seatDecors;
    // si el avatar quedó fuera de la nueva grilla, reaparece en el spawn
    // (el servidor también reconcilia y difunde room.path — esto es la red de seguridad visual)
    if (!selfPath) {
      const sp = world.getSpawn();
      selfPos.x = sp.x; selfPos.y = sp.y;
      camera.setFocus(avatarPosLike(selfPos).x, avatarPosLike(selfPos).y - 40);
      camera.snapToFocus();
    } else {
      const f = selfFeet();
      camera.setFocus(f.x, f.y - 40);
      camera.snapToFocus();
    }
    // marcadores fuera de la nueva grilla no sirven
    for (let i = markers.length - 1; i >= 0; i--) {
      if (markers[i].x >= world.cols || markers[i].y >= world.rows) markers.splice(i, 1);
    }
    resize();
    updateChip();
    window.dispatchEvent(new CustomEvent('vpp:world-rebuilt', { detail: { roomId } }));
  }

  // refresco de config en vivo (config.updated)
  async function applyConfigUpdate() {
    try {
      const fresh = await fetch(window.vppApi('/api/config')).then(r => r.json());
      const structPaths = ['rooms.street.grid.cols', 'rooms.street.grid.rows', 'rooms.venue.grid.cols', 'rooms.venue.grid.rows'];
      const pick = (c, p) => p.split('.').reduce((a, k) => a?.[k], c);
      const structuralChanged = structPaths.some(p => pick(fresh, p) !== pick(cfgSnapshot, p));
      // los números de cámara/rendimiento se leen en vivo de cfgSnapshot
      Object.assign(cfgSnapshot, fresh);
      if (structuralChanged) await rebuildWorld();
    } catch (e) {
      console.warn('[game] applyConfigUpdate falló:', e.message);
    }
  }

  // etapa 9 (live-apply): la sala o el pool se guardaron en el editor → reconstruir YA.
  // El servidor manda { roomId } (layout) o { roomId: null, pool: true } (pool entero);
  // en ambos casos se refresca todo — es una operación rara y barata.
  // etapa 16: las caritas se guardaron en el editor de avatares → re-bajar characters.json
  // y vaciar los sprites horneados; el próximo frame re-hornea con los datos frescos.
  async function applyCharactersUpdate() {
    try {
      const fresh = await fetch(window.vppApi('/assets/characters.json') + '?t=' + Date.now()).then(r => (r.ok ? r.json() : null));
      if (!fresh) return;
      charactersDoc = fresh;
      spriteCache.clear();
      invalidateCharactersCache();
    } catch (e) {
      console.warn('[game] applyCharactersUpdate falló:', e.message);
    }
  }

  async function applyRoomsUpdate() {
    try {
      await rebuildWorld();
      window.dispatchEvent(new CustomEvent('vpp:rooms-updated', { detail: { roomId } }));
    } catch (e) {
      console.warn('[game] applyRoomsUpdate falló:', e.message);
    }
  }

  // ── mensajes del mundo → estado ──
  function handleMessage(msg) {
    const { t, d } = msg || {};
    if (!d) return true;
    if (t === 'room.state') {
      remotes.clear();
      const members = Array.isArray(d.members) ? d.members : [];
      for (const m of members) {
        if (!m || !m.userId) continue;
        if (m.userId === selfId) {
          if (m.path) selfPath = normalizeMv(m.path);
          if (m.tile) { selfPos.x = m.tile.x; selfPos.y = m.tile.y; }
          selfSeat = cleanSeat(m.seat);
          if (selfSeat) { selfPath = null; selfPos.x = selfSeat.x; selfPos.y = selfSeat.y; }
          emitSeatState();
          continue;
        }
        remotes.set(m.userId, remoteFromMember(m));
      }
      updateChip();
      return true;
    }
    if (t === 'room.path') {
      const mv = normalizeMv({ origin: d.pathOrigin, tiles: d.tiles, pathStart: d.pathStart, tileMs: d.tileMs });
      if (!mv) return true;
      if (d.userId === selfId) {
        selfPath = mv;
        selfPos.x = mv.origin.x; selfPos.y = mv.origin.y;
        resetPan(); // moverse reanuda el seguimiento de cámara
      } else {
        const r = remotes.get(d.userId);
        if (r) { r.path = mv; r.tile = { x: mv.origin.x, y: mv.origin.y }; }
      }
      if (d.seat !== undefined) { // el servidor manda seat:{...} al sentarse y null al levantarse / caminar
        if (d.userId === selfId) { selfSeat = cleanSeat(d.seat); emitSeatState(); }
        else { const r = remotes.get(d.userId); if (r) r.seat = cleanSeat(d.seat); }
      }
      return true;
    }
    if (t === 'user.joined') {
      const u = d.user;
      if (u && u.userId && u.userId !== selfId) {
        remotes.set(u.userId, remoteFromMember(u));
        updateChip();
      }
      return true;
    }
    if (t === 'user.left') {
      if (d.userId) {
        remotes.delete(d.userId);
        updateChip();
      }
      return true;
    }
    if (t === 'chat.message') {
      const ttl = chatTtlMs();
      const isSelf = d.userId === selfId;
      const text = String(d.text || '').slice(0, 72);
      // mención para mí (aunque no me haya llegado por rango — el servidor decide eso)
      const mention = Array.isArray(d.mentions) && !!selfId && d.mentions.includes(selfId);
      pushBubble(isSelf ? null : d.userId, { text, mention }, ttl);
      return true;
    }
    if (t === 'room.action') {
      const action = (d.action === 'dance' || d.action === 'wave' || d.action === 'jump') ? d.action : null;
      if (!action || !d.userId) return true;
      const key = d.userId === selfId ? 'self' : d.userId;
      const active = d.active !== false; // etapa 14: el servidor manda toggles (active true/false)
      if (!active) {
        const cur = actionState.get(key);
        if (!cur || cur.action === action) actionState.delete(key);
        return true;
      }
      // una acción a la vez por avatar (reemplazar cancela la anterior)
      for (const k of actionState.keys()) { if (k === key) actionState.delete(k); }
      actionState.set(key, { action, until: Number.POSITIVE_INFINITY });
      return true;
    }
    if (t === 'bubble.show') {
      const isSelf = d.userId === selfId;
      pushBubble(isSelf ? null : d.userId, { emoji: String(d.emoji || '').slice(0, 8) }, 2600);
      return true;
    }
    if (t === 'wall.message') {
      const text = String(d.text || '').slice(0, 80);
      if (!text) return true;
      const id = Number(d.id) || 0;
      if (id && wallMessages.some(m => m.id === id)) return true;
      wallMessages.push({ id, text, by: String(d.by || '').slice(0, 24) });
      if (wallMessages.length > WALL_MAX) wallMessages = wallMessages.slice(-WALL_MAX);
      return true;
    }
    if (t === 'wall.state') {
      const arr = Array.isArray(d.messages) ? d.messages : [];
      wallMessages = arr
        .map(m => ({ id: Number(m?.id) || 0, text: String(m?.text || '').slice(0, 80), by: String(m?.by || '').slice(0, 24) }))
        .filter(m => m.text)
        .slice(-WALL_MAX);
      return true;
    }
    return false;
  }

  engine = {
    roomId,
    world,
    get boothTile() { return isStreet ? boothTileOf() : null; },
    get micStandTile() { return micStandTileOf(); }, // getter: sigue al editor tras live-apply (null en la calle)
    micStandScreen: () => (micStandTileOf() ? micStandScreen() : null), // diagnóstico/e2e (CSS px del canvas)
    get wallTile() { return wallTileOf(); },
    get arcadeTile() { return arcadeTileOf(); },
    arcadeScreen: () => (arcadeTileOf() ? arcadeScreen() : null),
    arcadeDecors: () => arcadeDecorsOf(), // [{x,y,url,spriteId}] — e2e/diagnóstico
    arcadeScreenAt: (x, y) => { // resuelve el spriteId del decor (spriteHitPt lo exige desde el pick-alfa)
      const a = arcadeDecorsOf().find(d => d.x === x && d.y === y) || arcadeTileOf();
      return a ? arcadeScreenOf(a) : null;
    },
    seatScreenAt: (x, y) => seatScreenOf({ x, y }), // tap-to-sit 0.9.10 — e2e/diagnóstico
    pickAtScreen: (x, y) => { // pick unificado 0.10.0 — e2e/diagnóstico
      const h = pickDecorAt({ x, y });
      return h ? { kind: h.kind, x: h.x, y: h.y, spriteId: h.spriteId || null } : null;
    },
    tileScreenAt: (x, y) => { const iso = tileCenter(x, y); return camera.worldToScreen(iso.x, iso.y); },
    tileAtScreen: (x, y) => {
      const wp = camera.screenToWorld(x, y);
      const fx = (wp.x / (TILE_W / 2) + wp.y / (TILE_H / 2)) / 2;
      const fy = (wp.y / (TILE_H / 2) - wp.x / (TILE_W / 2)) / 2;
      return { x: Math.floor(fx), y: Math.floor(fy) };
    },
    wallDebug: () => ({
      count: wallMessages.length,
      text: marqueeText(),
      // punto de la banda del muro donde vive el LED (mid, ~55% de alto) en CSS px del canvas — e2e/diagnóstico
      screen: (() => {
        const t = wallTileOf();
        if (t && t.x === 0 && t.y !== 0) {
          const m = isoCorner(0, world.rows / 2);
          return camera.worldToScreen(m.x, m.y - WALL_H * 0.55);
        }
        return camera.worldToScreen(world.cols * (TILE_W / 4), world.cols * (TILE_H / 4) - WALL_H * 0.6);
      })(),
    }),
    getActions: () => {
      // diagnóstico/e2e: acciones activas ahora ([{ key: 'self'|userId, action }])
      const out = [];
      for (const [k, a] of actionState) {
        if (a.until > performance.now()) out.push({ key: k, action: a.action });
      }
      return out;
    },
    avatarAtScreen,
    getRole: () => session.role || 'guest',
    crowdCount: crowd.length,
    remoteScreens: () => {
      // diagnóstico/e2e: posición en pantalla de cada remoto (torso), mismo cálculo que avatarAtScreen
      const out = [];
      const zoom = camera.getState().zoom || 2;
      for (const [userId, r] of remotes) {
        const ppos = remotePos(r, clock());
        if (ppos.x < -1 || ppos.y < -1) continue;
        const iso = tileCenter(ppos.x, ppos.y);
        const s = camera.worldToScreen(iso.x, iso.y + TILE_H * 0.42);
        out.push({ userId, name: r.name, role: r.role, x: s.x, y: s.y - 34 * (zoom / 2) });
      }
      return out;
    },
    surfaceScreenRect: () => {
      // etapa 12 (fix «TV 3× alto del muro»): la pantalla es SIEMPRE 16:9, apoyada en el
      // piso del muro y puede medir hasta 3× su altura (sobresale por encima). El tamaño se
      // configura con scalePct (10–100 % de esos 3×); 100 = gigante.
      if (isStreet) return null;
      const s = cfgSnapshot.rooms?.venue?.screen;
      if (!s || !s.enabled || !s.youtubeId) return null;
      const grid = cfgSnapshot.rooms?.venue?.grid || {};
      const wallUnits = Math.max(1, Number(grid.wallHeightUnits) || 8);
      const unitPx = WALL_H / wallUnits; // la pared mide WALL_H px ≈ wallHeightUnits unidades
      const distTile = Math.hypot(TILE_W / 2, TILE_H / 2); // px por tile sobre el muro (≈35.77)
      const K = (distTile * 9 / 16) / unitPx;              // tiles ↔ unidades de alto a 16:9 exacto
      const cols = world.cols;
      const maxHUnits = 3 * wallUnits;
      const scale = clamp(Number(s.scalePct ?? 100), 10, 100) / 100;
      let hUnits = Math.max(0.5, maxHUnits * scale);
      let wTiles = hUnits / K;                  // ancho a 16:9 exacto
      if (wTiles > cols) { wTiles = cols; hUnits = wTiles * K; } // entra en la pared norte
      const off = clamp(Number(s.offsetTiles) || 0, 0, Math.max(0, cols - wTiles));
      const a = isoCorner(off, 0), b = isoCorner(off + wTiles, 0);
      const baseA = camera.worldToScreen(a.x, a.y);
      const baseB = camera.worldToScreen(b.x, b.y);
      const topA = camera.worldToScreen(a.x, a.y - hUnits * unitPx);
      const w = Math.hypot(baseB.x - baseA.x, baseB.y - baseA.y);
      const h = Math.abs(baseA.y - topA.y);
      return { a: baseA, b: baseB, w, h };
    },
    getBoothScreen: () => (isStreet && boothTileOf() ? spriteHitPt(boothTileOf()) : null),
    camera,
    markers,
    remotes,
    getZoom: () => camera.getState().zoom,
    getCols: () => world.cols,
    getRows: () => world.rows,
    getCenter: () => ({ ...camera.getState().center }),
    markersCount: () => markers.length,
    getSelfTile: () => selfFeet().tx !== undefined ? { x: selfFeet().tx, y: selfFeet().ty } : null,
    getRemoteCount: () => remotes.size,
    getRemoteList: () => [...remotes.entries()].map(([userId, r]) => {
      const p = remotePos(r, clock());
      return { userId, name: r.name, avatar: r.avatar, x: p.x, y: p.y };
    }),
    handleMessage,
    applyRoomsUpdate,
    applyCharactersUpdate,
    applyConfigUpdate,
    // handle de depuración/tests: caminar a un tile (los e2e lo usan para acercarse
    // a los interactivos antes de tocarlos — proximidad 0.9.3)
    debugWalkTo: (x, y) => { if (typeof send === 'function') send('move.goto', { x, y }); },
    // handle de depuración/tests: desplazamiento actual del paneo (0,0 = siguiendo al avatar)
    debugPan: () => ({ ...panOffset }),
    debugRadius: () => interactRadius(), // tests: radio de proximidad efectivo
    // handle de depuración/tests: sentar/levantarse y estado del asiento (no mueve UI)
    seatDebug: {
      sit: (x, y) => { if (typeof send === 'function') send('seat.sit', { x, y }); },
      stand: () => { if (typeof send === 'function') send('seat.stand', {}); },
      getSeat: () => (selfSeat ? { ...selfSeat } : null),
      seats: () => (world.seats || []).map(s => ({ ...s })),
    },
    dispose: () => disposeWorld(),
  };
  window.__vpp = window.__vpp || {};
  window.__vpp.engine = engine;
  emitSeatState(); // estado inicial del botón (oculto hasta sentarse)

  return () => disposeWorld();

  function disposeWorld() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerUp);
    canvas.removeEventListener('gesturestart', onGesture);
    canvas.removeEventListener('gesturechange', onGesture);
    canvas.removeEventListener('gestureend', onGesture);
    if (window.__vpp?.engine === engine) delete window.__vpp.engine;
    engine = null;
  }
}

export function exitGame() { moduleExitGame(); }

function moduleExitGame() {
  if (engine?.dispose) engine.dispose();
}
