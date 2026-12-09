/* Reproductor de módulos tracker (0.9.0) — envuelve chiptune3 (AudioWorklet +
   libopenmpt/WASM, vendored en client/vendor/chiptune3/) sin filtrar nada de
   la biblioteca hacia afuera.

   createTrackerPlayer({ ctx, destination, getCfg }) → {
     load(url): Promise<{ durationSec }>  // fetch + parse; error tipado si falla
     seek(sec): void                       // posicionamiento determinista
     play(): void
     pause(): void
     setLoop(bool): void
     positionSec(): number                 // para watchdog y tests
     isLoaded(): boolean
     dispose(): void
   }

   - getCfg() → bloque audio.tracker { gainDb (-12..+12), interpolation,
     reseekMinGapMs } (solo se leen gainDb e interpolation acá).
   - La salida pasa por un GainNode propio (modGain, arranca en silencio) antes
     de `destination` (el filter de createLiveAudio): seek inicial y re-seeks
     con rampa para no clickear, sin interferir con el control de calle.
   - load() deja la salida en silencio; play() abre la ganancia con rampa 30ms.
   - Un módulo malformado rechaza el load con { code: 'parse' } — nunca rompe. */
'use strict';

// Traducción audio.tracker.interpolation → OPENMPT_MODULE_RENDER_INTERPOLATIONFILTER_LENGTH
// (doc libopenmpt: 0 = default interno, 1 = sin interpolación, 2 = linear, 4 = cubic, 8 = sinc).
const INTERPOLATION_FILTER = { none: 1, linear: 2, cubic: 4, sinc: 8 };
const LOAD_TIMEOUT_MS = 10000;

