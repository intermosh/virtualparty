/* Moderación (etapa 5).
   - kicks temporales por deviceId (cooldown configurable; sobreviven reinicios)
   - bans permanentes por deviceId
   - anillo en memoria con las últimas N acciones (para mod.log) + audit.log append-only
   - moderation.json vive SOLO en el servidor (nunca viaja al cliente). */
'use strict';

const LOG_MAX = 300;

export function createModeration(storage, { getConfig } = {}) {
  const cfg = () => (getConfig ? getConfig() : {});
  let store = null; // { schemaVersion, kicks: [{deviceId, until, by}], bans: [{deviceId, at, by, reason?}] }
  const ring = [];  // últimas LOG_MAX acciones (más nueva al final)

  const persist = async () => {
    if (!store) await init();
    try {
      await storage.set('moderation.json', {
        schemaVersion: 1, savedAt: Date.now(), kicks: store.kicks, bans: store.bans,
      });
    } catch (e) {
      console.error('[moderation] no se pudo persistir moderation.json:', e.message);
    }
  };

  async function init() {
    const doc = await storage.get('moderation.json');
    const now = Date.now();
    store = {
      schemaVersion: 1,
      kicks: Array.isArray(doc?.kicks) ? doc.kicks.filter(k => k && k.deviceId && Number(k.until) > now) : [],
      bans: Array.isArray(doc?.bans) ? doc.bans.filter(b => b && b.deviceId) : [],
    };
    return store.kicks.length + store.bans.length;
  }

  /** ms restantes de kick temporal para ese deviceId (0 = no está kickeado). */
  function kickLeftMs(deviceId) {
    if (!store || !deviceId) return 0;
    const k = store.kicks.find(k => k.deviceId === deviceId);
    if (!k) return 0;
    return Math.max(0, Number(k.until) - Date.now());
  }
  const isBanned = deviceId => !!store && !!deviceId && store.bans.some(b => b.deviceId === deviceId);

  async function kick(deviceId, { by = null, cooldownMs = null } = {}) {
    if (!store) await init();
    const cd = cooldownMs ?? (Number(cfg()?.moderation?.kickCooldownMs) || 600000);
    const until = Date.now() + cd;
    store.kicks = store.kicks.filter(k => k.deviceId !== deviceId);
    store.kicks.push({ deviceId, until, by });
    await persist();
    return until;
  }
  async function ban(deviceId, { by = null, reason = null } = {}) {
    if (!store) await init();
    if (!store.bans.some(b => b.deviceId === deviceId)) {
      store.bans.push({ deviceId, at: Date.now(), by, reason: reason || null });
    }
    store.kicks = store.kicks.filter(k => k.deviceId !== deviceId);
    await persist();
    return true;
  }
  async function unban(deviceId) {
    if (!store) await init();
    const before = store.bans.length;
    store.bans = store.bans.filter(b => b.deviceId !== deviceId);
    await persist();
    return before - store.bans.length;
  }

  /** Registra en el anillo; con audit:true además persiste en audit.log (acciones de moderación). */
  async function log(entry, { audit = false } = {}) {
    const line = { ts: Date.now(), ...entry };
    ring.push(line);
    if (ring.length > LOG_MAX) ring.shift();
    if (audit) {
      try { await storage.append('audit.log', JSON.stringify(line)); } catch { /* noop */ }
    }
    return line;
  }
  /** Últimas n acciones, más nueva primero. */
  const recent = (n = 50) => ring.slice(-Math.max(1, Math.min(300, Number(n) || 50))).reverse();

  return { init, persist, isBanned, kickLeftMs, kick, ban, unban, log, recent };
}
