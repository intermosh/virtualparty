/** Profundidad 0.10.0 (FUENTE ÚNICA — la importan world.js, game.js, roomAssets y smoke-depth):
 *  - depth: 'floor' (horneado, plano) | 'sorted' (vivo, ordenado con avatares) | 'front' (vivo, sobre todo).
 *  - Ausente = por regla. Override por colocación gana al pool; drawInFront heredado ≡ front.
 *  - wall/ceiling siempre se hornean (no cambian).
 *  - compareDepth/compareRects: orden iso puro («más cerca de la cámara» = mayor x+y). */
export const DEPTH_MODES = ['floor', 'sorted', 'front'];

export function isValidDepth(v) {
  return v === 'floor' || v === 'sorted' || v === 'front';
}

/** Modo efectivo de una colocación (def del pool + override opcional). */
export function resolveDepth(def, placement) {
  const layer = placement?.layer || def?.layer || 'above_floor';
  if (layer === 'wall' || layer === 'ceiling') return 'floor'; // muros y techo: siempre horneados
  if (isValidDepth(placement?.depth)) return placement.depth;
  if (isValidDepth(def?.depth)) return def.depth;
  if (def?.drawInFront === true) return 'front';
  return (layer === 'above_floor' && def?.walkable === false) ? 'sorted' : 'floor';
}

/** Avatar vs huella: 1 = el avatar va delante (se dibuja después), -1 = detrás.
 *  `tile` = pies fraccionarios {x,y}; `rect` = {x0,x1,y0,y1} bordes inclusivos.
 *  Regla: solape en x → decide y (sur = delante); solape en y → decide x;
 *  esquinas → ax+ay contra x1+y1; adentro (sentado) → delante del mueble. */
export function compareDepth(tile, rect) {
  const ax = Number(tile?.x), ay = Number(tile?.y);
  const { x0, x1, y0, y1 } = rect;
  if (ax >= x0 && ax <= x1) {
    if (ay > y1) return 1;
    if (ay < y0) return -1;
    return 1; // adentro de la huella (sentado): sobre el mueble
  }
  if (ay >= y0 && ay <= y1) {
    if (ax > x1) return 1;
    if (ax < x0) return -1;
    return 1; // inalcanzable (adentro lo cubre la rama de arriba), por seguridad
  }
  return (ax + ay >= x1 + y1) ? 1 : -1; // esquinas: suma contra la esquina lejana
}

/** Orden entre dos objetos sorted: mismo criterio de rectángulos (separación total
 *  en un eje con solape en el otro); si no deciden, x1+y1. 0 = empate (orden estable). */
export function compareRects(a, b) {
  const xOverlap = a.x0 <= b.x1 && b.x0 <= a.x1;
  const yOverlap = a.y0 <= b.y1 && b.y0 <= a.y1;
  if (xOverlap && !yOverlap) return a.y0 > b.y1 ? 1 : -1;
  if (yOverlap && !xOverlap) return a.x0 > b.x1 ? 1 : -1;
  const d = (a.x1 + a.y1) - (b.x1 + b.y1); // esquinas/solape: esquina lejana (nunca el ancla)
  return d > 0 ? 1 : d < 0 ? -1 : 0;
}
