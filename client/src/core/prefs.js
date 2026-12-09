/* Almacenamiento del cliente — todo acceso en try/catch (modo privado puede lanzar).
   Claves de la sección 2.2 del contrato:
   - vpp.profile  (localStorage):  avatar + nombre para precargar el creador
   - vpp.session  (sessionStorage): token de sesión — por pestaña: dos pestañas = dos usuarios
   - vpp.prefs    (localStorage):  volumen, zoom
   - vpp.device   (localStorage):  deviceId UUID para bans de mejor esfuerzo */
'use strict';

const safeGet = (storage, key) => {
  try { return storage.getItem(key); } catch { return null; }
};
const safeSet = (storage, key, value) => {
  try { storage.setItem(key, value); return true; } catch { return false; }
};
const safeRemove = (storage, key) => {
  try { storage.removeItem(key); } catch { /* noop */ }
};

const local = (() => { try { return window.localStorage; } catch { return null; } })();
const session = (() => { try { return window.sessionStorage; } catch { return null; } })();

export const prefs = {
  load() {
    const raw = local && safeGet(local, 'vpp.prefs');
    if (!raw) return { volume: 1, zoom: 1 };
    try { return { volume: 1, zoom: 1, ...JSON.parse(raw) }; } catch { return { volume: 1, zoom: 1 }; }
  },
  save(patch) {
    const next = { ...prefs.load(), ...patch };
    if (local) safeSet(local, 'vpp.prefs', JSON.stringify(next));
    return next;
  },
};

export const profile = {
  load() {
    const raw = local && safeGet(local, 'vpp.profile');
    if (!raw) return null;
    try {
      const p = JSON.parse(raw);
      if (p && typeof p.name === 'string' && typeof p.avatarId === 'string') return p;
      return null;
    } catch { return null; }
  },
  save(p) {
    if (local) safeSet(local, 'vpp.profile', JSON.stringify({ name: p.name, avatarId: p.avatarId }));
  },
  clear() {
    if (local) safeRemove(local, 'vpp.profile');
  },
};

export const sessionToken = {
  load() {
    return session ? safeGet(session, 'vpp.session') : null;
  },
  save(token) {
    if (session && typeof token === 'string') safeSet(session, 'vpp.session', token);
  },
  clear() {
    if (session) safeRemove(session, 'vpp.session');
  },
};

export const deviceId = (() => {
  const load = () => {
    if (!local) return null;
    let id = safeGet(local, 'vpp.device');
    if (!id) {
      try {
        id = (crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Date.now() + '-' + Math.random().toString(36).slice(2));
      } catch {
        id = 'dev-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      }
      safeSet(local, 'vpp.device', id);
    }
    return id;
  };
  const current = load();
  return () => current;
})();