export function createTrackerPlayer({ ctx, destination, getCfg }) {
  if (!ctx || typeof ctx.createGain !== 'function') throw new Error('createTrackerPlayer: ctx inválido');
  const tcfg = () => (getCfg ? getCfg() : {}) || {};
  const gainTarget = () => {
    const db = Math.max(-12, Math.min(12, Number(tcfg().gainDb) || 0));
    return Math.pow(10, db / 20);
  };
  const interpolationFilter = () => INTERPOLATION_FILTER[tcfg().interpolation] ?? 2;

  const modGain = ctx.createGain();
  modGain.gain.value = 0; // siempre arranca en silencio (seek antes de ser audible)
  modGain.connect(destination);

  let player = null;       // ChiptuneJsPlayer (se crea lazy en el primer load)
  let playerReady = null;  // promesa de onInitialized
  let loaded = false;
  let audible = false;     // play() abrió la ganancia
  let loop = true;
  let durationSec = 0;
  let loadSeq = 0;         // carreras entre load() superpuestos
  let disposed = false;

  const rampTo = (target, ms) => {
    try {
      const now = ctx.currentTime;
      const g = modGain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value), now);
      g.linearRampToValueAtTime(Math.max(0.0001, target), now + ms / 1000);
      if (target <= 0) g.setValueAtTime(0, now + ms / 1000 + 0.01);
    } catch { /* nodo colgado: ignorar */ }
  };

  async function ensurePlayer() {
    if (player) { await playerReady; return player; }
    if (!ctx.audioWorklet) {
      const e = new Error('Tu navegador no puede reproducir módulos (sin AudioWorklet)');
      e.code = 'unsupported';
      throw e;
    }
    const { ChiptuneJsPlayer } = await import('../vendor/chiptune3/chiptune3.js');
    if (disposed) throw Object.assign(new Error('disposed'), { code: 'disposed' });
    player = new ChiptuneJsPlayer({
      context: ctx,
      repeatCount: loop ? -1 : 0,
      stereoSeparation: 100,
      interpolationFilter: interpolationFilter(),
    });
    player.gain.connect(modGain);
    playerReady = new Promise((resolve, reject) => {
      const t = setTimeout(() => { cleanup(); reject(Object.assign(new Error('timeout inicializando worklet'), { code: 'timeout' })); }, LOAD_TIMEOUT_MS);
      const onInit = () => { clearTimeout(t); cleanup(); resolve(); };
      const onErr = err => { clearTimeout(t); cleanup(); reject(Object.assign(new Error('error del worklet'), { code: 'worklet', detail: err })); };
      const cleanup = () => { try { player.removeHandler('onInitialized', onInit); player.removeHandler('onError', onErr); } catch { /* noop */ } };
      player.onInitialized(onInit);
      player.onError(onErr);
    });
    await playerReady;
    return player;
  }

  async function load(url) {
    const seq = ++loadSeq;
    loaded = false;
    audible = false;
    rampTo(0, 10);
    const mine = player;
    let p;
    try {
      p = await ensurePlayer();
    } catch (e) {
      // no cachear el reproductor roto (solo si nadie lo recreó entretanto)
      if (player === mine || !playerReady) { player = null; playerReady = null; }
      throw e;
    }
    if (seq !== loadSeq || disposed) throw Object.assign(new Error('superseded'), { code: 'superseded' });
    // refrescar config por pista (repeat/interpolación se aplican en play())
    try {
      p.postMsg('config', { repeatCount: loop ? -1 : 0, stereoSeparation: 100, interpolationFilter: interpolationFilter() });
    } catch { /* worklet aún no listo: el constructor ya mandó defaults */ }
    // fetch propio (con timeout) en vez de player.load(): control de errores tipados
    const ctrl = new AbortController();
    const fetchTimer = setTimeout(() => ctrl.abort(), LOAD_TIMEOUT_MS);
    let arrayBuffer;
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { code: 'fetch', status: res.status });
      arrayBuffer = await res.arrayBuffer();
    } catch (e) {
      if (e && (e.code === 'fetch' || e.code === 'superseded')) throw e;
      throw Object.assign(new Error('timeout cargando módulo'), { code: 'timeout' });
    } finally {
      clearTimeout(fetchTimer);
    }
    if (seq !== loadSeq || disposed) throw Object.assign(new Error('superseded'), { code: 'superseded' });
    if (!arrayBuffer || arrayBuffer.byteLength < 64) {
      throw Object.assign(new Error('módulo vacío'), { code: 'parse' });
    }
    // parsear en el worklet y esperar metadatos (duración)
    const meta = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Object.assign(new Error('timeout parseando módulo'), { code: 'parse' })), LOAD_TIMEOUT_MS);
      const onMeta = m => { clearTimeout(t); cleanup(); resolve(m); };
      const onErr = err => { clearTimeout(t); cleanup(); reject(Object.assign(new Error('módulo inválido'), { code: 'parse', detail: err })); };
      const cleanup = () => { try { p.removeHandler('onMetadata', onMeta); p.removeHandler('onError', onErr); } catch { /* noop */ } };
      p.onMetadata(onMeta);
      p.onError(onErr);
      try {
        p.play(arrayBuffer);
        p.setRepeatCount(loop ? -1 : 0);
      } catch (e) {
        clearTimeout(t); cleanup();
        reject(Object.assign(new Error('módulo inválido'), { code: 'parse', detail: e }));
      }
    });
    if (seq !== loadSeq || disposed) throw Object.assign(new Error('superseded'), { code: 'superseded' });
    const dur = Number(meta && meta.dur);
    durationSec = Number.isFinite(dur) && dur > 0 ? dur : 0;
    loaded = true;
    return { durationSec };
  }

  function seek(sec) {
    if (!player || !loaded) return;
    const target = Math.max(0, Number(sec) || 0);
    const t = durationSec > 0 ? Math.min(target, Math.max(0, durationSec - 0.05)) : target;
    try {
      if (audible) {
        // dip rápido + reposicionamiento + rampa de vuelta (evita clics)
        const now = ctx.currentTime;
        const g = modGain.gain;
        g.cancelScheduledValues(now);
        g.setValueAtTime(Math.max(0.0001, g.value), now);
        g.linearRampToValueAtTime(0.0001, now + 0.01);
        g.linearRampToValueAtTime(Math.max(0.0001, gainTarget()), now + 0.04);
      }
      player.setPos(t);
    } catch { /* worklet ocupado: el watchdog reintenta */ }
  }

  function play() {
    if (!player || !loaded) return;
    try { player.unpause(); } catch { /* noop */ }
    audible = true;
    rampTo(gainTarget(), 30);
  }

  function pause() {
    if (!player) return;
    audible = false;
    rampTo(0, 10);
    try { player.pause(); } catch { /* noop */ }
  }

  function setLoop(v) {
    loop = !!v;
    if (player && loaded) {
      try { player.setRepeatCount(loop ? -1 : 0); } catch { /* noop */ }
    }
  }

  function positionSec() {
    try {
      const t = player && player.getCurrentTime ? player.getCurrentTime() : 0;
      return Number.isFinite(t) && t >= 0 ? t : 0;
    } catch { return 0; }
  }

  function dispose() {
    disposed = true;
    loadSeq++;
    loaded = false;
    audible = false;
    try { player && player.stop(); } catch { /* noop */ }
    try { player && player.gain && player.gain.disconnect(); } catch { /* noop */ }
    try { modGain.disconnect(); } catch { /* noop */ }
    player = null;
    playerReady = null;
  }

  return {
    load, seek, play, pause, setLoop, positionSec,
    isLoaded: () => loaded && !disposed,
    dispose,
  };
}
