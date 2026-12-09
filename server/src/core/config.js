/* Gestor de configuración:
   - defaults embebidos (config.defaults.json) ← referencia de la sección 10.5 del contrato
   - overrides persistidos en storage ('config') con versionado (configVersion++ por save)
   - validación contra config.schema.json (dos capas: acá el servidor es autoridad)
   - topes duros por encima de cualquier valor de config (HARD_MAX_*)
   - historial de las últimas 10 versiones + rollback */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', '..');

const HARD_MAX_VENUE = Math.max(1, Number(process.env.HARD_MAX_VENUE) || 150);
const HARD_MAX_STREET = Math.max(1, Number(process.env.HARD_MAX_STREET) || 300);

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (fallback !== undefined) return fallback;
    throw e;
  }
};

function deepMerge(base, over) {
  if (over === undefined) return base;
  if (Array.isArray(base) || Array.isArray(over) || typeof base !== 'object' || typeof over !== 'object' || !base || !over) {
    return over;
  }
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = deepMerge(base[k], over[k]);
  return out;
}

function getPath(obj, dotted) {
  return dotted.split('.').reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : undefined), obj);
}

const SCREEN_PATH = 'rooms.venue.screen';
const YT_ID = '[A-Za-z0-9_-]{11}';

/** Normaliza un youtubeId: acepta el ID suelto o una URL de YouTube; devuelve { ok, value }. */
function normalizeYoutubeId(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, value: '' };
  if (new RegExp('^' + YT_ID + '$').test(s)) return { ok: true, value: s };
  const m = s.match(new RegExp('(?:youtube(?:-nocookie)?\\.com/(?:watch\\?[^#]*v=|shorts/|embed/|live/)|youtu\\.be/)(' + YT_ID + ')'));
  if (m) return { ok: true, value: m[1] };
  return { ok: false };
}

/** Aplica la normalización de youtubeId dentro de un bloque de values; devuelve lista de errores. */
function normalizeScreenValues(values) {
  const errs = [];
  const target = getPath(values, SCREEN_PATH);
  if (target && target.youtubeId !== undefined) {
    const r = normalizeYoutubeId(target.youtubeId);
    if (!r.ok) errs.push('rooms.venue.screen.youtubeId: ID o URL de YouTube inválida (11 caracteres)');
    else target.youtubeId = r.value;
  }
  return errs;
}

/** Si el video cambió (o la pantalla se re-encendió), el servidor sella startedAt: todos arrancan desde ahí. */
function stampScreenStart(currentValues, merged) {
  const prev = getPath(currentValues, SCREEN_PATH) || {};
  const next = getPath(merged, SCREEN_PATH);
  if (!next) return;
  const idChanged = (next.youtubeId ?? '') !== (prev.youtubeId ?? '');
  const reEnabled = !!next.enabled && !prev.enabled;
  if (idChanged || reEnabled) merged.rooms.venue.screen.startedAt = Date.now();
}
function setPath(obj, dotted, value) {
  const keys = dotted.split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    cur = cur[keys[i]] ??= {};
  }
  cur[keys[keys.length - 1]] = value;
}

const HEX = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3}|[0-9a-fA-F]{8})$/;
const ENUM_VALUES = {}; // reservado para enums declarados en el schema

function validateValue(def, value, field) {
  switch (def.type) {
    case 'integer': {
      const n = Number(value);
      if (!Number.isFinite(n) || !Number.isInteger(n)) return `${field}: se esperaba un entero`;
      if (def.min !== undefined && n < def.min) return `${field}: mínimo ${def.min}`;
      if (def.max !== undefined && n > def.max) return `${field}: máximo ${def.max}`;
      return { value: n };
    }
    case 'number': {
      const n = Number(value);
      if (!Number.isFinite(n)) return `${field}: se esperaba un número`;
      if (def.min !== undefined && n < def.min) return `${field}: mínimo ${def.min}`;
      if (def.max !== undefined && n > def.max) return `${field}: máximo ${def.max}`;
      return { value: n };
    }
    case 'boolean':
      if (typeof value !== 'boolean') return `${field}: se esperaba booleano`;
      return { value };
    case 'string': {
      if (typeof value !== 'string') return `${field}: se esperaba texto`;
      if (def.minLength !== undefined && value.trim().length < def.minLength) {
        return `${field}: mínimo ${def.minLength} caracteres`;
      }
      const maxLen = def.maxLength ?? 10000;
      return { value: value.slice(0, maxLen) };
    }
    case 'enum': {
      if (typeof value !== 'string' || !(def.options || ENUM_VALUES[field] || []).includes(value)) {
        return `${field}: valor fuera de enum`;
      }
      return { value };
    }
    case 'color':
      if (typeof value !== 'string' || !HEX.test(value)) return `${field}: color inválido (#rgb, #rrggbb o #rrggbbaa)`;
      return { value: value.toLowerCase() };
    case 'stringList': {
      if (!Array.isArray(value)) return `${field}: se esperaba una lista de textos`;
      if (value.length > 500) return `${field}: máximo 500 entradas`;
      const clean = value.map(v => String(v).trim()).filter(Boolean).slice(0, 500).map(v => v.slice(0, 200));
      return { value: clean };
    }
    default:
      return `${field}: tipo desconocido «${def.type}»`;
  }
}

