/* Rate limit token-bucket por conexión y por tipo, con tope global.
   Exceso → se cuenta y se descarta; reincidencia sostenida → cerrar con 1008. */
'use strict';

export function createRateLimiter({ getConfig } = {}) {
  const buckets = new WeakMap(); // ws -> Map<bucketName, {tokens, updatedAt, over}>

  const limits = () => (getConfig ? getConfig().limits || {} : {});

  function bucketFor(ws, name) {
    let map = buckets.get(ws);
    if (!map) {
      map = new Map();
      buckets.set(ws, map);
    }
    let b = map.get(name);
    if (!b) {
      b = { tokens: 60, updatedAt: Date.now(), over: 0 };
      map.set(name, b);
    }
    return b;
  }

  const readLimit = (name) => {
    const l = limits();
    if (name === 'global') {
      const perSec = Number(l.perConnectionMsgsPerSec) || 30;
      return { perSec, burst: perSec * 2 };
    }
    const spec = l[name];
    if (!spec) return { perSec: 30, burst: 60 };
    return { perSec: Number(spec.perSec) || 30, burst: Number(spec.burst) || (Number(spec.perSec) || 30) * 2 };
  };

  /**
   * Intenta consumir 1 token. Devuelve 'ok' | 'drop' | 'close'.
   * 'close' indica reincidencia sostenida sobre el mismo tipo.
   */
  function allow(ws, name = 'global') {
    const { perSec, burst } = readLimit(name);
    const b = bucketFor(ws, name);
    const now = Date.now();
    const elapsed = (now - b.updatedAt) / 1000;
    b.tokens = Math.min(burst, b.tokens + elapsed * perSec);
    b.updatedAt = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      b.over = 0;
      return 'ok';
    }
    b.over += 1;
    return b.over >= 60 ? 'close' : 'drop';
  }

  function reset(ws) {
    buckets.delete(ws);
  }

  return { allow, reset };
}
