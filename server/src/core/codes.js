/* Gestor de códigos de entrada (etapa 4 del contrato).
   - codes.json vive SOLO en el servidor (nunca viaja al cliente).
   - Formato: [PREFIX-]XXXX-XXXX — alfabeto Crockford sin I, L, O, 0, 1 (32 símbolos).
     8 símbolos aleatorios = 40 bits; el prefijo es opcional y solo orientativo.
   - El admin genera en lote (codes visibles UNA vez, al crearlos), lista SIEMPRE
     redactado (primeros 4 + últimos 2) y puede revocar por id o por lote.
   - Canje: valida existencia → no revocado → usos disponibles → Sala NO llena
     (la capacidad se chequea ANTES de consumir: un código nunca se gasta por una puerta cerrada).
   - Usos: cada canje consume 1 uso. maxUses null = ilimitado. Persistencia inmediata
     (codes son pocos y el canje debe ser exacto). */
'use strict';

import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // Crockford sin ambiguos
const CODE_LEN = 8; // símbolos aleatorios
const MAX_PREFIX = 12;

export const normalizeCode = raw => String(raw ?? '')
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, '');

export const formatCode = normalized => {
  const core = normalized.slice(-CODE_LEN);
  const prefix = normalized.slice(0, normalized.length - CODE_LEN);
  const grouped = core.slice(0, 4) + '-' + core.slice(4);
  return prefix ? `${prefix}-${grouped}` : grouped;
};

export const redactCode = normalized => normalized.slice(0, 4) + '…' + normalized.slice(-2);

export function createCodeManager(storage, { getConfig } = {}) {
  const cfg = () => (getConfig ? getConfig() : {});
  let store = null; // { schemaVersion, codes: [] }
  let dirty = false;

  const persist = async () => {
    if (!dirty) return;
    dirty = false;
    try {
      await storage.set('codes.json', { schemaVersion: 1, savedAt: Date.now(), codes: store.codes });
    } catch (e) {
      dirty = true;
      console.error('[codes] no se pudo persistir codes.json:', e.message);
    }
  };
  const markDirty = () => { dirty = true; return persist(); };

  async function init() {
    const doc = await storage.get('codes.json');
    const codes = Array.isArray(doc?.codes) ? doc.codes : [];
    store = { schemaVersion: 1, codes };
    return codes.length;
  }

  const randomSymbols = n => {
    const bytes = crypto.randomBytes(n);
    let out = '';
    for (let i = 0; i < n; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
    return out;
  };

  /** Genera un lote. Devuelve los códigos EN CLARO (una única vez). */
  async function generate({ count, role, maxUses = 1, prefix = '', expiresAt = null }) {
    if (!store) await init();
    const roles = cfg()?.roles || {};
    if (!roles[role]) throw Object.assign(new Error('rol desconocido'), { code: 'bad_role' });
    const n = Math.floor(Number(count));
    if (!Number.isFinite(n) || n < 1 || n > 500) {
      throw Object.assign(new Error('count fuera de rango (1..500)'), { code: 'bad_count' });
    }
    const usesCap = maxUses === undefined ? 1 : (maxUses === null ? null : Math.floor(Number(maxUses)));
    if (!(usesCap === null || (Number.isFinite(usesCap) && usesCap >= 1 && usesCap <= 10000))) {
      throw Object.assign(new Error('maxUses fuera de rango (1..10000, o vacío = ilimitado)'), { code: 'bad_maxuses' });
    }
    const prefixClean = String(prefix || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, MAX_PREFIX);
    const batchId = 'b_' + crypto.randomBytes(6).toString('base64url');
    const now = Date.now();
    const created = [];
    for (let i = 0; i < n; i++) {
      let normalized;
      // reintenta hasta colisionar-free (espacio enorme; defensa en profundidad)
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidate = prefixClean + randomSymbols(CODE_LEN);
        if (!store.codes.some(c => c.code === candidate)) { normalized = candidate; break; }
      }
      if (!normalized) continue;
      const entry = {
        id: 'c_' + crypto.randomBytes(9).toString('base64url'),
        code: normalized,
        role,
        maxUses: usesCap,
        uses: 0,
        prefix: prefixClean || null,
        batchId,
        revoked: false,
        createdAt: now,
        expiresAt: expiresAt ? Number(expiresAt) : null,
      };
      store.codes.push(entry);
      created.push(entry);
    }
    await markDirty();
    return {
      batchId,
      count: created.length,
      codes: created.map(c => ({ id: c.id, code: formatCode(c.code), role: c.role, maxUses: c.maxUses })),
    };
  }

  /** Listado redactado + resumen de lotes. Nunca expone el código completo. */
  function list({ limit = 500 } = {}) {
    if (!store) return { total: 0, codes: [], batches: [] };
    const batches = new Map();
    for (const c of store.codes) {
      const b = batches.get(c.batchId) || { batchId: c.batchId, count: 0, uses: 0, role: c.role, createdAt: c.createdAt, prefix: c.prefix };
      b.count++;
      b.uses += c.uses;
      batches.set(c.batchId, b);
    }
    const redacted = store.codes.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map(c => ({
      id: c.id,
      code: redactCode(c.code),
      role: c.role,
      uses: c.uses,
      maxUses: c.maxUses,
      revoked: !!c.revoked,
      expiresAt: c.expiresAt,
      createdAt: c.createdAt,
      batchId: c.batchId,
      prefix: c.prefix,
    }));
    return {
      total: store.codes.length,
      active: store.codes.filter(c => !c.revoked).length,
      codes: redacted,
      batches: [...batches.values()].sort((a, b) => b.createdAt - a.createdAt),
    };
  }

  async function revoke(id) {
    if (!store) await init();
    const code = store.codes.find(c => c.id === id);
    if (!code) return { ok: false, code: 'not_found' };
    code.revoked = true;
    await markDirty();
    return { ok: true };
  }

  async function revokeBatch(batchId) {
    if (!store) await init();
    let n = 0;
    for (const c of store.codes) {
      if (c.batchId === batchId && !c.revoked) { c.revoked = true; n++; }
    }
    await markDirty();
    return { ok: true, revoked: n };
  }

  const findReason = code => {
    const now = Date.now();
    if (!code) return 'invalid';
    if (code.revoked) return 'revoked';
    if (code.expiresAt && now > code.expiresAt) return 'expired';
    if (code.maxUses !== null && code.uses >= code.maxUses) return 'spent';
    return null;
  };

  /** Chequeo en seco (sin consumir): para que la capacidad se pueda verificar antes que el código se gaste. */
  async function inspect(normalized) {
    if (!store) await init();
    const code = store.codes.find(c => c.code === normalized);
    const reason = findReason(code);
    if (reason) return { ok: false, reason };
    return { ok: true, role: code.role, codeId: code.id, maxUses: code.maxUses, uses: code.uses };
  }

  /**
   * Valida y consume UN uso. NO chequea capacidad (eso lo hace el caller ANTES,
   * para no gastar usos con la sala llena).
   * Motivos: 'invalid' | 'revoked' | 'spent' | 'expired'
   */
  async function redeem(normalized) {
    if (!store) await init();
    const code = store.codes.find(c => c.code === normalized);
    const reason = findReason(code);
    if (reason) return { ok: false, reason };
    code.uses += 1;
    await markDirty();
    return { ok: true, role: code.role, codeId: code.id };
  }

  return { init, generate, list, revoke, revokeBatch, inspect, redeem, persist };
}