export function createConfigManager(storage, { onSave } = {}) {
  const defaults = readJson(path.join(SERVER_DIR, 'config.defaults.json'));
  const schema = readJson(path.join(SERVER_DIR, 'config.schema.json'));
  const fields = schema.fields || {};

  let stored = null;   // { schemaVersion, version, updatedAt, ...values }
  let current = null;  // merged effective config (plain values)

  const applyHardCaps = cfg => {
    cfg.capacity = cfg.capacity || {};
    cfg.capacity.venue = Math.min(Math.max(1, cfg.capacity.venue ?? 150), HARD_MAX_VENUE);
    cfg.capacity.street = Math.min(Math.max(1, cfg.capacity.street ?? 300), HARD_MAX_STREET);
    return cfg;
  };

  const mergeValues = (base, extra) => {
    const merged = deepMerge(deepMerge({}, defaults), extra || {});
    delete merged.schemaVersion; delete merged.version; delete merged.updatedAt;
    return applyHardCaps(merged);
  };

  async function init() {
    stored = await storage.get('config.json');
    if (stored && typeof stored === 'object') {
      current = mergeValues(defaults, stored);
      current.__version = Number(stored.version) || 1;
      // backfill: la línea base (v1, valores por defecto) debe existir en el historial
      // para que «rollback a v1» siempre tenga a dónde volver.
      try {
        if (!(await storage.get('config-history/v1.json'))) {
          const base = deepMerge({}, defaults);
          await storage.set('config-history/v1.json', { schemaVersion: 1, version: 1, updatedAt: Date.now(), ...base });
        }
      } catch { /* el historial no es crítico */ }
    } else {
      // primer arranque: persistir la línea base como v1 para que el historial arranque completo
      current = mergeValues(defaults, null);
      current.__version = 1;
      try {
        await persistVersioned(deepMerge({}, defaults), 1);
        stored = { schemaVersion: 1, version: 1, ...deepMerge({}, defaults) };
      } catch (e) {
        console.error('[config] no se pudo persistir la línea base v1:', e);
      }
    }
    // migración idempotente: audio.upload (permiso propio de subida para DJs/Artistas).
    // El config guardado pisa al default con arrays enteros, así que los roles ya
    // persistidos no verían el cap agregado al default — se agrega acá una sola vez.
    try {
      const roles = current.roles || {};
      const patch = {};
      for (const rid of ['dj', 'artist']) {
        const caps = Array.isArray(roles[rid]?.caps) ? roles[rid].caps : null;
        if (caps && !caps.includes('audio.upload')) patch[rid] = [...caps, 'audio.upload'];
      }
      if (Object.keys(patch).length) {
        const merged = JSON.parse(JSON.stringify(current));
        delete merged.__version;
        for (const [rid, caps] of Object.entries(patch)) {
          merged.roles[rid] = { ...(merged.roles[rid] || {}), caps };
        }
        const version = (current.__version || 1) + 1;
        await persistVersioned(merged, version);
        stored = { schemaVersion: 1, version, ...merged };
        current = mergeValues(defaults, stored);
        current.__version = version;
        console.log('[config] migración: audio.upload → roles', Object.keys(patch).join(', '), `(v${version})`);
      }
    } catch (e) {
      console.error('[config] migración audio.upload falló (los defaults igual la incluyen):', e.message);
    }
    // migración idempotente (etapa 14): chat.read_all para moderadores — leen TODO el chat, sin rango.
    // El config guardado pisa defaults con arrays enteros → el cap agregado al default no llega solo.
    try {
      const roles = current.roles || {};
      const caps = Array.isArray(roles.moderator?.caps) ? roles.moderator.caps : null;
      if (caps && !caps.includes('chat.read_all')) {
        const merged = JSON.parse(JSON.stringify(current));
        delete merged.__version;
        merged.roles.moderator = { ...(merged.roles.moderator || {}), caps: [...caps, 'chat.read_all'] };
        const version = (current.__version || 1) + 1;
        await persistVersioned(merged, version);
        stored = { schemaVersion: 1, version, ...merged };
        current = mergeValues(defaults, stored);
        current.__version = version;
        console.log('[config] migración: chat.read_all → rol moderator', `(v${version})`);
      }
    } catch (e) {
      console.error('[config] migración chat.read_all falló (los defaults igual la incluyen):', e.message);
    }
    // migración idempotente (etapa 14): actions.danceDurationMs quedó obsoleto — las acciones son toggles.
    try {
      const act = current.actions;
      if (act && Object.prototype.hasOwnProperty.call(act, 'danceDurationMs')) {
        const merged = JSON.parse(JSON.stringify(current));
        delete merged.__version;
        delete merged.actions.danceDurationMs;
        const version = (current.__version || 1) + 1;
        await persistVersioned(merged, version);
        stored = { schemaVersion: 1, version, ...merged };
        current = mergeValues(defaults, stored);
        current.__version = version;
        console.log('[config] migración: actions.danceDurationMs eliminado (acciones toggle)', `(v${version})`);
      }
    } catch (e) {
      console.error('[config] migración danceDurationMs falló (el schema ya no lo expone):', e.message);
    }
    // migración idempotente (0.9.10): placeholder del chat sin el "(se escucha a 3 bloques)".
    // Solo toca el valor si es EXACTAMENTE el default viejo (una edición del admin se respeta).
    try {
      if (current.ui?.strings?.chatPlaceholder === 'Escribí algo… (se escucha a 3 bloques)') {
        const merged = JSON.parse(JSON.stringify(current));
        delete merged.__version;
        merged.ui = merged.ui || {};
        merged.ui.strings = { ...(merged.ui.strings || {}), chatPlaceholder: 'Escribí algo…' };
        const version = (current.__version || 1) + 1;
        await persistVersioned(merged, version);
        stored = { schemaVersion: 1, version, ...merged };
        current = mergeValues(defaults, stored);
        current.__version = version;
        console.log('[config] migración: chatPlaceholder sin el alcance entre paréntesis', `(v${version})`);
      }
    } catch (e) {
      console.error('[config] migración chatPlaceholder falló (el default igual la incluye):', e.message);
    }
    // migración idempotente: pantalla gigante 3× el muro (etapa 12, «Fix: TV 3× alto del muro»).
    // - scalePct (10–100, 100 = 3× wallHeightUnits) reemplaza a widthTiles/heightUnits/elevationUnits:
    //   la pantalla es SIEMPRE 16:9, apoyada en el piso, sobresaliendo por encima del muro.
    // - las instalaciones existentes (con las claves viejas) pasan a scalePct=100 y se re-centran.
    try {
      const screen = current.rooms?.venue?.screen;
      if (screen) {
        const TILE_W_ = 64, TILE_H_ = 32, WALL_H_ = Math.round(TILE_W_ * 1.55);
        const distTile = Math.hypot(TILE_W_ / 2, TILE_H_ / 2);
        const wallUnits = Math.max(1, Number(current.rooms?.venue?.grid?.wallHeightUnits) || 8);
        const cols = Math.max(1, Number(current.rooms?.venue?.grid?.cols) || 24);
        const unitPx = WALL_H_ / wallUnits;
        const K = (distTile * 9 / 16) / unitPx; // tiles ↔ unidades de alto a 16:9
        const r2 = v => Math.round(v * 100) / 100;
        const hasLegacy = ['widthTiles', 'heightUnits', 'elevationUnits'].some(k => Object.prototype.hasOwnProperty.call(screen, k));
        const dropWall = Object.prototype.hasOwnProperty.call(screen, 'wall'); // clave obsoleta: no existe en el schema
        if (hasLegacy || dropWall) {
          const merged = JSON.parse(JSON.stringify(current));
          delete merged.__version;
          const scr = merged.rooms.venue.screen || {};
          delete scr.widthTiles; delete scr.heightUnits; delete scr.elevationUnits; delete scr.wall;
          scr.scalePct = 100; // la TV siempre arranca gigante (3× el muro) tras la migración
          // ancho efectivo a 16:9 con alto = 3× el muro → re-centrar en la sala
          const hEff = 3 * wallUnits;
          const wEff = Math.min(cols, hEff / K);
          scr.offsetTiles = Math.max(0, r2((cols - wEff) / 2));
          merged.rooms.venue.screen = scr;
          const version = (current.__version || 1) + 1;
          await persistVersioned(merged, version);
          stored = { schemaVersion: 1, version, ...merged };
          current = mergeValues(defaults, stored);
          current.__version = version;
          console.log('[config] migración: TV 3× el muro (scalePct=100, centrada)', `(v${version})`);
        }
      }
    } catch (e) {
      console.error('[config] migración TV 3× falló (el juego igual clampa en vivo):', e.message);
    }
    // migración idempotente (0.9.0): subida de módulos tracker + flags de audio.
    // OJO: se inspecciona `stored` (documento persistido), no `current`: el merge
    // con defaults ya rellena estos bloques en `current` y ocultaría un storage legado.
    // Si el bloque existe en storage (aunque sea parcial), no se toca (merge con defaults
    // completa lo que falte y ningún save posterior pisa ediciones del admin).
    try {
      const storedAudio = stored && typeof stored === 'object' ? stored.audio : null;
      const needUpload = !storedAudio || typeof storedAudio.upload !== 'object' || !storedAudio.upload;
      const needTracker = !storedAudio || typeof storedAudio.tracker !== 'object' || !storedAudio.tracker;
      if (needUpload || needTracker) {
        const merged = JSON.parse(JSON.stringify(current));
        delete merged.__version;
        merged.audio = merged.audio || {};
        if (needUpload) merged.audio.upload = JSON.parse(JSON.stringify(defaults.audio.upload));
        if (needTracker) merged.audio.tracker = JSON.parse(JSON.stringify(defaults.audio.tracker));
        const version = (current.__version || 1) + 1;
        await persistVersioned(merged, version);
        stored = { schemaVersion: 1, version, ...merged };
        current = mergeValues(defaults, stored);
        current.__version = version;
        console.log('[config] migración: audio.upload/audio.tracker agregados con defaults', `(v${version})`);
      }
    } catch (e) {
      console.error('[config] migración audio.upload/audio.tracker falló (los defaults igual aplican en vivo):', e.message);
    }
    // migración idempotente (0.9.5): radio de proximidad de los interactivos.
    // Si el bloque no existe en storage se backfillea con el default (nunca se
    // pisa un valor que el admin ya haya guardado).
    try {
      const storedInteraction = stored && typeof stored === 'object' ? stored.interaction : null;
      const needRadius = !storedInteraction || typeof storedInteraction.radius !== 'number';
      if (needRadius) {
        const merged = JSON.parse(JSON.stringify(current));
        delete merged.__version;
        merged.interaction = merged.interaction || {};
        if (needRadius) merged.interaction.radius = JSON.parse(JSON.stringify(defaults.interaction.radius));
        const version = (current.__version || 1) + 1;
        await persistVersioned(merged, version);
        stored = { schemaVersion: 1, version, ...merged };
        current = mergeValues(defaults, stored);
        current.__version = version;
        console.log('[config] migración: interaction.radius backfilleado con default', `(v${version})`);
      }
    } catch (e) {
      console.error('[config] migración interaction.radius falló (los defaults igual aplican en vivo):', e.message);
    }
    return current;
  }

  function get() {
    // copia profunda del config efectivo (sin metadatos internos)
    const { __version, ...values } = current;
    return JSON.parse(JSON.stringify(values));
  }

  function getVersion() {
    return current.__version || 1;
  }

  function listFields() {
    return fields;
  }

  /** Aplanar objetos anidados a claves punteadas ({capacity:{venue:20}} → {'capacity.venue':20}).
      Las claves que coinciden exactamente con un campo del schema ganan como hoja. */
  function flatten(obj, prefix = '', out = {}) {
    for (const [k, v] of Object.entries(obj || {})) {
      const pathKey = prefix ? `${prefix}.${k}` : k;
      const isPlainObject = v && typeof v === 'object' && !Array.isArray(v);
      if (isPlainObject && fields[pathKey]) {
        out[pathKey] = v; // un campo del schema que fuera objeto ganaría como hoja
      } else if (isPlainObject) {
        flatten(v, pathKey, out);
      } else {
        out[pathKey] = v;
      }
    }
    return out;
  }

  /** Valida un body (plano o anidado) contra el schema. Devuelve { values, errors, warnings }. */
  function validatePatch(patch) {
    const errors = [];
    const warnings = [];
    const values = {};
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { values, errors: ['body inválido: se esperaba un objeto'], warnings };
    }
    for (const [pathKey, rawValue] of Object.entries(flatten(patch))) {
      const def = fields[pathKey];
      if (!def) {
        warnings.push(`${pathKey}: campo desconocido — se ignora`);
        continue;
      }
      const result = validateValue(def, rawValue, pathKey);
      if (typeof result === 'string') {
        errors.push(result);
      } else {
        setPath(values, pathKey, result.value);
      }
    }
    return { values, errors, warnings };
  }

  async function persistVersioned(valuesObj, version) {
    const payload = { schemaVersion: 1, version, updatedAt: Date.now(), ...valuesObj };
    await storage.set('config.json', payload);
    await storage.set(`config-history/v${version}.json`, payload);
    // conservar solo las últimas 10
    try {
      const keys = await storage.list('config-history/');
      const nums = keys
        .map(k => Number(/v(\d+)\.json$/.exec(String(k))?.[1]))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
      while (nums.length > 10) {
        const victim = nums.shift();
        await storage.delete(`config-history/v${victim}.json`);
      }
    } catch { /* el historial no es crítico */ }
    return payload;
  }

  /** Guarda (merge parcial sobre los valores actuales) y versiona. Lanza si hay errores de validación. */
  async function save(patch) {
    const { values, errors, warnings } = validatePatch(patch);
    if (errors.length) {
      const err = new Error('config inválida');
      err.details = errors;
      throw err;
    }
    const normErrors = normalizeScreenValues(values);
    if (normErrors.length) {
      const err = new Error('config inválida');
      err.details = normErrors;
      throw err;
    }
    const base = get();               // valores actuales sin metadatos
    const merged = deepMerge(base, values);
    applyHardCaps(merged);
    stampScreenStart(base, merged);
    const version = (current.__version || 1) + 1;
    await persistVersioned(merged, version);
    stored = { schemaVersion: 1, version, ...merged };
    current = mergeValues(defaults, stored);
    current.__version = version;
    if (onSave) onSave({ version, config: get() });
    return { version, warnings, config: get() };
  }

  /** Reemplaza el config completo (importación). Valida todo lo conocido; ignora lo desconocido con aviso. */
  async function replaceAll(fullConfig) {
    const base = deepMerge({}, defaults);
    const errors = [];
    const warnings = [];
    for (const [pathKey, def] of Object.entries(fields)) {
      const v = getPath(fullConfig, pathKey);
      if (v === undefined) continue; // se queda con default
      const result = validateValue(def, v, pathKey);
      if (typeof result === 'string') errors.push(result);
      else setPath(base, pathKey, result.value);
    }
    const normErrors = normalizeScreenValues(base);
    if (errors.length || normErrors.length) {
      const err = new Error('config inválida');
      err.details = [...errors, ...normErrors];
      throw err;
    }
    applyHardCaps(base);
    stampScreenStart(get(), base);
    const version = (current.__version || 1) + 1;
    await persistVersioned(base, version);
    stored = { schemaVersion: 1, version, ...base };
    current = mergeValues(defaults, stored);
    current.__version = version;
    if (onSave) onSave({ version, config: get() });
    return { version, warnings, config: get() };
  }

  async function history() {
    const keys = await storage.list('config-history/');
    const out = [];
    for (const k of keys) {
      const m = /v(\d+)\.json$/.exec(String(k));
      if (!m) continue;
      const v = Number(m[1]);
      const doc = await storage.get(k);
      if (doc && Number.isFinite(v)) out.push({ version: v, updatedAt: doc.updatedAt || 0 });
    }
    return out.sort((a, b) => b.version - a.version);
  }

  async function rollback(version) {
    const doc = await storage.get(`config-history/v${Number(version)}.json`);
    if (!doc) {
      const err = new Error('versión no encontrada');
      err.statusCode = 404;
      throw err;
    }
    const { schemaVersion, version: _v, updatedAt, ...values } = doc;
    return replaceAll(values);
  }

  return {
    init,
    get,
    getVersion,
    listFields,
    validatePatch,
    save,
    replaceAll,
    history,
    rollback,
  };
}
