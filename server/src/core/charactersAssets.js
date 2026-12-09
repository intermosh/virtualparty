/* Assets de avatares (etapa 16 · 0.8.x): client/assets/characters.json en Storage.
   - Primera vez: seed desde el repo (el archivo del repo queda como «default de fábrica»).
   - Después Storage manda; el editor de avatares (/avatar-editor.html) edita las caritas
     (heads: píxeles estáticos + paleta) y el servidor revalida todo al guardar.
   - Validación estricta al ENTRAR (saves): el cliente nunca recibe un doc que rompa el
     baker de sprites — un error ahí corrompe el mundo de todos los jugadores.
   - El seed del repo se conserva en memoria para «Restablecer originales» en el editor. */
'use strict';

import fs from 'node:fs';
import path from 'node:path';

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const ID = /^[a-z0-9_-]{1,48}$/i;
const FRAME_KEY = /^[a-z0-9_]{1,24}$/i;
const KINDS = new Set(['legacy', 'persona', 'disfraz']);
const MAX_HEADS = 64, MAX_CHARS = 200, MAX_FRAMES = 64, MAX_PALETTE = 64, MAX_DIM = 32;

const parseRow = row => (Array.isArray(row) ? row.map(Number) : typeof row === 'string' ? row.split(',').map(s => Number(s.trim())) : null);

function validatePalette(p, errors, ctx) {
  if (!Array.isArray(p) || p.length < 1 || p.length > MAX_PALETTE) { errors.push(`${ctx}: paleta inválida (1..${MAX_PALETTE} colores)`); return null; }
  p.forEach((c, i) => {
    if (c !== '-1' && (typeof c !== 'string' || !HEX.test(c))) errors.push(`${ctx}: color #${i} inválido («${c}»)`);
  });
  return p.slice();
}

function validateFrame(frame, width, palLen, errors, ctx) {
  if (!Array.isArray(frame) || frame.length < 1 || frame.length > MAX_DIM) { errors.push(`${ctx}: frame inválido (filas)`); return null; }
  frame.forEach((row, y) => {
    const nums = parseRow(row);
    const label = `${ctx}:fila${y}`;
    if (!nums || nums.length !== width) { errors.push(`${label}: se esperaban ${width} columnas`); return; }
    for (const n of nums) {
      if (!Number.isInteger(n) || n < -1 || n >= palLen) { errors.push(`${label}: índice fuera de paleta (${n})`); break; }
    }
  });
  return frame;
}

/* Valida un documento characters completo. Devuelve { errors, clean } —
   clean es una copia saneada (sin claves desconocidas fuera del contrato y
   con meta limitada a kind/body/top/color) lista para persistir. */
