/* Assets de sala (etapa 9): layouts (venue/street) y pool de objetos en Storage.
   - Primera vez: seed desde el repo (client/assets/rooms/*.json · objects-pool.json).
   - Después Storage manda; el repo solo conserva los defaults de fábrica.
   - Validación estricta al ENTRAR (saves): el render del cliente y la
     caminabilidad del servidor nunca leen nada no validado.
   - La caché vive en memoria para que A* (síncrono) la consulte; se actualiza
     en cada save (no hay que reiniciar ni tocar archivos a mano). */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { parsePng } from './png.js';
import { isValidFootprint } from '../../../client/src/core/footprint.js';
import { isValidDepth } from '../../../client/src/core/depth.js';

const FLOOR_SPRITES = new Set(['floor_asphalt', 'floor_neon', 'floor_checkers', 'floor_dark', 'floor_strobe']);
const LAYERS = new Set(['above_floor', 'wall', 'ceiling']);
const INTERACTIONS = new Set(['wall', 'arcade', 'booth']); // 'wall'=La Pared · 'arcade'=abre URL del juego · 'booth'=boletería de la calle
const URL_OK = /^(https?:\/\/|\/(?!\/))\S*$/i; // http(s) absoluta o path propio, sin espacios ni //protocol-relative
const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const POOL_ID = /^[a-z0-9_-]{1,48}$/i;
const MAX_TILES = 4096;
const MAX_DECOR = 1000;
const MAX_SPAWNS = 8;
const MAX_OBJECTS = 500;

const IMAGE_URL_OK = /^\/assets\/uploads\/img-[0-9a-f]{12}\.png$/; // solo PNGs del endpoint /admin/objects/image

