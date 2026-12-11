/* World builder (v2, etapa 2): salas desde config.json (grilla = fuente de verdad)
   + layout en rooms/<id>.json (tiles/decor/tema). Prerenderiza TODO lo estático
   a un offscreen y expone bounds + spawn + walkable para el engine.
   Si la grilla se achica, lo que queda fuera del rango se ignora (no se borra). */
'use strict';

import { TILE_W, TILE_H, WALL_H, isoCorner, tileCenter } from './camera.js';
import { objectPool } from './pool.js';
import { footprintCells, footprintCentroid, blocksCell, seatUnits } from './footprint.js';
import { resolveDepth } from './depth.js';

const DEFAULT_GRID = { cols: 18, rows: 12, tileWidth: 64, tileHeight: 32, wallUnitPx: 32, wallHeightUnits: 8 };
const BG_SCALE = 2; // hornear a 2x para nitidez hasta zoom 2

const hash2 = (x, y) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >> 13)) * 1274126177 | 0;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
};

function diamond(ctx, cx, cy, tw, th) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - th / 2);
  ctx.lineTo(cx + tw / 2, cy);
  ctx.lineTo(cx, cy + th / 2);
  ctx.lineTo(cx - tw / 2, cy);
  ctx.closePath();
}

// ── pintores de piso ───────────────────────────────────
const FLOOR = {
  floor_asphalt(ctx, cx, cy, tx, ty, theme) {
    const base = theme.floorColor || '#17171f';
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.fillStyle = base;
    ctx.fill();
    // manchas de asfalto
    for (let i = 0; i < 5; i++) {
      const rx = cx + (hash2(tx * 13 + i, ty * 7 + 3) - 0.5) * TILE_W * 0.72;
      const ry = cy + (hash2(tx * 7 + 11, ty * 17 + i) - 0.5) * TILE_H * 0.72;
      ctx.globalAlpha = 0.25 + hash2(tx + i, ty - i) * 0.3;
      ctx.fillStyle = hash2(tx * 3 + i, ty * 5) > 0.5 ? '#0e0e14' : '#22222e';
      ctx.beginPath();
      ctx.ellipse(rx, ry, 2 + hash2(tx + i * 2, ty) * 3.5, 1.2 + hash2(tx, ty + i) * 1.6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.strokeStyle = 'rgba(148,163,184,0.07)';
    ctx.lineWidth = 1;
    ctx.stroke();
  },
  floor_neon(ctx, cx, cy, tx, ty, theme) {
    const base = theme.floorColor || '#15151f';
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    const g = ctx.createLinearGradient(cx, cy - TILE_H / 2, cx, cy + TILE_H / 2);
    g.addColorStop(0, base);
    g.addColorStop(1, '#12121c');
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.fillStyle = g;
    ctx.fill();
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.strokeStyle = hash2(tx, ty) > 0.5 ? 'rgba(34,211,238,0.5)' : 'rgba(244,114,182,0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  },
  floor_checkers(ctx, cx, cy, tx, ty) {
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.fillStyle = '#111827';
    ctx.fill();
    const cols = ['#f0abfc', '#22d3ee', '#a78bfa', '#f472b6'];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const c = cols[(i * 7 + j * 13 + Math.floor(hash2(tx, ty) * 10)) % 4];
      const u = (i + 0.5) / 4 - 0.5, w = (j + 0.5) / 4 - 0.5;
      ctx.globalAlpha = 0.3 + 0.5 * hash2(tx * 4 + i, ty * 4 + j);
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.ellipse(cx + (u - w) * TILE_W * 0.82, cy + (u + w) * TILE_H * 0.82, TILE_W / 4 * 0.4, TILE_H / 4 * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.strokeStyle = 'rgba(244,114,182,0.5)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  },
  // «Strobe» — base horneada: losa oscura con aro tenso; el PULSO de color se dibuja por
  // frame en game.js (degradado circular arcoíris reactivo al audio).
  floor_strobe(ctx, cx, cy, tx, ty) {
    const v = hash2(tx, ty);
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.fillStyle = `hsl(258 30% ${7 + v * 4}%)`;
    ctx.fill();
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.strokeStyle = 'rgba(167,139,250,0.35)';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, TILE_H / TILE_W); // elipse para que el aro se vea «círculo» en iso
    for (const k of [0.32, 0.52, 0.72]) {
      ctx.beginPath();
      ctx.arc(0, 0, (TILE_W / 2) * k, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(196,181,253,${0.16 + 0.12 * (1 - k)})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.restore();
  },
  floor_dark(ctx, cx, cy, tx, ty) {
    const v = hash2(tx, ty);
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.fillStyle = `hsl(240 22% ${6 + v * 4}%)`;
    ctx.fill();
    diamond(ctx, cx, cy, TILE_W, TILE_H);
    ctx.strokeStyle = 'rgba(148,163,184,0.09)';
    ctx.lineWidth = 1;
    ctx.stroke();
  },
};

// ── bounds isométricos de la sala ──────────────────────
export function roomBounds(cols, rows) {
  const p00 = isoCorner(0, 0), pC0 = isoCorner(cols, 0), p0R = isoCorner(0, rows), pCR = isoCorner(cols, rows);
  const minX = Math.min(p00.x, p0R.x) - 46, maxX = Math.max(pC0.x, pCR.x) + 46;
  const minY = -WALL_H - 30, maxY = Math.max(pCR.y, p0R.y, pC0.y) + 30;
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function buildTiles(layout, grid) {
  const map = new Map();
  const { cols, rows } = grid;
  // tiles explícitos del layout (p. ej. pista de baile) — fuera de la grilla se ignoran
  for (const t of layout.tiles || []) {
    if (!Number.isInteger(t.x) || !Number.isInteger(t.y)) continue;
    if (t.x < 0 || t.y < 0 || t.x >= cols || t.y >= rows) continue;
    map.set(t.x + ',' + t.y, { spriteId: t.spriteId || 'floor_neon', walkable: t.walkable !== false });
  }
  return map;
}

function tileDefault(theme) {
  return theme.floorSprite || 'floor_neon';
}

// ── paredes / fachadas (procedurales) ──────────────────
function drawWallsVenue(ctx, theme, cols, rows) {
  const p00 = isoCorner(0, 0);
  const pC0 = isoCorner(cols, 0);
  const p0R = isoCorner(0, rows);
  const wall = theme.wallColor || '#171731';

  // muro norte (borde y=0, va de p00 a pC0)
  ctx.beginPath();
  ctx.moveTo(p00.x, p00.y - WALL_H);
  ctx.lineTo(pC0.x, pC0.y - WALL_H);
  ctx.lineTo(pC0.x, pC0.y);
  ctx.lineTo(p00.x, p00.y);
  ctx.closePath();
  ctx.fillStyle = wall;
  ctx.fill();

  // muro oeste (borde x=0, va de p00 a p0R)
  ctx.beginPath();
  ctx.moveTo(p00.x, p00.y - WALL_H);
  ctx.lineTo(p0R.x, p0R.y - WALL_H);
  ctx.lineTo(p0R.x, p0R.y);
  ctx.lineTo(p00.x, p00.y);
  ctx.closePath();
  const grad = ctx.createLinearGradient(p00.x, p00.y - WALL_H, p00.x, p00.y);
  grad.addColorStop(0, '#12122a');
  grad.addColorStop(1, '#0a0a18');
  ctx.fillStyle = grad;
  ctx.fill();

  // paneles verticales
  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = 'rgba(148,163,184,0.10)';
  ctx.lineWidth = 1;
  for (let x = 1; x < cols; x += 2) {
    const a = isoCorner(x, 0), b = isoCorner(x, 0);
    ctx.beginPath(); ctx.moveTo(a.x, a.y - WALL_H); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  for (let y = 1; y < rows; y += 2) {
    const a = isoCorner(0, y);
    ctx.beginPath(); ctx.moveTo(a.x, a.y - WALL_H); ctx.lineTo(a.x, a.y); ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // zócalo neón
  const neonLine = (from, to, color) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  };
  neonLine({ x: p00.x, y: p00.y - 2 }, { x: pC0.x, y: pC0.y - 2 }, 'rgba(244,114,182,0.9)');
  neonLine({ x: p00.x, y: p00.y - 2 }, { x: p0R.x, y: p0R.y - 2 }, 'rgba(34,211,238,0.9)');

  // borde superior del muro (techado): línea fina que recorta la silueta contra el cielo
  const topLine = (from, to) => {
    ctx.save();
    ctx.strokeStyle = 'rgba(167,139,250,0.4)';
    ctx.shadowColor = 'rgba(167,139,250,0.55)';
    ctx.shadowBlur = 8;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y - WALL_H);
    ctx.lineTo(to.x, to.y - WALL_H);
    ctx.stroke();
    ctx.restore();
  };
  topLine(p00, pC0);
  topLine(p00, p0R);
}

function drawFacadeStreet(ctx, theme, cols, rows) {
  const p00 = isoCorner(0, 0);
  const pC0 = isoCorner(cols, 0);
  const facadeH = WALL_H + 26;
  const wall = theme.wallColor || '#101020';

  // bloque del edificio: silueta más alta con"dientes" de azotea
  ctx.beginPath();
  ctx.moveTo(p00.x - 30, p00.y);
  ctx.lineTo(pC0.x + 30, pC0.y);
  ctx.lineTo(pC0.x + 30, pC0.y - facadeH);
  ctx.lineTo(p00.x - 30, p00.y - facadeH);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, p00.y - facadeH, 0, p00.y);
  grad.addColorStop(0, '#16162c');
  grad.addColorStop(0.55, wall);
  grad.addColorStop(1, '#0a0a16');
  ctx.fillStyle = grad;
  ctx.fill();

  // ventanas apagadas (rejilla)
  const rowsW = 2, colsW = 4;
  for (let r = 0; r < rowsW; r++) {
    for (let c = 0; c < colsW; c++) {
      const t = (c + 0.5) / colsW;
      const wx = p00.x + (pC0.x - p00.x) * t;
      const wy = p00.y + (pC0.y - p00.y) * t;
      const yTop = wy - facadeH + 26 + r * 52;
      ctx.fillStyle = hash2(c * 7 + r, r * 3 + c) > 0.72 ? 'rgba(251,191,36,0.28)' : 'rgba(10,10,22,0.85)';
      ctx.fillRect(wx - 13, yTop, 26, 20);
      ctx.strokeStyle = 'rgba(148,163,184,0.14)';
      ctx.strokeRect(wx - 13, yTop, 26, 20);
    }
  }

  // puerta (centro del edificio): marco + glow interior
  const doorT = 0.5;
  const dx = p00.x + (pC0.x - p00.x) * doorT;
  const dy = p00.y + (pC0.y - p00.y) * doorT;
  ctx.fillStyle = '#05050c';
  ctx.fillRect(dx - 26, dy - 64, 52, 64);
  const doorGlow = ctx.createLinearGradient(0, dy - 64, 0, dy);
  doorGlow.addColorStop(0, 'rgba(34,211,238,0.55)');
  doorGlow.addColorStop(1, 'rgba(232,121,249,0.28)');
  ctx.fillStyle = doorGlow;
  ctx.fillRect(dx - 20, dy - 58, 40, 58);
  ctx.strokeStyle = 'rgba(34,211,238,0.6)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(dx - 26, dy - 64, 52, 64);

  // antena + luz roja de azotea
  const ax = p00.x + (pC0.x - p00.x) * 0.78;
  const ay = p00.y + (pC0.y - p00.y) * 0.78 - facadeH;
  ctx.strokeStyle = '#23233c';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax, ay - 26); ctx.stroke();
  ctx.fillStyle = '#ef4444';
  ctx.shadowColor = '#ef4444';
  ctx.shadowBlur = 10;
  ctx.beginPath(); ctx.arc(ax, ay - 28, 3.2, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
}

// ── prerender ──────────────────────────────────────────
// ── brillo de objeto (0.9.7 + ajustes 0.9.9) ────────────────
// Resplandor estático horneado bajo el sprite del decor cuyo objeto del pool
// trae glow === true. Ajustes opcionales (checkbox + sliders en objetos.html):
// glowColor (#hex), glowSpread (0.5..2.5 × tamaño), glowIntensity (0..1 alfa),
// glowSoft (0..1 difuminado), glowLift (-1..1 alto del centro × medio alto).
// Sprites radiales cacheados por color+difuminado; todo vive en el fondo
// prerenderizado: costo cero en runtime.
const GLOW_DEFAULTS = { color: '#fff3d0', spread: 1.1, intensity: 0.5, soft: 1, lift: 0 };
const glowSpriteCache = new Map(); // "r,g,b|soft" -> canvas
const hexToRgb = hex => {
  const m = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map(ch => ch + ch).join('') : m[1];
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
};
const getGlowSprite = (color, soft) => {
  const rgb = hexToRgb(color) || hexToRgb(GLOW_DEFAULTS.color);
  const s = Math.min(1, Math.max(0, Number(soft)));
  const key = `${rgb.r},${rgb.g},${rgb.b}|${Number.isFinite(s) ? Math.round(s * 20) / 20 : 1}`;
  let c = glowSpriteCache.get(key);
  if (c) return c;
  if (glowSpriteCache.size > 32) glowSpriteCache.clear();
  const S = 128;
  c = document.createElement('canvas');
  c.width = S; c.height = S;
  const g = c.getContext('2d');
  const ss = Number.isFinite(s) ? s : 1;
  const core = 0.75 * (1 - ss); // fracción del radio a alfa pleno (soft=1: todo difuso)
  const A = 0.55 + 0.35 * (1 - ss);
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},${A.toFixed(3)})`);
  if (core > 0.01) grad.addColorStop(core, `rgba(${rgb.r},${rgb.g},${rgb.b},${A.toFixed(3)})`);
  grad.addColorStop((core + 1) / 2, `rgba(${rgb.r},${rgb.g},${rgb.b},${(A * 0.4).toFixed(3)})`);
  grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  glowSpriteCache.set(key, c);
  return c;
};
const clampNum = (v, lo, hi, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};
/** Rectángulo en mundo donde se dibuja el sprite de la colocación (FUENTE UNICA:
 *  el horneado y el pick de interacción usan ESTA función). null si un muro no
 *  está sobre un muro (no se dibuja). `sprite`: canvas horneado (sus dims mandan). */
export function decorSpriteRect(def, sprite, d) {
  if (!def || !sprite || !d) return null;
  const layer = d.layer || def.layer || 'above_floor';
  const w = sprite.width, h = sprite.height;
  if (layer === 'wall') {
    let o = null;
    if (d.y === 0) o = isoCorner(d.x, 0);
    else if (d.x === 0) o = isoCorner(0, d.y);
    if (!o) return null;
    return { x: o.x - w / 2, y: o.y - WALL_H + 4, w, h };
  }
  const c = footprintCentroid(def, d);
  const o = tileCenter(c.cx, c.cy);
  if (layer === 'ceiling') return { x: o.x - w / 2, y: o.y - 46 - h, w, h };
  return { x: o.x - w / 2, y: o.y + TILE_H * 0.42 - h, w, h };
}
// halo de brillo (0.10.0: función propia — se hornea en bg aunque el sprite vaya en vivo)
const drawDecorHalo = (ctx, canvas, dx, dy, def) => {
  if (!def || def.glow !== true) return;
  const spread = clampNum(def.glowSpread, 0.5, 2.5, GLOW_DEFAULTS.spread);
  const alpha = clampNum(def.glowIntensity, 0, 1, GLOW_DEFAULTS.intensity);
  const soft = clampNum(def.glowSoft, 0, 1, GLOW_DEFAULTS.soft);
  const lift = clampNum(def.glowLift, -1, 1, GLOW_DEFAULTS.lift);
  const s = getGlowSprite(def.glowColor, soft);
  const r = Math.max(canvas.width, canvas.height) * spread;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha;
  ctx.drawImage(s, dx + canvas.width / 2 - r, dy + canvas.height / 2 - lift * (canvas.height / 2) - r, r * 2, r * 2);
  ctx.restore();
};
const drawDecorSprite = (ctx, canvas, dx, dy, def) => {
  drawDecorHalo(ctx, canvas, dx, dy, def);
  ctx.drawImage(canvas, dx, dy);
};

export async function loadRoom(roomId) {
  const [cfg, layout] = await Promise.all([
    fetch(window.vppApi('/api/config')).then(r => {
      if (!r.ok) throw new Error('/api/config no disponible');
      return r.json();
    }),
    fetch(window.vppApi(`/assets/rooms/${roomId}.json`)).then(r => {
      if (!r.ok) throw new Error(`rooms/${roomId}.json no disponible`);
      return r.json();
    }),
  ]);
  try {
    await objectPool.load();
  } catch (e) {
    console.warn('[world] pool no disponible, la decoración no se dibuja:', e.message);
  }
  return buildWorld(roomId, cfg, layout);
}

export function buildWorld(roomId, cfg, layout) {
  const conf = (cfg.rooms && cfg.rooms[roomId]) || {};
  const grid = { ...DEFAULT_GRID, ...(conf.grid || layout.grid || {}) };
  const cols = Math.max(1, grid.cols | 0);
  const rows = Math.max(1, grid.rows | 0);
  const theme = layout.theme || {};
  const boundsBase = roomBounds(cols, rows);
  // el TV del venue mide hasta 3× el muro (etapa 12): reservar cielo para que la cámara lo encuadre
  const bounds = roomId === 'venue'
    ? { ...boundsBase, minY: Math.min(boundsBase.minY, -3 * WALL_H - 40), h: boundsBase.h + (boundsBase.minY - Math.min(boundsBase.minY, -3 * WALL_H - 40)) }
    : boundsBase;

  // mapa de tiles
  const tileMap = buildTiles(layout, { cols, rows });
  const getTile = (x, y) => tileMap.get(x + ',' + y) || null;
  const tileSprite = (x, y) => (getTile(x, y) || {}).spriteId || tileDefault(theme);
  // 0.10.0: la decoración que bloquea (misma regla que el servidor) tapa su huella entera
  const decorBlocked = new Set();
  for (const d of layout.decoration || []) {
    const dd = d && d.spriteId ? objectPool.getDef(d.spriteId) : null;
    if (!blocksCell(dd, d)) continue;
    for (const c of footprintCells(dd, d)) {
      if (c.x >= 0 && c.y >= 0 && c.x < cols && c.y < rows) decorBlocked.add(c.y * cols + c.x);
    }
  }
  const isWalkable = (x, y) => {
    if (x < 0 || y < 0 || x >= cols || y >= rows) return false;
    if (decorBlocked.has(y * cols + x)) return false;
    const t = getTile(x, y);
    return !t || t.walkable !== false;
  };

  // hornear fondo
  const bg = document.createElement('canvas');
  bg.width = Math.ceil(bounds.w * BG_SCALE);
  bg.height = Math.ceil(bounds.h * BG_SCALE);
  const ctx = bg.getContext('2d');
  ctx.scale(BG_SCALE, BG_SCALE);
  ctx.translate(-bounds.minX, -bounds.minY);
  ctx.imageSmoothingEnabled = true;

  // viñeta (una sola definición: bg la aplica fullscreen y cada sprite vivo la aplica
  // trasladada a su posición, con la misma matemática)
  const vigCx = (bounds.minX + bounds.maxX) / 2, vigCy = (bounds.minY + bounds.maxY) / 2;
  const vigR0 = bounds.h * 0.42, vigR1 = bounds.h * 0.78;
  const ambientStrength = theme.ambientStrength ?? 0.35;
  const ambientTint = theme.ambientTint || '#2d1f4e';

  // cielo/fondo: transparente (el CSS da el fondo); paredes detrás del piso
  if (roomId === 'venue') drawWallsVenue(ctx, theme, cols, rows);
  else drawFacadeStreet(ctx, theme, cols, rows);

  // piso
  const strobeTiles = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const sprite = tileSprite(x, y);
      if (sprite === 'floor_strobe') strobeTiles.push({ x, y, h0: hash2(x * 7 + 3, y * 13 + 5) });
      const paint = FLOOR[sprite] || FLOOR.floor_dark;
      paint(ctx, tileCenter(x, y).x, tileCenter(x, y).y, x, y, theme);
    }
  }

  // sprite vivo (0.10.0): copia a BG_SCALE con el MISMO tinte ambiental y la MISMA
  // viñeta que recibe bg (trasladada a su posición), alfa preservada. Se hornea una
  // sola vez por colocación (no por frame); la viñeta depende de la posición, así que
  // no se comparte entre colocaciones.
  const liveSpriteFor = (canvas, r) => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(canvas.width * BG_SCALE));
    c.height = Math.max(1, Math.round(canvas.height * BG_SCALE));
    const g = c.getContext('2d');
    g.scale(BG_SCALE, BG_SCALE);
    g.imageSmoothingEnabled = true; // como el horneado en bg
    g.drawImage(canvas, 0, 0);
    if (ambientStrength > 0) {
      g.save();
      g.globalCompositeOperation = 'multiply';
      g.globalAlpha = ambientStrength;
      g.fillStyle = ambientTint;
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.restore();
    }
    const v = g.createRadialGradient(vigCx - r.x, vigCy - r.y, vigR0, vigCx - r.x, vigCy - r.y, vigR1);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.42)');
    g.fillStyle = v;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.save(); // sin velo: recorta a la alfa original
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(canvas, 0, 0);
    g.restore();
    return c;
  };

  // decoración del pool: orden primario por z del objeto (0.9.10; mayor = encima),
  // desempate por profundidad iso (x+y). Los floor se hornean en bg; los sorted y
  // front van en vivo (world.depthDecor) con solo su halo horneado en bg.
  const decor = (layout.decoration || []).filter(d => d && Number.isFinite(d.x) && Number.isFinite(d.y));
  const zOf = d => {
    const z = Number(objectPool.getDef(d.spriteId)?.z ?? 0);
    return Number.isInteger(z) ? z : 0;
  };
  const sorted = [...decor].sort((a, b) => (zOf(a) - zOf(b)) || ((a.x + a.y) - (b.x + b.y)));
  const depthDecor = [];
  for (const d of sorted) {
    if (d.x < 0 || d.y < 0 || d.x >= cols || d.y >= rows) continue; // fuera de la grilla: ignorar
    const def = objectPool.getDef(d.spriteId);
    const canvas = objectPool.getCanvas(d.spriteId);
    if (!def || !canvas) continue;
    const r = decorSpriteRect(def, canvas, d); // misma posición que usa el pick
    if (!r) continue;
    if (resolveDepth(def, d) === 'floor') {
      drawDecorSprite(ctx, canvas, r.x, r.y, def);
      continue;
    }
    drawDecorHalo(ctx, canvas, r.x, r.y, def); // el halo vive en bg; el sprite va en vivo
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const cl of footprintCells(def, d)) {
      if (cl.x < x0) x0 = cl.x; if (cl.x > x1) x1 = cl.x;
      if (cl.y < y0) y0 = cl.y; if (cl.y > y1) y1 = cl.y;
    }
    depthDecor.push({
      spriteId: d.spriteId, ax: Math.floor(d.x), ay: Math.floor(d.y),
      mode: resolveDepth(def, d), x: r.x, y: r.y, w: r.w, h: r.h,
      canvas: liveSpriteFor(canvas, r), x0, x1, y0, y1,
    });
  }

  // tinte ambiental (noche)
  if (ambientStrength > 0) {
    ctx.save();
    ctx.globalAlpha = ambientStrength;
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = ambientTint;
    ctx.fillRect(bounds.minX, bounds.minY, bounds.w, bounds.h);
    ctx.restore();
  }

  // viñeta horneada
  const vignette = ctx.createRadialGradient(vigCx, vigCy, vigR0, vigCx, vigCy, vigR1);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = vignette;
  ctx.fillRect(bounds.minX, bounds.minY, bounds.w, bounds.h);

  // spawn
  const spawnDef = Array.isArray(layout.spawns) && layout.spawns[0] ? layout.spawns[0] : { x: Math.floor(cols / 2), y: Math.floor(rows / 2) };
  const spawn = { x: Math.min(cols - 1, Math.max(0, spawnDef.x | 0)), y: Math.min(rows - 1, Math.max(0, spawnDef.y | 0)) };

  // prop interactivo «micrófono» (etapa 8/9): lo define la sala (decor mic_stand), no está hardcodeado
  const micDecor = (layout.decoration || []).find(d => d && d.spriteId === 'mic_stand');
  const micStandTile = micDecor ? { x: micDecor.x | 0, y: micDecor.y | 0, cells: footprintCells(objectPool.getDef('mic_stand'), micDecor), spriteId: 'mic_stand', layer: micDecor.layer } : null;

  // interactivos etapa 11: «La Pared» (interaction 'wall', muro norte) y «Arcade» (interaction 'arcade')
  // etapa 13: puede haber VARIAS máquinas arcade (cada una con su juego vía def.url)
  const interactiveDecor = kind => (layout.decoration || []).filter(d => {
    if (!d || !d.spriteId) return false;
    const def = objectPool.getDef(d.spriteId);
    return !!(def && def.interaction === kind);
  });
  const arcadeUrlOf = d => {
    const def = d ? objectPool.getDef(d.spriteId) : null;
    return def && typeof def.url === 'string' && def.url ? def.url : '/games/arcade-demo.html';
  };
  const wallDecor = interactiveDecor('wall')[0] || null;
  // etapa 14: config del LED de «La Pared» (pool objeto interaction 'wall', clave led)
  const LED_DEFAULTS = { scrollDir: 'rtl', font: 'retro', stack: 2, lightColor: '#22d3ee', lightType: 'dot' };
  const normalizeLed = raw => {
    if (!raw || typeof raw !== 'object') return { ...LED_DEFAULTS };
    const dir = raw.scrollDir === 'ltr' ? 'ltr' : 'rtl';
    const font = ['retro', 'mono', 'block', 'serif'].includes(raw.font) ? raw.font : 'retro';
    const lightType = ['dot', 'bar', 'neon'].includes(raw.lightType) ? raw.lightType : 'dot';
    const stackN = Math.trunc(Number(raw.stack));
    const stack = Number.isInteger(stackN) && stackN >= 1 && stackN <= 4 ? stackN : LED_DEFAULTS.stack;
    const m = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(String(raw.lightColor || '').trim());
    let lightColor = LED_DEFAULTS.lightColor;
    if (m) {
      const h = m[1].toLowerCase();
      lightColor = h.length === 3 ? '#' + h.split('').map(ch => ch + ch).join('') : '#' + h;
    }
    return { scrollDir: dir, font, stack, lightColor, lightType };
  };
  const wallLed = wallDecor ? normalizeLed(objectPool.getDef(wallDecor.spriteId)?.led) : null;
  const arcadeList = interactiveDecor('arcade');
  const arcadeDecors = arcadeList.map(d => ({ x: d.x | 0, y: d.y | 0, url: arcadeUrlOf(d), spriteId: d.spriteId, layer: d.layer, cells: footprintCells(objectPool.getDef(d.spriteId), d) }));
  const arcadeDecor = arcadeList[0] || null;
  // etapa 15: «Boletería» — prop de la calle con interaction 'booth' (canje de la entrada)
  const boothDecor = interactiveDecor('booth')[0] || null;
  const wallTile = wallDecor ? { x: wallDecor.x | 0, y: wallDecor.y | 0, cells: footprintCells(objectPool.getDef(wallDecor.spriteId), wallDecor) } : null;
  const arcadeTile = arcadeDecor ? { x: arcadeDecor.x | 0, y: arcadeDecor.y | 0 } : null;
  const arcadeUrl = arcadeDecor ? arcadeUrlOf(arcadeDecor) : '/games/arcade-demo.html';
  const boothTile = boothDecor ? { x: boothDecor.x | 0, y: boothDecor.y | 0, cells: footprintCells(objectPool.getDef(boothDecor.spriteId), boothDecor), spriteId: boothDecor.spriteId, layer: boothDecor.layer } : null;

  // asientos (sillones): decor cuyo objeto del pool tiene seat === true.
  // seats = unidades (una por cada 2 celdas del lado largo); seatDecors = colocaciones para el pick.
  const seats = [];
  const seatDecors = [];
  for (const d of layout.decoration || []) {
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y) || !d.spriteId) continue;
    const def = objectPool.getDef(d.spriteId);
    if (!def || def.seat !== true) continue;
    seatDecors.push({ x: d.x | 0, y: d.y | 0, cells: footprintCells(def, d), spriteId: d.spriteId, layer: d.layer, seat: true });
    for (const u of seatUnits(def, d)) seats.push({ ...u, unit: u.index, ax: Math.floor(d.x), ay: Math.floor(d.y), spriteId: d.spriteId });
  }

  return {
    id: roomId,
    roomName: conf.name || layout.name || roomId,
    cfg,
    theme,
    cols, rows, grid,
    tileMap,
    bounds,
    getTile,
    tileSprite,
    isWalkable,
    strobeTiles,
    micStandTile,
    wallTile,
    wallLed,
    arcadeTile,
    arcadeUrl,
    arcadeDecors,
    boothTile,
    seats,
    seatDecors,
    getSpawn: () => ({ ...spawn }),
    bg,
    depthDecor,
    bgScale: BG_SCALE,
  };
}
