/* Cliente WebSocket: conexión con backoff exponencial + jitter,
   reconexión inmediata al volver a visible (iOS mata sockets al bloquear).
   Envoltorio único del contrato: { t, d }. */
'use strict';

const wsUrl = () => {
  const env = (typeof window !== 'undefined' && window.VPP_ENV) || {};
  if (env.WS_URL) return env.WS_URL;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
};

export function createNet() {
  const listeners = { msg: new Set(), open: new Set(), close: new Set(), replaced: new Set() };
  let socket = null;
  let attempts = 0;
  let manuallyClosed = false;
  let hadSession = false;

  const on = (type, cb) => listeners[type]?.add(cb);
  const off = (type, cb) => listeners[type]?.delete(cb);
  const emit = (type, payload) => {
    const set = listeners[type];
    if (!set) return;
    for (const cb of set) {
      try { cb(payload); } catch (e) { console.error('[net] listener falló:', e); }
    }
  };

  function connect() {
    if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
    manuallyClosed = false;
    let ws;
    try {
      ws = new WebSocket(wsUrl());
    } catch (e) {
      console.error('[net] no se pudo abrir el socket:', e);
      scheduleReconnect();
      return;
    }
    socket = ws;

    ws.addEventListener('open', () => {
      attempts = 0;
      emit('open');
    });
    ws.addEventListener('message', ev => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
      emit('msg', msg);
    });
    ws.addEventListener('close', ev => {
      socket = null;
      emit('close', { code: ev.code, reason: ev.reason });
      if (ev.code === 1012) {
        // etapa 10: reinicio del servidor — vuelve rápido (el servidor está volviendo)
        attempts = 0;
      }
      if (ev.code === 4001) {
        // sesión tomada por otra pestaña: no reconectar en silencio
        emit('replaced', { reason: ev.reason || 'taken' });
        return;
      }
      scheduleReconnect();
    });
    ws.addEventListener('error', () => { /* el close que sigue dispara la reconexión */ });
  }

  function scheduleReconnect() {
    if (manuallyClosed) return;
    const base = Math.min(8000, 500 * 2 ** attempts);
    const jitter = base * (0.5 + Math.random() * 0.5);
    attempts++;
    setTimeout(() => {
      if (document.visibilityState === 'visible') connect();
      else scheduleReconnect(); // esperá a que vuelva a estar visible
    }, jitter);
  }

  function send(t, d) {
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(JSON.stringify({ t, d: d || {} }));
      return true;
    } catch {
      return false;
    }
  }

  function reconnectNow() {
    attempts = 0;
    if (socket) {
      try { manuallyClosed = true; socket.close(); } catch { /* noop */ }
      socket = null;
    }
    manuallyClosed = false;
    connect();
  }

  // iOS mata el socket al bloquear la pantalla: al volver visible, reconectá ya.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (!socket || socket.readyState === 3 || socket.readyState === 2)) {
      reconnectNow();
    }
  });

  return { connect, send, on, off, reconnectNow };
}