export function createRoomAssets({ storage, repoClientDir, uploadDir } = {}) {
  if (!storage) throw new Error('roomAssets: storage requerido');
  // mismo default que server.js/legacy-http: UPLOAD_DIR o client/assets/uploads
  const UPLOAD_DIR = uploadDir || process.env.UPLOAD_DIR || (repoClientDir ? path.join(repoClientDir, 'assets', 'uploads') : null);
  const layoutCache = new Map(); // roomId -> doc
  const poolCache = { doc: null, defs: new Map() };

  /** Siembra inicial (no pisa data/ existente). Devuelve las keys sembradas. */
  async function seedIfMissing() {
    const seeds = [
      ['rooms/street.json', path.join(repoClientDir, 'assets', 'rooms', 'street.json')],
      ['rooms/venue.json', path.join(repoClientDir, 'assets', 'rooms', 'venue.json')],
      ['objects-pool.json', path.join(repoClientDir, 'assets', 'objects-pool.json')],
    ];
    const seeded = [];
    for (const [key, file] of seeds) {
      const existing = await storage.get(key).catch(() => null);
      if (existing) continue;
      try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        await storage.set(key, doc);
        seeded.push(key);
      } catch (e) {
        console.error(`[roomAssets] no se pudo sembrar ${key}:`, e.message);
      }
    }
    // ── migración idempotente (sillones): asegurar que el pool tenga el sillón y
    // que el venue tenga asientos, SIN pisar ediciones previas del admin ──
    try {
      const poolDoc = await storage.get('objects-pool.json').catch(() => null);
      if (poolDoc && Array.isArray(poolDoc.objects) && !poolDoc.objects.some(o => o && o.id === 'armchair')) {
        try {
          const repoPool = JSON.parse(fs.readFileSync(path.join(repoClientDir, 'assets', 'objects-pool.json'), 'utf8'));
          const arm = (repoPool.objects || []).find(o => o && o.id === 'armchair');
          if (arm) {
            poolDoc.objects = [...poolDoc.objects, arm];
            await storage.set('objects-pool.json', poolDoc);
            seeded.push('objects-pool.json#armchair');
          }
        } catch (e) { console.error('[roomAssets] migración sillón (pool) falló:', e.message); }
      }
      const venueDoc = await storage.get('rooms/venue.json').catch(() => null);
      if (venueDoc && Array.isArray(venueDoc.decoration) && !venueDoc.decoration.some(d => d && d.spriteId === 'armchair')) {
        const chairs = [
          { spriteId: 'armchair', x: 12, y: 11, dir: 's' },
          { spriteId: 'armchair', x: 7, y: 10, dir: 's' },
          { spriteId: 'armchair', x: 17, y: 10, dir: 's' },
        ];
        venueDoc.decoration = [...venueDoc.decoration, ...chairs];
        await storage.set('rooms/venue.json', venueDoc);
        seeded.push('rooms/venue.json#armchair');
      }
    } catch (e) {
      console.error('[roomAssets] migración sillones falló:', e.message);
    }
    // ── migración idempotente (pared + arcade, etapa 11): mismos criterios que sillones ──
    try {
      const poolDoc2 = await storage.get('objects-pool.json').catch(() => null);
      if (poolDoc2 && Array.isArray(poolDoc2.objects)) {
        const repoPool = JSON.parse(fs.readFileSync(path.join(repoClientDir, 'assets', 'objects-pool.json'), 'utf8'));
        const extras = (repoPool.objects || []).filter(o => o && (o.id === 'pared' || o.id === 'arcade'));
        const missing = extras.filter(extra => !poolDoc2.objects.some(o => o && o.id === extra.id));
        if (missing.length) {
          poolDoc2.objects = [...poolDoc2.objects, ...missing];
          await storage.set('objects-pool.json', poolDoc2);
          seeded.push(...missing.map(m => 'objects-pool.json#' + m.id));
        }
      }
      const venueDoc2 = await storage.get('rooms/venue.json').catch(() => null);
      if (venueDoc2 && Array.isArray(venueDoc2.decoration)) {
        let dirty = false;
        const decor = [...venueDoc2.decoration];
        if (!decor.some(d => d && d.spriteId === 'pared')) {
          decor.push({ spriteId: 'pared', x: 16, y: 0, layer: 'wall' });
          seeded.push('rooms/venue.json#pared');
          dirty = true;
        }
        if (!decor.some(d => d && d.spriteId === 'arcade')) {
          decor.push({ spriteId: 'arcade', x: 18, y: 16 });
          seeded.push('rooms/venue.json#arcade');
          dirty = true;
        }
        if (dirty) {
          venueDoc2.decoration = decor;
          await storage.set('rooms/venue.json', venueDoc2);
        }
      }
    } catch (e) {
      console.error('[roomAssets] migración pared/arcade falló:', e.message);
    }
    // ── migración idempotente (etapa 15): «boletería» de La Calle (interaction 'booth') ──
    // La boletería donde se canjea la entrada pasa de sprite procedural del cliente a objeto
    // editable del pool (hecha de píxeles). Sembramos el objeto (si falta) y la colocamos en la
    // calle en (2,2) — donde antes vivía la ventanita fija — sin pisar ediciones del admin.
    try {
      const poolDoc3 = await storage.get('objects-pool.json').catch(() => null);
      if (poolDoc3 && Array.isArray(poolDoc3.objects)) {
        const repoPool3 = JSON.parse(fs.readFileSync(path.join(repoClientDir, 'assets', 'objects-pool.json'), 'utf8'));
        const bol = (repoPool3.objects || []).find(o => o && o.id === 'boleteria');
        if (bol && !poolDoc3.objects.some(o => o && o.id === 'boleteria')) {
          poolDoc3.objects = [...poolDoc3.objects, bol];
          await storage.set('objects-pool.json', poolDoc3);
          seeded.push('objects-pool.json#boleteria');
        }
      }
      const streetDoc = await storage.get('rooms/street.json').catch(() => null);
      if (streetDoc && Array.isArray(streetDoc.decoration) && !streetDoc.decoration.some(d => d && d.spriteId === 'boleteria')) {
        streetDoc.decoration = [...streetDoc.decoration, { spriteId: 'boleteria', x: 2, y: 2 }];
        await storage.set('rooms/street.json', streetDoc);
        seeded.push('rooms/street.json#boleteria');
      }
    } catch (e) { console.error('[roomAssets] migración boletería falló:', e.message); }
    // ── migración idempotente (etapa 12): «pared» del muro norte al OESTE ──
    // el LED público quedó tapado por el TV 3×; se muda al muro oeste (x=0) a mitad de altura.
    // Sólo mueve la posición sembrada por defecto (16,0) — las ediciones del admin se respetan.
    try {
      const venueDoc3 = await storage.get('rooms/venue.json').catch(() => null);
      if (venueDoc3 && Array.isArray(venueDoc3.decoration)) {
        const rows = Math.max(6, Number(venueDoc3?.grid?.rows) || 20);
        let dirty = false;
        const decor = venueDoc3.decoration.map(d => {
          if (d && d.spriteId === 'pared' && Number(d.x) === 16 && Number(d.y) === 0 && (d.layer || 'wall') === 'wall') {
            dirty = true;
            seeded.push('rooms/venue.json#pared→oeste');
            return { ...d, x: 0, y: Math.floor(rows / 2), layer: 'wall' };
          }
          return d;
        });
        if (dirty) {
          venueDoc3.decoration = decor;
          await storage.set('rooms/venue.json', venueDoc3);
        }
      }
    } catch (e) {
      console.error('[roomAssets] migración pared→oeste falló:', e.message);
    }
    // ── migración idempotente (etapa 13): máquina «DNAVE64» en el pool y en el venue ──
    // Juego C64 completo servido desde client/games/dnave64.html; interacción 'arcade'.
    // El pool gana el objeto; el venue gana UNA máquina (al lado del arcade original)
    // sólo si no hay ninguna. Respeta ediciones del admin (no toca lo existente).
    try {
      const poolDoc3 = await storage.get('objects-pool.json').catch(() => null);
      if (poolDoc3 && Array.isArray(poolDoc3.objects)) {
        const repoPool = JSON.parse(fs.readFileSync(path.join(repoClientDir, 'assets', 'objects-pool.json'), 'utf8'));
        const def = (repoPool.objects || []).find(o => o && o.id === 'arcade_dnave64');
        if (def && !poolDoc3.objects.some(o => o && o.id === 'arcade_dnave64')) {
          poolDoc3.objects = [...poolDoc3.objects, def];
          await storage.set('objects-pool.json', poolDoc3);
          seeded.push('objects-pool.json#arcade_dnave64');
        }
      }
      const venueDoc4 = await storage.get('rooms/venue.json').catch(() => null);
      if (venueDoc4 && Array.isArray(venueDoc4.decoration)) {
        const decor = [...venueDoc4.decoration];
        if (!decor.some(d => d && d.spriteId === 'arcade_dnave64')) {
          const tiles = Array.isArray(venueDoc4.tiles) ? venueDoc4.tiles : [];
          const occupied = new Set(decor.filter(d => d && Number.isFinite(d.x) && Number.isFinite(d.y)).map(d => `${d.x | 0},${d.y | 0}`));
          const blocked = new Set(tiles.filter(t => t && t.walkable === false).map(t => `${t.x | 0},${t.y | 0}`));
          const anchorM = decor.find(d => d && d.spriteId === 'arcade') || { x: 18, y: 16 };
          const ax = Number(anchorM.x) | 0, ay = Number(anchorM.y) | 0;
          let best = null;
          for (let r = 1; r <= 8 && !best; r++) {
            const cands = [];
            for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue; // anillo
              cands.push({ x: ax + dx, y: ay + dy });
            }
            cands.sort((a, b) => (Math.abs(a.y - ay) - Math.abs(b.y - ay)) || (Math.abs(a.x - ax) - Math.abs(b.x - ax)) || (a.y - b.y) || (a.x - b.x));
            for (const c of cands) {
              if (c.x <= 0 || c.y <= 0) continue; // muros (oeste/norte) quedan libres
              const key = `${c.x},${c.y}`;
              if (occupied.has(key) || blocked.has(key)) continue;
              best = c; break;
            }
          }
          if (best) {
            decor.push({ spriteId: 'arcade_dnave64', x: best.x, y: best.y });
            venueDoc4.decoration = decor;
            await storage.set('rooms/venue.json', venueDoc4);
            seeded.push(`rooms/venue.json#arcade_dnave64@${best.x},${best.y}`);
          } else {
            seeded.push('rooms/venue.json#arcade_dnave64→(sin hueco; ubicalo desde el editor)');
          }
        }
      }
    } catch (e) {
      console.error('[roomAssets] migración DNAVE64 falló:', e.message);
    }
    return seeded;
  }

  /** Carga todo a la caché de memoria (tras seed y tras cada save). */
  async function loadAll() {
    for (const roomId of ['street', 'venue']) {
      try { layoutCache.set(roomId, (await storage.get(`rooms/${roomId}.json`)) || null); } catch { layoutCache.set(roomId, null); }
    }
    try {
      const pool = (await storage.get('objects-pool.json')) || null;
      poolCache.doc = pool;
      poolCache.defs = new Map((pool?.objects || []).map(o => [o.id, o]));
    } catch {
      poolCache.doc = null;
      poolCache.defs = new Map();
    }
  }

  const getLayout = roomId => layoutCache.get(roomId) ?? null;
  const getPool = () => poolCache.doc;
  const getPoolDefs = () => poolCache.defs;

  // ── validación de layouts ──────────────────────────
  function validateLayout(roomId, body) {
    const errors = [];
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { errors: ['el layout debe ser un objeto'], clean: null };
    const clean = { schemaVersion: 1, id: roomId };
    if (body.id && body.id !== roomId) errors.push(`id: el layout es de «${body.id}» y se está guardando en «${roomId}»`);

    // nombre (opcional, decorativo)
    if (body.name !== undefined) {
      const name = String(body.name || '').trim();
      if (name) clean.name = name.slice(0, 80);
    }
    // surfaces (forward-compat: array, pasa tal cual, máx 32)
    if (body.surfaces !== undefined) {
      if (!Array.isArray(body.surfaces)) errors.push('surfaces: debe ser un array');
      else clean.surfaces = body.surfaces.slice(0, 32);
    }

    // tema
    const theme = body.theme && typeof body.theme === 'object' ? body.theme : null;
    if (!theme) {
      errors.push('theme: falta (floorSprite, floorColor, wallColor, ambientTint, ambientStrength)');
    } else {
      const floorSprite = String(theme.floorSprite || '');
      if (!FLOOR_SPRITES.has(floorSprite)) errors.push(`theme.floorSprite: «${floorSprite}» no es un sprite de piso válido (${[...FLOOR_SPRITES].join(', ')})`);
      const colors = {};
      for (const k of ['floorColor', 'wallColor', 'ambientTint']) {
        const v = String(theme[k] || '');
        if (!HEX.test(v)) errors.push(`theme.${k}: color inválido (#rgb o #rrggbb)`);
        else colors[k] = v.toLowerCase();
      }
      const ambientStrength = Number(theme.ambientStrength);
      if (!Number.isFinite(ambientStrength) || ambientStrength < 0 || ambientStrength > 1) errors.push('theme.ambientStrength: número 0..1');
      if (errors.length === 0) clean.theme = { floorSprite, ...colors, ambientStrength };
    }

    // tiles explícitos (pista de baile); fuera de grilla los ignora el consumidor
    const tiles = Array.isArray(body.tiles) ? body.tiles : [];
    if (tiles.length > MAX_TILES) errors.push(`tiles: máximo ${MAX_TILES}`);
    const cleanTiles = [];
    tiles.slice(0, MAX_TILES).forEach((t, i) => {
      const x = Number(t?.x), y = Number(t?.y);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 255 || y > 255) { errors.push(`tiles[${i}]: x/y enteros 0..255`); return; }
      const spriteId = String(t?.spriteId || '');
      if (!FLOOR_SPRITES.has(spriteId)) { errors.push(`tiles[${i}].spriteId: «${spriteId}» no es válido`); return; }
      cleanTiles.push({ x, y, spriteId, walkable: t?.walkable !== false });
    });
    clean.tiles = cleanTiles;

    // decoración (referencia al pool)
    const decoration = Array.isArray(body.decoration) ? body.decoration : [];
    if (decoration.length > MAX_DECOR) errors.push(`decoration: máximo ${MAX_DECOR}`);
    const cleanDecor = [];
    const poolDefs = poolCache.defs;
    decoration.slice(0, MAX_DECOR).forEach((d, i) => {
      const x = Number(d?.x), y = Number(d?.y);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 255 || y > 255) { errors.push(`decoration[${i}]: x/y enteros 0..255`); return; }
      const spriteId = String(d?.spriteId || '');
      if (!poolDefs.has(spriteId)) { errors.push(`decoration[${i}].spriteId: «${spriteId}» no está en el pool`); return; }
      const item = { x, y, spriteId };
      if (d?.layer !== undefined) {
        const layer = String(d.layer);
        if (!LAYERS.has(layer)) { errors.push(`decoration[${i}].layer: «${layer}» no vale (${[...LAYERS].join(', ')})`); return; }
        item.layer = layer;
      }
      if (d?.dir !== undefined) {
        const dir = String(d.dir).toLowerCase();
        if (!['n', 's', 'e', 'w'].includes(dir)) { errors.push(`decoration[${i}].dir: «${dir}» no vale (n|s|e|w)`); return; }
        item.dir = dir;
      }
      if (d?.depth !== undefined) {
        if (!isValidDepth(d.depth)) { errors.push(`decoration[${i}].depth: «${d.depth}» no vale (floor|sorted|front)`); return; }
        item.depth = d.depth;
      }
      cleanDecor.push(item);
    });
    clean.decoration = cleanDecor;

    // spawns
    const spawns = Array.isArray(body.spawns) ? body.spawns : [];
    if (spawns.length > MAX_SPAWNS) errors.push(`spawns: máximo ${MAX_SPAWNS}`);
    const cleanSpawns = [];
    spawns.slice(0, MAX_SPAWNS).forEach((s, i) => {
      const x = Number(s?.x), y = Number(s?.y);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 255 || y > 255) { errors.push(`spawns[${i}]: x/y enteros 0..255`); return; }
      cleanSpawns.push({ x, y });
    });
    clean.spawns = cleanSpawns;

    if (errors.length) return { errors, clean: null };
    return { errors: [], clean };
  }

  // ── validación del pool ────────────────────────────
  function validatePool(body) {
    const errors = [];
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { errors: ['el pool debe ser un objeto'], clean: null };
    const pixelSize = Number(body.pixelSize);
    if (!Number.isInteger(pixelSize) || pixelSize < 1 || pixelSize > 16) errors.push('pixelSize: entero 1..16');
    const objects = Array.isArray(body.objects) ? body.objects : null;
    if (!objects) errors.push('objects: falta el array');
    if (objects && objects.length > MAX_OBJECTS) errors.push(`objects: máximo ${MAX_OBJECTS}`);
    const seen = new Set();
    const cleanObjects = [];
    (objects || []).slice(0, MAX_OBJECTS).forEach((o, i) => {
      const id = String(o?.id || '');
      if (!POOL_ID.test(id)) { errors.push(`objects[${i}].id: «${id}» inválido (a-z 0-9 _ -, máx 48)`); return; }
      if (seen.has(id)) { errors.push(`objects[${i}].id: «${id}» duplicado`); return; }
      seen.add(id);
      const width = Number(o?.width), height = Number(o?.height);
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 32 || height > 32) { errors.push(`«${id}»: width/height enteros 1..32`); return; }
      // modo imagen (0.9.10): gráfico PNG subido en lugar de pixel art. El PNG debe
      // existir en uploads (se sube primero desde el editor) y width/height deben
      // coincidir con sus dimensiones reales. palette/pixels pasan a ser opcionales
      // (si vienen, se validan igual y se conservan: permiten volver a pixel art).
      let imageMode = false;
      if (o?.image !== undefined) {
        const url = String(o.image).trim();
        if (!IMAGE_URL_OK.test(url)) { errors.push(`«${id}»: image debe ser un /assets/uploads/img-<hex>.png subido desde el editor`); return; }
        if (!UPLOAD_DIR) { errors.push(`«${id}»: image sin UPLOAD_DIR configurado`); return; }
        let file;
        try {
          file = fs.readFileSync(path.join(UPLOAD_DIR, path.basename(url)));
        } catch {
          errors.push(`«${id}»: image no existe en uploads (subilo primero desde el editor)`); return;
        }
        let meta;
        try {
          meta = parsePng(file);
        } catch {
          errors.push(`«${id}»: image corrupto en uploads (volvé a subirlo)`); return;
        }
        if (meta.width !== width || meta.height !== height) { errors.push(`«${id}»: width/height (${width}×${height}) no coinciden con el PNG (${meta.width}×${meta.height})`); return; }
        imageMode = true;
      }
      const palette = Array.isArray(o?.palette) ? o.palette : null;
      const pixels = Array.isArray(o?.pixels) ? o.pixels : null;
      if (!imageMode) {
        if (!palette || palette.length < 1 || palette.length > 64) { errors.push(`«${id}»: palette de 1..64 colores`); return; }
        if (!pixels || pixels.length !== height || pixels.some(r => !Array.isArray(r) || r.length !== width)) { errors.push(`«${id}»: pixels debe ser height filas × width columnas`); return; }
      } else if ((palette && !pixels) || (!palette && pixels)) {
        errors.push(`«${id}»: en modo imagen, palette y pixels van juntos o no van`); return;
      }
      const layer = LAYERS.has(String(o?.layer)) ? String(o.layer) : 'above_floor';
      const clean = { id, name: String(o?.name || id).slice(0, 40), width, height, layer };
      if (imageMode) clean.image = String(o.image).trim();
      if (palette) {
        const cleanPalette = [];
        let paletteOk = palette.length >= 1 && palette.length <= 64;
        if (paletteOk) for (const c of palette) {
          if (c === '-1') cleanPalette.push('-1');
          else if (typeof c === 'string' && HEX.test(c)) cleanPalette.push(c.toLowerCase());
          else { paletteOk = false; break; }
        }
        if (!paletteOk) { errors.push(`«${id}»: paleta inválida (colores #hex o '-1')`); return; }
        clean.palette = cleanPalette;
        if (pixels) {
          const maxIdx = cleanPalette.length - 1;
          // En modo imagen los pixels son un respaldo del pixel art anterior: pueden tener
          // otras dimensiones que el PNG; se valida grilla rectangular e índices en rango.
          const expH = imageMode ? pixels.length : height;
          const expW = imageMode ? (Array.isArray(pixels[0]) ? pixels[0].length : -1) : width;
          let pixelsOk = pixels.length > 0 && expW > 0 && pixels.length === expH && !pixels.some(r => !Array.isArray(r) || r.length !== expW);
          if (pixelsOk) for (const row of pixels) for (const pv of row) {
            if (!Number.isInteger(pv) || pv < -1 || pv > maxIdx) { pixelsOk = false; break; }
          }
          if (!pixelsOk) { errors.push(imageMode ? `«${id}»: pixels de respaldo inválidos (grilla rectangular, índices -1..${maxIdx})` : `«${id}»: pixels inválidos (height filas × width columnas, índices -1..${maxIdx})`); return; }
          clean.pixels = pixels.map(r => [...r]);
        }
      }
      if (o?.walkable !== undefined) clean.walkable = o.walkable === true; // missing = se puede pisar (convención v2)
      else clean.walkable = true;
      if (o?.seat === true) clean.seat = true; // asiento interactivo (sillón)
      if (o?.glow === true) clean.glow = true; // brillo decorativo (checkbox «Brilla» del editor; ausente/false = sin brillo)
      // ajustes del brillo (0.9.9, sliders en objetos.html): se validan si vienen y se
      // conservan aunque glow no esté tildado (el editor preserva el ajuste al destildar).
      if (o?.glowColor !== undefined) {
        const gc = String(o.glowColor).trim().toLowerCase();
        if (!/^#([0-9a-f]{6}|[0-9a-f]{3})$/.test(gc)) errors.push(`«${id}»: glowColor debe ser #hex (3 o 6 dígitos)`);
        else clean.glowColor = gc;
      }
      for (const [k, lo, hi] of [['glowSpread', 0.5, 2.5], ['glowIntensity', 0, 1], ['glowSoft', 0, 1], ['glowLift', -1, 1]]) {
        if (o?.[k] !== undefined) {
          const v = Number(o[k]);
          if (!Number.isFinite(v) || v < lo || v > hi) errors.push(`«${id}»: ${k} número ${lo}..${hi}`);
          else clean[k] = Math.round(v * 100) / 100;
        }
      }
      // orden de horneado (0.9.10): z mayor = se dibuja encima dentro de la decoración.
      // 0 = default y no se persiste (igual que los flags en false).
      if (o?.z !== undefined) {
        const z = Number(o.z);
        if (!Number.isInteger(z) || z < -99 || z > 99) errors.push(`«${id}»: z entero -99..99`);
        else if (z !== 0) clean.z = z;
      }
      // capa frontal (0.9.10, legado): equivale a depth front (0.10.0: vivo, sobre los avatares).
      if (o?.drawInFront === true) clean.drawInFront = true;
      // profundidad (0.10.0): ausente = por regla. Misma forma que valida el cliente.
      if (o?.depth !== undefined) {
        if (!isValidDepth(o.depth)) errors.push(`«${id}»: depth debe ser floor|sorted|front`);
        else clean.depth = o.depth;
      }
      // huella en celdas (0.10.0): ausente = 1×1. Misma forma que valida el cliente.
      if (o?.footprint !== undefined) {
        if (!isValidFootprint(o.footprint)) errors.push(`«${id}»: footprint debe ser {w,h} enteros 1..8`);
        else clean.footprint = { w: o.footprint.w, h: o.footprint.h };
      }
      // interactividad (interactivos de sala): 'wall' = pizarra de mensajes · 'arcade' = abre URL del juego
      let interactionKind = null;
      if (o?.interaction !== undefined) {
        const kind = String(o.interaction);
        if (!INTERACTIONS.has(kind)) errors.push(`«${id}»: interaction «${kind}» inválida (wall|arcade|booth)`);
        else { clean.interaction = kind; interactionKind = kind; }
      }
      // config del LED de la pantalla de mensajes (solo interaction «wall»)
      if (o?.led !== undefined) {
        if (interactionKind !== 'wall') {
          errors.push(`«${id}»: led solo vale en objetos con interaction «wall»`);
        } else {
          const led = o.led && typeof o.led === 'object' && !Array.isArray(o.led) ? o.led : null;
          if (!led) {
            errors.push(`«${id}»: led debe ser un objeto { scrollDir, font, stack, lightColor, lightType }`);
          } else {
            const LED_DIRS = new Set(['rtl', 'ltr']);
            const LED_FONTS = new Set(['retro', 'mono', 'block', 'serif']);
            const LED_TYPES = new Set(['dot', 'bar', 'neon']);
            const scrollDir = LED_DIRS.has(String(led.scrollDir)) ? String(led.scrollDir) : 'rtl';
            const font = LED_FONTS.has(String(led.font)) ? String(led.font) : 'retro';
            const lightType = LED_TYPES.has(String(led.lightType)) ? String(led.lightType) : 'dot';
            const stack = Math.trunc(Number(led.stack));
            if (!Number.isInteger(stack) || stack < 1 || stack > 4) {
              errors.push(`«${id}»: led.stack entero 1..4`);
            } else {
              const rawColor = String(led.lightColor ?? '').trim().toLowerCase();
              if (!/^#([0-9a-f]{6}|[0-9a-f]{3})$/.test(rawColor)) {
                errors.push(`«${id}»: led.lightColor debe ser #hex (3 o 6 dígitos)`);
              } else {
                clean.led = { scrollDir, font, stack, lightColor: rawColor, lightType };
              }
            }
          }
        }
      }
      // URL del juego del arcade (http(s) absoluta o path del propio sitio)
      if (o?.url !== undefined) {
        const url = String(o.url).trim();
        if (url.length > 512 || !URL_OK.test(url)) errors.push(`«${id}»: url inválida (http(s):// o /, máx 512)`);
        else clean.url = url;
      }
      // forward-compatible con el contrato (anchors): pasa tal cual
      // (drawInFront dejó de ser passthrough en 0.9.10: ahora se valida arriba)
      for (const k of ['anchors']) {
        if (o?.[k] !== undefined) clean[k] = o[k];
      }
      cleanObjects.push(clean);
    });
    if (errors.length) return { errors, clean: null };
    return { errors: [], clean: { pixelSize: Number.isInteger(pixelSize) ? pixelSize : 6, objects: cleanObjects } };
  }

  async function saveLayout(roomId, clean) {
    await storage.set(`rooms/${roomId}.json`, clean);
    layoutCache.set(roomId, clean); // síncrono: A* lo ve al instante
    return clean;
  }

  async function savePool(clean) {
    await storage.set('objects-pool.json', clean);
    poolCache.doc = clean;
    poolCache.defs = new Map(clean.objects.map(o => [o.id, o]));
    return clean;
  }

  return { seedIfMissing, loadAll, getLayout, getPool, getPoolDefs, validateLayout, validatePool, saveLayout, savePool };
}