export function validateCharacters(input) {
  const errors = [];
  let doc;
  try {
    doc = JSON.parse(JSON.stringify(input));
  } catch {
    return { errors: ['el documento no es JSON serializable'], clean: null };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { errors: ['el documento debe ser un objeto'], clean: null };
  }

  // pixelSize
  if (!Number.isInteger(doc.pixelSize) || doc.pixelSize < 1 || doc.pixelSize > 16) errors.push('pixelSize inválido (1..16)');

  // skinTones
  if (!Array.isArray(doc.skinTones) || doc.skinTones.length < 1 || doc.skinTones.length > 32) {
    errors.push('skinTones inválido (1..32)');
  } else {
    doc.skinTones = doc.skinTones.map((t, i) => {
      const ctx = `skinTones[${i}]`;
      if (!t || typeof t !== 'object') { errors.push(`${ctx}: inválido`); return null; }
      if (!ID.test(String(t.id || ''))) errors.push(`${ctx}: id inválido`);
      if (typeof t.name !== 'string' || !t.name.trim() || t.name.length > 40) errors.push(`${ctx}: name inválido`);
      if (typeof t.hex !== 'string' || !HEX.test(t.hex)) errors.push(`${ctx}: hex inválido`);
      return { id: String(t.id), name: String(t.name).trim().slice(0, 40), hex: t.hex };
    }).filter(Boolean);
  }

  // outfitTops
  if (!Array.isArray(doc.outfitTops) || doc.outfitTops.length < 1 || doc.outfitTops.length > 16) {
    errors.push('outfitTops inválido (1..16)');
  } else {
    doc.outfitTops = doc.outfitTops.map((t, i) => {
      if (typeof t !== 'string' || !ID.test(t)) { errors.push(`outfitTops[${i}]: id inválido`); return null; }
      return t;
    }).filter(Boolean);
  }

  // outfitColors
  if (!Array.isArray(doc.outfitColors) || doc.outfitColors.length < 1 || doc.outfitColors.length > 32) {
    errors.push('outfitColors inválido (1..32)');
  } else {
    doc.outfitColors = doc.outfitColors.map((c, i) => {
      const ctx = `outfitColors[${i}]`;
      if (!c || typeof c !== 'object') { errors.push(`${ctx}: inválido`); return null; }
      if (!ID.test(String(c.id || ''))) errors.push(`${ctx}: id inválido`);
      if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > 40) errors.push(`${ctx}: name inválido`);
      for (const k of ['hex', 'accent', 'shade']) {
        if (typeof c[k] !== 'string' || !HEX.test(c[k])) errors.push(`${ctx}: ${k} inválido`);
      }
      return { id: String(c.id), name: String(c.name).trim().slice(0, 40), hex: c.hex, accent: c.accent, shade: c.shade };
    }).filter(Boolean);
  }

  // heads — las «caritas»: 6 filas × 10 columnas fijas (el baker compone en 0..5)
  if (!doc.heads || typeof doc.heads !== 'object' || Array.isArray(doc.heads)) {
    errors.push('heads inválido (objeto esperado)');
  } else {
    const entries = Object.entries(doc.heads);
    if (entries.length < 1 || entries.length > MAX_HEADS) errors.push(`heads: cantidad inválida (1..${MAX_HEADS})`);
    const cleanHeads = {};
    for (const [id, h] of entries) {
      const ctx = `heads.${id}`;
      if (!ID.test(id)) { errors.push(`${ctx}: id inválido`); continue; }
      if (!h || typeof h !== 'object') { errors.push(`${ctx}: inválido`); continue; }
      const palette = validatePalette(h.palette, errors, ctx);
      const head = { name: typeof h.name === 'string' && h.name.trim() ? String(h.name).trim().slice(0, 40) : id };
      if (palette) head.palette = palette;
      if (!h.frames || typeof h.frames !== 'object' || Array.isArray(h.frames)) {
        errors.push(`${ctx}: frames inválido`);
      } else {
        const fEntries = Object.entries(h.frames);
        if (fEntries.length < 1 || fEntries.length > MAX_FRAMES) errors.push(`${ctx}: cantidad de frames inválida`);
        head.frames = {};
        for (const [fname, frame] of fEntries) {
          const fctx = `${ctx}.${fname}`;
          if (!FRAME_KEY.test(fname)) { errors.push(`${fctx}: nombre de frame inválido`); continue; }
          const clean = validateFrame(frame, 10, palette ? palette.length : 0, errors, fctx);
          if (clean) {
            if (clean.length !== 6) errors.push(`${fctx}: un head debe tener exactamente 6 filas`);
            head.frames[fname] = clean;
          }
        }
      }
      cleanHeads[id] = head;
    }
    doc.heads = cleanHeads;
  }

  // characters (sprites horneados: legacy + persona + disfraz)
  if (!Array.isArray(doc.characters) || doc.characters.length < 1 || doc.characters.length > MAX_CHARS) {
    errors.push('characters inválido (array)');
  } else {
    const seen = new Set();
    const cleanChars = [];
    for (const c of doc.characters) {
      const id = c && typeof c.id === 'string' ? c.id : '';
      const ctx = `characters.${id || '?'}`;
      if (!ID.test(id)) { errors.push(`${ctx}: id inválido`); continue; }
      if (seen.has(id)) { errors.push(`${ctx}: id duplicado`); continue; }
      seen.add(id);
      const width = c && Number.isInteger(c.width) ? c.width : 10;
      const height = c && Number.isInteger(c.height) ? c.height : 13;
      if (width < 1 || width > MAX_DIM || height < 1 || height > MAX_DIM) { errors.push(`${ctx}: tamaño inválido`); continue; }
      const palette = validatePalette(c.palette, errors, ctx);
      const clean = { id, name: typeof c.name === 'string' && c.name.trim() ? String(c.name).trim().slice(0, 60) : id, width, height };
      if (palette) clean.palette = palette;
      if (!c.frames || typeof c.frames !== 'object' || Array.isArray(c.frames)) {
        errors.push(`${ctx}: frames inválido`);
      } else {
        const fEntries = Object.entries(c.frames);
        if (fEntries.length < 1 || fEntries.length > MAX_FRAMES) errors.push(`${ctx}: cantidad de frames inválida`);
        clean.frames = {};
        for (const [fname, frame] of fEntries) {
          const fctx = `${ctx}.${fname}`;
          if (!FRAME_KEY.test(fname)) { errors.push(`${fctx}: nombre de frame inválido`); continue; }
          const f = validateFrame(frame, width, palette ? palette.length : 0, errors, fctx);
          if (f) {
            if (f.length !== height) errors.push(`${fctx}: se esperaban ${height} filas`);
            clean.frames[fname] = f;
          }
        }
      }
      const meta = (c.meta && typeof c.meta === 'object' && !Array.isArray(c.meta)) ? c.meta : {};
      const kind = KINDS.has(meta.kind) ? meta.kind : 'legacy';
      const cleanMeta = { kind };
      for (const k of ['body', 'top', 'color']) {
        if (typeof meta[k] === 'string' && meta[k]) cleanMeta[k] = String(meta[k]).slice(0, 48);
      }
      clean.meta = cleanMeta;
      cleanChars.push(clean);
    }
    doc.characters = cleanChars;
  }

  if (errors.length) return { errors, clean: null };
  return { errors: [], clean: doc };
}

