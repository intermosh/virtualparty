/* Baker de sprites de characters.json (frames S/N/E/W, 16 frames).
   Misma convención de characters.json: -1 transparente, índices directos a la paleta.
   Los frames vienen como strings "a,b,c,…" o arrays de índices.

   Dos caminos de dibujado:
   - LEGACY: id exacto en characters.characters (neon/luna/rex/nube, los 36+4 sprites
     horneados). Solo se estampa con la piel remapeada si el id trae sufijo de tono.
   - COMPOSITE: `<head>-<top>-<color>[-tono]` (persona, head de doc.heads sobre el torso
     compartido) y `<disfraz>-<color>[-tono]` (onesie con el color remapeado en vivo:
     índices 2,3 → hex · 4,7 → shade). El servidor acepta estos ids (espeja la lista). */
'use strict';

let charactersDocPromise = null;

export function loadCharacters() {
  if (!charactersDocPromise) {
    charactersDocPromise = fetch(window.vppApi('/assets/characters.json'))
      .then(r => {
        if (!r.ok) throw new Error('characters.json no disponible');
        return r.json();
      });
  }
  return charactersDocPromise;
}

const spriteCache = new Map(); // avatarId|frame|scale -> canvas

/* Tras guardar cambios de characters.json en el editor (broadcast «characters.updated»),
   el documento y los sprites horneados quedan obsoletos: los invalidamos para que el
   próximo horneado tome los datos frescos del servidor. */
export function invalidateCharactersCache() {
  charactersDocPromise = null;
  spriteCache.clear();
}

/* Variantes de piel: cualquier entrada `<id>` puede hornearse como `<id>-<tono>`
   (tono ∈ doc.skinTones) con el índice 1 de la paleta (piel) remapeado.
   Así el id que viaja al servidor y en el mundo ya describe la piel elegida
   y todos los clientes la ven sin arte duplicado. */
export function splitSkinId(doc, avatarId) {
  const tones = doc?.skinTones || [];
  for (const t of tones) {
    if (!t || !t.id) continue;
    const suf = `-${t.id}`;
    if (typeof avatarId === 'string' && avatarId.endsWith(suf)) {
      const base = avatarId.slice(0, -suf.length);
      if (baseIdKnown(doc, base)) return { baseId: base, skinId: t.id, hex: t.hex };
    }
  }
  return { baseId: avatarId, skinId: null, hex: null };
}

/* ¿el base-id es descomponible en el sistema nuevo o existe como sprite horneado? */
function baseIdKnown(doc, baseId) {
  if (!doc) return false;
  if ((doc.characters || []).some(c => c.id === baseId)) return true;
  return !!parseCompositeId(doc, baseId);
}

const isCostumeId = (doc, id) =>
  (doc?.characters || []).some(c => c.id === id && c.meta?.kind === 'disfraz');
const outfitColor = (doc, id) => (doc?.outfitColors || []).find(c => c.id === id) || null;
const outfitTops = doc => doc?.outfitTops || ['tee', 'buzo', 'tank'];

/* Descompone un id sin sufijo de piel en sus partes. Null si no matchea.
   Ojo: hay disfraces con guion en el id ('pinguino-real'); el color siempre
   es el ÚLTIMO segmento, así que se prueba disfraz antes que persona. */
export function parseCompositeId(doc, baseId) {
  const parts = String(baseId || '').split('-');
  const tops = outfitTops(doc);
  // disfraz con color: <costume…>-<color>  (ej: zorro-amarillo, pinguino-real-naranja)
  if (parts.length >= 2) {
    const color = parts[parts.length - 1];
    const costume = parts.slice(0, -1).join('-');
    if (outfitColor(doc, color) && isCostumeId(doc, costume)) {
      return { kind: 'costume', costume, color };
    }
  }
  // persona: <head>-<top>-<color>  (ej: mohawk-buzo-naranja)
  if (parts.length === 3 && doc?.heads && doc.heads[parts[0]] && tops.includes(parts[1]) && outfitColor(doc, parts[2])) {
    return { kind: 'persona', head: parts[0], top: parts[1], color: parts[2] };
  }
  return null;
}

const frameToRows = frame => {
  if (Array.isArray(frame)) {
    return frame.map(row => (typeof row === 'string' ? row.split(',').map(n => Number(n)) : row.map(Number)));
  }
  return [];
};

