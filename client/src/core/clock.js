/* Reloj del servidor (contrato 3.5): 5 time.ping al conectar (y refresco cada 60 s),
   offset = mediana de los 3 RTT más bajos. Ningún cálculo de sincronía usa el reloj crudo.
   serverNow() = Date.now() + offset. */
'use strict';

export function createClock(net) {
  let offset = 0;
  let haveSync = false;
  let pings = []; // { c, s, rtt }
  let refreshTimer = null;

  const median = arr => {
    if (!arr.length) return 0;
    const a = [...arr].sort((x, y) => x - y);
    const mid = a.length >> 1;
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  };

  function notePong({ c, s }) {
    const rtt = Date.now() - c;
    pings.push({ c, s, rtt, offset: s - (c + rtt / 2) });
    if (pings.length >= (haveSync ? 3 : 5)) settle();
  }

  function settle() {
    const best = [...pings].sort((a, b) => a.rtt - b.rtt).slice(0, 3);
    offset = median(best.map(p => p.offset));
    haveSync = true;
    pings = [];
    const rttNow = Math.round(median(best.map(p => p.rtt)));
    for (const cb of listeners.sync) cb({ offset, rtt: rttNow });
    scheduleRefresh();
  }

  function pingBurst(count) {
    pings = [];
    for (let i = 0; i < count; i++) {
      setTimeout(() => net.send('time.ping', { c: Date.now() }), i * 220);
    }
  }

  function scheduleRefresh() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => pingBurst(2), 60000);
  }

  const listeners = { sync: new Set() };
  const onSync = cb => listeners.sync.add(cb);

  net.on('msg', msg => {
    if (msg.t === 'time.pong' && msg.d && typeof msg.d.c === 'number' && typeof msg.d.s === 'number') {
      notePong(msg.d);
    }
  });
  net.on('open', () => pingBurst(5));

  const serverNow = () => Date.now() + offset;
  const isSynced = () => haveSync;

  return { serverNow, isSynced, onSync, pingBurst };
}
