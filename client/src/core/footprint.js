/* Huella de objetos (0.10.0, etapa 1): UNICA fuente de verdad para la forma que un
   objeto del pool ocupa en la grilla. Módulo puro (sin DOM): lo importan el
   cliente (mundo, juego, editores) y el servidor (rooms, roomAssets) desde el
   MISMO archivo — client/ y server/ son hermanos en repo, dev, Docker y zips.

   - footprint: { w, h } en celdas, enteros 1..8, por objeto del pool. Ausente
     (o inválido) = 1×1: salas y pools viejos se ven y se juegan igual.
   - El ancla (x, y) de la colocación es la celda de ATRAS (menor x e y); la
     huella cubre x..x+w-1, y..y+h-1. `dir` NO rota la huella (los sprites no
     rotan): para un sofá en el otro eje se crea otro objeto del pool.
   - El sprite se ancla al centroide de la huella (tileCenter(x+(w-1)/2,
     y+(h-1)/2), mismo desplazamiento vertical que antes). En 1×1 queda idéntico.
   - Asientos: un asiento cada 2 celdas del lado largo (ver seatUnits). */
'use strict';

const MIN = 1, MAX = 8;

/** ¿Tiene forma válida de huella ({w,h} enteros 1..8)? (validación; no normaliza) */
export function isValidFootprint(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return Number.isInteger(v.w) && Number.isInteger(v.h)
    && v.w >= MIN && v.w <= MAX && v.h >= MIN && v.h <= MAX;
}

/** Huella normalizada del def ({w,h} 1..8; ausente o inválida = 1×1). */
export function footprintOf(def) {
  if (def && isValidFootprint(def.footprint)) return { w: def.footprint.w, h: def.footprint.h };
  return { w: 1, h: 1 };
}

/** Celdas {x,y} que cubre la colocación (ancla = celda de atrás). Sin recortar. */
export function footprintCells(def, placement) {
  const { w, h } = footprintOf(def);
  const ax = Math.floor(Number(placement?.x)), ay = Math.floor(Number(placement?.y));
  if (!Number.isFinite(ax) || !Number.isFinite(ay)) return [];
  const out = [];
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) out.push({ x: ax + dx, y: ay + dy });
  return out;
}

/** Centroide de la huella en coords de tileCenter (para anclar el sprite). */
export function footprintCentroid(def, placement) {
  const { w, h } = footprintOf(def);
  const ax = Math.floor(Number(placement?.x)), ay = Math.floor(Number(placement?.y));
  return { cx: ax + (w - 1) / 2, cy: ay + (h - 1) / 2 };
}

/** Distancia Chebyshev del tile al BORDE de la huella (0 = adentro). */
export function distToFootprint(tile, cells) {
  if (!tile || !Array.isArray(cells) || !cells.length) return Infinity;
  const tx = Number(tile.x), ty = Number(tile.y);
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return Infinity;
  let best = Infinity;
  for (const c of cells) {
    const d = Math.max(Math.abs(Number(c?.x) - tx), Math.abs(Number(c?.y) - ty));
    if (d < best) best = d;
    if (best === 0) break;
  }
  return best;
}

/** ¿La colocación bloquea el piso? UNICA regla de «bloquea»: capa above_floor
 *  (la de la colocación manda sobre la del pool) y walkable === false.
 *  Sin def, o en wall/ceiling, nunca bloquea. */
export function blocksCell(def, placement) {
  if (!def) return false;
  const layer = placement?.layer || def.layer || 'above_floor';
  return layer === 'above_floor' && def.walkable === false;
}

/** Unidades de asiento de la colocación ([] si el objeto no es asiento).
 *  Un asiento cada 2 celdas del lado largo: unidades = max(1, floor(L/2));
 *  en empate de lados el eje largo es x; la última unidad absorbe la sobrante.
 *  Cada unidad: celda lógica entera {x,y} (identidad: session.seat), centro
 *  visual {cx,cy} en coords de tileCenter (dibujo) y dir de la colocación. */
export function seatUnits(def, placement) {
  if (!def || def.seat !== true) return [];
  const { w, h } = footprintOf(def);
  const ax = Math.floor(Number(placement?.x)), ay = Math.floor(Number(placement?.y));
  if (!Number.isFinite(ax) || !Number.isFinite(ay)) return [];
  const alongX = w >= h; // empate → x
  const L = alongX ? w : h;
  const S = alongX ? h : w;
  const n = Math.max(1, Math.floor(L / 2));
  const dirRaw = String(placement?.dir || 's').toLowerCase();
  const dir = ['n', 's', 'e', 'w'].includes(dirRaw) ? dirRaw : 's';
  const units = [];
  for (let i = 0; i < n; i++) {
    const a = 2 * i; // primera unidad: [0,1]; las del medio: de a 2…
    const b = i === n - 1 ? L - 1 : a + 1; // …la última absorbe la sobrante
    const li = a + Math.floor((b - a) / 2); // celda lógica: centro del grupo
    const si = Math.floor((S - 1) / 2); // eje corto: centro (sesgo al ancla)
    const x = alongX ? ax + li : ax + si;
    const y = alongX ? ay + si : ay + li;
    const lc = (a + b) / 2, sc = (S - 1) / 2; // centro visual (puede ser .5)
    units.push({
      index: i,
      x, y,
      cx: alongX ? ax + lc : ax + sc,
      cy: alongX ? ay + sc : ay + lc,
      dir,
      alongX, // tramo [a..b] sobre el eje largo (offsets desde el ancla): qué celdas son de esta unidad
      a, b,
    });
  }
  return units;
}