const dirOf = frameKey => {
  const m = String(frameKey).match(/_(s|n|e|w)($|_)/i) || String(frameKey).match(/_(s|n|e|w)$/i);
  if (m) return m[1].toLowerCase();
  return 's'; // dance_* / wave_* miran al frente
};

function paintRows(ctx, rows, palette, startRow, scale, mirror) {
  const h = rows.length;
  const w = Math.max(0, ...rows.map(r => r.length));
  for (let y = 0; y < h; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      const idx = row[x];
      if (idx === -1 || idx == null) continue;
      const color = palette[idx];
      if (!color || color === '-1') continue;
      const dx = mirror ? (w - 1 - x) : x;
      ctx.fillStyle = color;
      ctx.fillRect(dx * scale, (startRow + y) * scale, scale, scale);
    }
  }
}

const fullCanvas = (w, h) => {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
};

/* Persona/disfraz con color: recomponer por capas en runtime (nada prebakeado). */
function bakeComposite(doc, comp, frameKey, skinHex, scale) {
  const colorDef = outfitColor(doc, comp.color);
  const rows = f => frameToRows(f);
  if (comp.kind === 'costume') {
    // El disfraz es una sola pieza (capucha + onesie): bake legacy remapeado.
    const ch = (doc.characters || []).find(c => c.id === comp.costume);
    const raw = ch?.frames?.[frameKey];
    if (!raw) return null;
    const palette = ch.palette.map((c, i) =>
      i === 2 || i === 3 ? colorDef.hex
      : i === 4 || i === 7 ? colorDef.shade
      : skinHex && i === 1 ? skinHex : c);
    const { canvas, ctx } = fullCanvas(10 * scale, 13 * scale);
    paintRows(ctx, rows(raw), palette, 0, scale, false);
    return canvas;
  }
  // persona: torso compartido (filas 6-12 del mismo frame) + head layer (filas 0-5)
  const mirror = dirOf(frameKey) === 'w';
  const headDir = mirror ? 'e' : dirOf(frameKey);
  const head = doc.heads?.[comp.head];
  const bodyBase = comp.head === 'rori' || comp.head === 'mora' ? comp.head : 'mora';
  const body = (doc.characters || []).find(c => c.id === `${bodyBase}-${comp.top}-ladrillo`);
  const bodyRaw = body?.frames?.[frameKey];
  if (!head || !bodyRaw) return null;
  const torso = rows(bodyRaw).slice(6); // filas 6-12
  const bodyPalette = body.palette.map((c, i) =>
    i === 3 ? colorDef.hex
    : i === 6 ? colorDef.accent
    : i === 7 ? colorDef.shade
    : skinHex && i === 1 ? skinHex : c);
  const headRows = rows(head.frames?.[headDir]);
  const headPalette = head.palette.map((c, i) => (skinHex && i === 1 ? skinHex : c));
  const { canvas, ctx } = fullCanvas(10 * scale, 13 * scale);
  paintRows(ctx, torso, bodyPalette, 6, scale, false); // W ya viene horneado en el JSON
  paintRows(ctx, headRows, headPalette, 0, scale, mirror); // head capa s/n/e espejo en W
  return canvas;
}

function bakeLegacy(doc, ch, frameKey, skinHex, scale) {
  const palette = skinHex ? ch.palette.map((c, i) => (i === 1 ? skinHex : c)) : ch.palette;
  const raw = ch.frames?.[frameKey];
  if (!raw) return null;
  const rows = frameToRows(raw);
  const h = rows.length;
  const w = Math.max(0, ...rows.map(r => r.length));
  const { canvas, ctx } = fullCanvas(w * scale, h * scale);
  paintRows(ctx, rows, palette, 0, scale, false);
  return canvas;
}

export function bakeSprite(doc, avatarId, frameKey, scale = 8) {
  const key = `${avatarId}|${frameKey}|${scale}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;
  const { baseId, hex } = splitSkinId(doc, avatarId);
  const composite = doc ? parseCompositeId(doc, baseId) : null;
  let canvas = null;
  if (composite) {
    canvas = bakeComposite(doc, composite, frameKey, hex, scale);
  } else {
    const ch = (doc?.characters || []).find(c => c.id === baseId);
    if (ch) canvas = bakeLegacy(doc, ch, frameKey, hex, scale);
  }
  if (canvas) spriteCache.set(key, canvas);
  return canvas;
}