export function createCharactersAssets({ storage, repoClientDir } = {}) {
  if (!storage) throw new Error('charactersAssets: storage requerido');
  let current = null;   // doc efectivo (storage o seed)
  let seedDoc = null;   // copia prístina del repo (para "Restablecer originales")

  async function loadAll() {
    try {
      seedDoc = JSON.parse(fs.readFileSync(path.join(repoClientDir, 'assets', 'characters.json'), 'utf8'));
    } catch (e) {
      console.error('[charactersAssets] no se pudo leer el seed del repo:', e.message);
      seedDoc = { pixelSize: 12, skinTones: [{ id: 'clara', name: 'Clara', hex: '#f3c39a' }], outfitTops: ['tee'], outfitColors: [{ id: 'ladrillo', name: 'Ladrillo', hex: '#a9441f', accent: '#fb923c', shade: '#6e2c12' }], heads: {}, characters: [] };
    }
    try {
      const stored = await storage.get('characters.json');
      if (stored && typeof stored === 'object') {
        current = stored;
        return;
      }
    } catch (e) {
      console.error('[charactersAssets] storage corrupto, usando seed del repo:', e.message);
    }
    current = seedDoc;
    try {
      await storage.set('characters.json', current);
      console.log('[charactersAssets] seed inicial: characters.json');
    } catch (e) {
      console.error('[charactersAssets] no se pudo sembrar characters.json:', e.message);
    }
  }

  const get = () => current;
  const getSeed = () => seedDoc;

  async function save(clean) {
    current = clean;
    await storage.set('characters.json', clean);
    return current;
  }

  return { loadAll, get, getSeed, save, validateCharacters };
}
