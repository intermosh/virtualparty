/* Router de mensajes (núcleo).
   - Envoltorio único: { "t": "modulo.evento", "d": {...} }
   - Validación contra schema declarado por mensaje (tipos, rangos, largo).
   - Lo desconocido se ignora y se cuenta; un handler que lanza nunca tumba el proceso.
   - Rate limit global y por tipo. Capabilidades chequeadas con can(user, cap) — servidor manda. */
'use strict';

const T_RE = /^[a-z][a-z0-9]*\.[a-z_][a-z0-9_]*$/i;

export function createRouter({ getConfig, can } = {}) {
  const handlers = new Map();
  const stats = { msgsIn: 0, unknown: 0, errors: 0, dropped: 0, closed: 0 };

  const cfg = () => (getConfig ? getConfig() : {});

  function register(t, { cap = null, rate = 'global', schema = null, requireSession = true, handler } = {}) {
    if (!T_RE.test(t)) throw new Error(`nombre de mensaje inválido: ${t}`);
    handlers.set(t, { cap, rate, schema, requireSession, handler });
  }

  const v = {
    int: (d, key, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER, required = false } = {}) => {
      const x = d?.[key];
      if (x === undefined) return required ? { error: `${key}: requerido` } : {};
      const n = Number(x);
      if (!Number.isFinite(n) || !Number.isInteger(n)) return { error: `${key}: se esperaba entero` };
      if (n < min || n > max) return { error: `${key}: fuera de rango (${min}..${max})` };
      return { value: n };
    },
    num: (d, key, { min = -Number.MAX_VALUE, max = Number.MAX_VALUE, required = false } = {}) => {
      const x = d?.[key];
      if (x === undefined) return required ? { error: `${key}: requerido` } : {};
      const n = Number(x);
      if (!Number.isFinite(n)) return { error: `${key}: se esperaba número` };
      if (n < min || n > max) return { error: `${key}: fuera de rango (${min}..${max})` };
      return { value: n };
    },
    str: (d, key, { minLen = 0, maxLen = 1024, required = false, charset = null } = {}) => {
      const x = d?.[key];
      if (x === undefined) return required ? { error: `${key}: requerido` } : {};
      if (typeof x !== 'string') return { error: `${key}: se esperaba texto` };
      const t = x;
      if (t.length < minLen || t.length > maxLen) return { error: `${key}: largo fuera de rango (${minLen}..${maxLen})` };
      if (charset && !charset.test(t)) return { error: `${key}: caracteres no permitidos` };
      return { value: t };
    },
    bool: (d, key, { required = false } = {}) => {
      const x = d?.[key];
      if (x === undefined) return required ? { error: `${key}: requerido` } : {};
      if (typeof x !== 'boolean') return { error: `${key}: se esperaba booleano` };
      return { value: x };
    },
    obj: (d, key, { required = false } = {}) => {
      const x = d?.[key];
      if (x === undefined) return required ? { error: `${key}: requerido` } : {};
      if (typeof x !== 'object' || x === null || Array.isArray(x)) return { error: `${key}: se esperaba objeto` };
      return { value: x };
    },
    list: (d, key, { maxLen = 100, required = false } = {}) => {
      const x = d?.[key];
      if (x === undefined) return required ? { error: `${key}: requerido` } : {};
      if (!Array.isArray(x)) return { error: `${key}: se esperaba lista` };
      if (x.length > maxLen) return { error: `${key}: máximo ${maxLen} elementos` };
      return { value: x };
    },
  };

  function validate(def, d) {
    if (!def) return { ok: true, values: d || {} };
    const out = {};
    for (const [key, check] of Object.entries(def)) {
      const result = typeof check === 'function' ? check(d || {}) : null;
      if (!result) return { ok: false, error: `${key}: validación mal declarada` };
      if (result.error) return { ok: false, error: result.error };
      if (result.value !== undefined) out[key] = result.value;
    }
    return { ok: true, values: out };
  }

  /** Envía {t, d} por el socket. Centralizando acá el cliente puede espiar todo lo que sale. */
  function makeSend(ws) {
    return (t, d) => {
      if (ws.readyState !== 1) return false;
      try {
        ws.send(JSON.stringify({ t, d }));
        return true;
      } catch {
        return false;
      }
    };
  }

  function sendError(ws, code, detail) {
    const send = makeSend(ws);
    send('error', { code, detail: detail ? String(detail).slice(0, 200) : undefined });
  }

  /** Procesa un frame crudo (string/Buffer). Nunca lanza. */
  function handle(ws, ctx, raw) {
    stats.msgsIn++;
    let size = 0;
    if (typeof raw === 'string') size = Buffer.byteLength(raw);
    else if (raw && typeof raw.length === 'number') size = raw.length;
    const maxFrame = cfg()?.limits?.maxFrameBytes ?? 4096;
    if (size > maxFrame) {
      stats.dropped++;
      return sendError(ws, 'frame_too_big');
    }

    // rate limit global
    const rl = ctx.rateLimit?.allow(ws, 'global');
    if (rl === 'drop') { stats.dropped++; return; }
    if (rl === 'close') { stats.closed++; try { ws.close(1008, 'rate_limited'); } catch {} return; }

    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      stats.dropped++;
      return sendError(ws, 'bad_json');
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      stats.dropped++;
      return sendError(ws, 'bad_envelope');
    }
    const t = msg.t;
    const d = msg.d === undefined ? {} : msg.d;
    if (typeof t !== 'string' || !T_RE.test(t)) {
      stats.dropped++;
      return sendError(ws, 'bad_type');
    }
    if (typeof d !== 'object' || d === null || Array.isArray(d)) {
      stats.dropped++;
      return sendError(ws, 'bad_payload');
    }

    const handlerDef = handlers.get(t);
    if (!handlerDef) {
      stats.unknown++; // desconocido: se ignora y se cuenta (contrato 3.4)
      return;
    }

    // rate limit por tipo
    const rlType = ctx.rateLimit?.allow(ws, handlerDef.rate || 'global');
    if (rlType === 'drop') {
      stats.dropped++;
      // las acciones (DJ/moderación votadas por UI) merecen feedback; el resto se descarta en silencio
      if ((handlerDef.rate || 'global') === 'action') return sendError(ws, 'rate_limited', 'Muy rápido — esperá un segundo');
      return;
    }
    if (rlType === 'close') { stats.closed++; try { ws.close(1008, 'rate_limited'); } catch {} return; }

    if (handlerDef.requireSession && !ctx.session) {
      return sendError(ws, 'not_joined');
    }

    if (handlerDef.cap) {
      const okCap = can ? !!can(ctx.session, handlerDef.cap) : false;
      if (!okCap) return sendError(ws, 'forbidden', 'missing capability ' + handlerDef.cap);
    }

    const check = validate(handlerDef.schema, d);
    if (!check.ok) return sendError(ws, 'bad_message', check.error);

    try {
      return handlerDef.handler({ ws, ctx, session: ctx.session, send: makeSend(ws), config: cfg(), d: check.values });
    } catch (e) {
      stats.errors++;
      console.error(`[router] excepción en ${t}:`, e);
      return sendError(ws, 'internal');
    }
  }

  return { register, handle, stats, makeSend };
}
