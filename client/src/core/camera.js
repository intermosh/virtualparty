/* Cámara isométrica (contrato v2 §8).
   - Seguir al avatar siempre: cam += (target − cam) · (1 − exp(−followLerp · dt))
   - El zoom ancla al avatar: al pasar de z0 a z1, la posición en pantalla del
     avatar no cambia:  cam' = avatar − (avatar − cam) · (z0 / z1)
   - Clamp a los límites de la sala con margen; si la sala es más chica que la
     vista en un eje, se centra en ese eje.
   - Pixel art nítido: imagen sin suavizado; la cámara redondeada a píxel de dispositivo. */
'use strict';

export const TILE_W = 64;
export const TILE_H = 32;
export const WALL_H = Math.round(TILE_W * 1.55);

export const isoCorner = (x, y) => ({ x: (x - y) * TILE_W / 2, y: (x + y) * TILE_H / 2 });
/** Centro del tile (x,y) en mundo (px isométricos, sin zoom). */
export const tileCenter = (x, y) => isoCorner(x + 0.5, y + 0.5);
/** Convierte posición de mundo del avatar (pies) a isométrico. */
export const worldToIso = (x, y) => tileCenter(x - 0.5, y - 0.5);

export function createIsoCamera() {
  const cam = {
    center: { x: 0, y: 0 },
    zoom: 2,
    viewW: 1,
    viewH: 1,
    focus: { x: 0, y: 0 },   // punto ancla del zoom (normalmente el avatar)
    initialized: false,
  };

  const setView = (w, h) => { cam.viewW = Math.max(1, w); cam.viewH = Math.max(1, h); };

  const setFocus = (x, y) => { cam.focus.x = x; cam.focus.y = y; };

  /** Recentra suavemente hacia el foco (llamar una vez por frame). */
  const follow = (dt, lerp) => {
    const k = 1 - Math.exp(-Math.max(0.1, lerp ?? 8) * dt);
    cam.center.x += (cam.focus.x - cam.center.x) * k;
    cam.center.y += (cam.focus.y - cam.center.y) * k;
  };

  /** Snap inmediato (al entrar o al reconstruir el mundo). */
  const snapToFocus = () => {
    cam.center.x = cam.focus.x;
    cam.center.y = cam.focus.y;
    cam.initialized = true;
  };

  const offsets = () => ({
    x: cam.viewW / 2 - cam.center.x * cam.zoom,
    y: cam.viewH / 2 - cam.center.y * cam.zoom,
  });

  /** Zoom con anclaje al foco: la posición en pantalla del foco no cambia. */
  const zoomTo = (z, { keepFocus = true } = {}) => {
    z = Math.max(0.25, Math.min(8, z));
    const z0 = cam.zoom;
    if (!keepFocus || z0 === z) { cam.zoom = z; return; }
    // cam' = foco − (foco − cam) · (z0 / z1)
    cam.center.x = cam.focus.x - (cam.focus.x - cam.center.x) * (z0 / z);
    cam.center.y = cam.focus.y - (cam.focus.y - cam.center.y) * (z0 / z);
    cam.zoom = z;
  };

  const zoomBy = (factor, opts) => zoomTo(cam.zoom * factor, opts);

  /** Clamp a los límites del mundo (bounds en px mundo) + margen (en px mundo). */
  const clamp = (bounds, marginPx) => {
    const m = marginPx ?? 0;
    const halfW = cam.viewW / (2 * cam.zoom);
    const halfH = cam.viewH / (2 * cam.zoom);
    const minX = bounds.minX - m, maxX = bounds.maxX + m;
    const minY = bounds.minY - m, maxY = bounds.maxY + m;
    const fitW = minX + halfW, fitX = maxX - halfW;
    const fitY = minY + halfH, fitY2 = maxY - halfH;
    if (minX + halfW >= maxX - halfW) cam.center.x = (minX + maxX) / 2; // eje más chico que la vista → centrar
    else cam.center.x = Math.min(Math.max(cam.center.x, fitW), fitX);
    if (minY + halfH >= maxY - halfH) cam.center.y = (minY + maxY) / 2;
    else cam.center.y = Math.min(Math.max(cam.center.y, fitY), fitY2);
  };

  /** Aplica la transform de la cámara al contexto (coordenadas mundo → pantalla). */
  const apply = (ctx, dpr) => {
    const o = offsets();
    // redondeo a píxel de dispositivo para pixel art estable
    const rx = Math.round(o.x * dpr) / dpr;
    const ry = Math.round(o.y * dpr) / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(rx, ry);
    ctx.scale(cam.zoom, cam.zoom);
  };

  const resetTransform = (ctx, dpr) => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  /** Pantalla (CSS px relativos al canvas) → mundo. */
  const screenToWorld = (px, py) => {
    const o = offsets();
    return {
      x: (px - o.x) / cam.zoom,
      y: (py - o.y) / cam.zoom,
    };
  };

  /** Mundo → pantalla (CSS px relativos al canvas). */
  const worldToScreen = (wx, wy) => {
    const o = offsets();
    return { x: wx * cam.zoom + o.x, y: wy * cam.zoom + o.y };
  };

  /** Zoom que encuadra los bounds en la vista (para el botón ⤢). */
  const zoomToFit = (bounds) => {
    const z = Math.min(cam.viewW / (bounds.w || 1), cam.viewH / (bounds.h || 1));
    return Math.max(0.25, Math.min(8, z));
  };

  const getState = () => ({ center: { ...cam.center }, zoom: cam.zoom, viewW: cam.viewW, viewH: cam.viewH });

  return { setView, setFocus, follow, snapToFocus, zoomTo, zoomBy, clamp, apply, resetTransform, screenToWorld, worldToScreen, zoomToFit, getState };
}
