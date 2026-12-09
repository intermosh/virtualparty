/* Audio "radio en vivo" v2 (etapa 6 + 0.9.0 módulos tracker).
   El SERVIDOR es la fuente de verdad (mensaje `audio.state`):
     { status: 'playing'|'paused'|'stopped', trackId, url, name, kind,
       startAt, offsetSec, loop, updatedAt, serverNow }
   Estrategia (la del legado, modernizada):
   - `<audio>` streameado (no decodifica el mp3 completo en memoria)
   - grafo Web Audio: MediaElementSource → BiquadFilter (lowpass) → GainNode → destino
   - 0.9.0: los módulos tracker (.mod/.xm/.s3m/.it/.mptm, kind='tracker') se
     sintetizan en el cliente (trackerPlayer.js: AudioWorklet + libopenmpt/WASM)
     y entran al MISMO `filter` donde conecta mediaSrc — lowpass, ganancia de
     calle y barrido de puerta funcionan sin cambios. Solo un motor suena a la vez.
   - la calle escucha el salón "a través del muro": lowpass `audio.street.lowpassHz`
     + ganancia `audio.street.gain` (audio.street.screenAudio afecta a la pantalla, etapa 7)
   - al entrar al salón (puerta) el filtro se abre en `audio.street.doorSweepMs`
   - reloj del servidor (RTT/2 medianas) para programar/seek; deriva > `audio.syncToleranceMs`
     → reseek (watchdog cada 4 s; en módulos respeta `audio.tracker.reseekMinGapMs`)
   Política de autoplay: play() solo tras un gesto; si el navegador bloquea,
   se muestra el chip "🔊 Tocá para escuchar el show" y el primer toque habilita el audio. */
'use strict';

import { createTrackerPlayer } from './trackerPlayer.js';

const TRACKER_EXTS = ['.mod', '.xm', '.s3m', '.it', '.mptm'];
const trackKindOfState = ts => {
  if (ts && (ts.kind === 'tracker' || ts.kind === 'audio')) return ts.kind;
  const u = String((ts && ts.url) || '').split('?')[0].toLowerCase();
  return TRACKER_EXTS.some(e => u.endsWith(e)) ? 'tracker' : 'audio';
};

export function createLiveAudio({ clock, getStage, getAudioCfg, onEvent }) {
  const cfg = () => (getAudioCfg ? getAudioCfg() : {}) || {};
  const fallback = { lowpassHz: 600, gain: 0.35, doorSweepMs: 1500, syncToleranceMs: 250, reactToAudio: true };
  const streetCfg = () => ({ ...fallback, ...(cfg().street || {}) });
  const syncTolerance = () => Math.max(50, Math.min(2000, Number(cfg().syncToleranceMs) || fallback.syncToleranceMs));
  const reseekMinGap = () => Math.max(2000, Math.min(30000, Number(cfg().tracker?.reseekMinGapMs) || 8000));

  let ctx = null;
  let filter = null;
  let gainNode = null;
  let el = null;
  let mediaSrc = null;
  let tracker = null;         // motor de módulos (trackerPlayer.js), comparte ctx y filter
  let trackerEngine = false;  // true si lo que suena (o debería sonar) es un módulo
  let trackerUrl = null;      // url cargada en el tracker
  let trackerDuration = 0;    // duración real del módulo cargado (0 = desconocida/infinita)
  let lastReseekAt = 0;       // último re-seek de módulo (respeta reseekMinGapMs)
  let trackState = null;      // último audio.state conocido
  let appliedSeq = 0;         // carrera de cambios rápidos de pista
  let unlocked = false;       // el usuario tocó el chip (gesto válido para autoplay)
  let watchdog = null;
  const emit = (type, detail) => { try { onEvent && onEvent(type, detail); } catch { /* noop */ } };
  const setEnergy = on => { window.__vpp = window.__vpp || {}; window.__vpp.audioEnergy = on ? 1 : 0; };

  function ensureGraph() {
    if (ctx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 18000;
    filter.Q.value = 0.7;
    gainNode = ctx.createGain();
    gainNode.gain.value = 1;
    filter.connect(gainNode);
    gainNode.connect(ctx.destination);
    el = new Audio();
    el.preload = 'auto';
    el.loop = true;
    el.crossOrigin = 'anonymous';
    mediaSrc = ctx.createMediaElementSource(el);
    mediaSrc.connect(filter);
    // el tracker entra al mismo filter (en silencio hasta su play()); crearlo es barato
    tracker = createTrackerPlayer({ ctx, destination: filter, getCfg: () => cfg().tracker || {} });
    return true;
  }

  /** Filtro/ganancia según sala (sweep opcional al cruzar la puerta). */
  function applyStageAudio(stage, { sweep = 0 } = {}) {
    if (!ctx || !filter || !gainNode) return;
    const s = streetCfg();
    const isStreet = stage === 'street';
    const targetFreq = isStreet ? Math.max(80, Number(s.lowpassHz) || 600) : 18000;
    const targetGain = isStreet ? Math.max(0, Math.min(1, Number(s.gain) ?? 0.35)) : 1;
    if (sweep > 0) {
      const now = ctx.currentTime;
      const dur = sweep / 1000;
      filter.frequency.cancelScheduledValues(now);
      gainNode.gain.cancelScheduledValues(now);
      filter.frequency.setValueAtTime(filter.frequency.value, now);
      gainNode.gain.setValueAtTime(gainNode.gain.value, now);
      filter.frequency.exponentialRampToValueAtTime(targetFreq, now + dur);
      gainNode.gain.linearRampToValueAtTime(targetGain, now + dur);
    } else {
      filter.frequency.value = targetFreq;
      gainNode.gain.value = targetGain;
    }
  }

  const playbackOffsetSec = (ts, duration) => {
    const now = clock.serverNow();
    let elapsed = (Number(ts.offsetSec) || 0) + (now - (ts.startAt || now)) / 1000;
    if (ts.loop && duration > 0) elapsed = ((elapsed % duration) + duration) % duration;
    return Math.max(0, elapsed);
  };

  function stopEl() {
    // solo uno suena a la vez: pausar AMBOS motores (el que no suena ignora el pause)
    if (el) { try { el.pause(); } catch { /* noop */ } }
    if (tracker) { try { tracker.pause(); } catch { /* noop */ } }
  }

  const trackerErrorMessage = (e, ts) => {
    const name = ts && ts.name ? `«${ts.name}»` : 'El módulo';
    if (e && e.code === 'unsupported') return e.message || 'Tu navegador no puede reproducir módulos';
    if (e && (e.code === 'timeout' || e.code === 'fetch')) return `${name} no se pudo cargar (red o timeout)`;
    if (e && e.code === 'parse') return `${name} no es un módulo válido`;
    return 'No se pudo reproducir el módulo';
  };

  async function playTrackerFromState(ts, seq, stage) {
    emit('state', { status: 'loading', name: ts.name, trackId: ts.trackId });
    const needLoad = trackerUrl !== ts.url || !tracker.isLoaded();
    if (needLoad) {
      tracker.setLoop(ts.loop !== false);
      let dur = 0;
      try {
        ({ durationSec: dur } = await tracker.load(ts.url));
      } catch (e) {
        if (seq !== appliedSeq) return;
        if (e && e.code === 'superseded') return;
        trackerEngine = false;
        setEnergy(false);
        emit('error', { message: trackerErrorMessage(e, ts) });
        emit('state', { status: 'stopped', name: ts.name || null, trackId: ts.trackId });
        return;
      }
      if (seq !== appliedSeq) return;
      trackerUrl = ts.url;
      trackerDuration = dur;
    }
    tracker.setLoop(ts.loop !== false);
    const duration = trackerDuration;
    if (!(duration > 0)) {
      console.warn('[audio] módulo sin duración finita: sin sync de loop ni corrección de deriva');
    }
    const offset = playbackOffsetSec(ts, duration);
    tracker.seek(offset); // en silencio: la ganancia del módulo sigue en 0 hasta play()
    applyStageAudio(stage, { sweep: 0 });
    if (ctx.state !== 'running') {
      try { await ctx.resume(); } catch { /* sigue suspendido */ }
      if (ctx.state !== 'running') {
        // autoplay bloqueado (p.ej. Safari/iOS): pedir un gesto — el chip 🔊
        try { tracker.pause(); } catch { /* noop */ }
        setEnergy(false);
        emit('unlock', { needed: true });
        return;
      }
    }
    if (seq !== appliedSeq) return;
    tracker.play(); // abre la ganancia con rampa 30 ms
    unlocked = true;
    setEnergy(true);
    emit('unlock', { needed: false });
    emit('state', { status: 'playing', name: ts.name, trackId: ts.trackId, duration });
  }

  async function playFromState(ts) {
    if (!ensureGraph()) { emit('error', { message: 'Este navegador no soporta Web Audio' }); return; }
    const seq = ++appliedSeq;
    trackState = ts;
    const stage = getStage ? getStage() : 'street';
    stopEl();
    if (!ts || ts.status !== 'playing' || !ts.url) {
      trackerEngine = false;
      setEnergy(false);
      emit('state', { status: ts?.status || 'stopped', name: ts?.name || null });
      return;
    }
    lastReseekAt = 0;
    if (trackKindOfState(ts) === 'tracker') {
      trackerEngine = true;
      await playTrackerFromState(ts, seq, stage);
      return;
    }
    trackerEngine = false;
    // ── camino MP3/clásico (sin cambios funcionales) ──
    // misma URL, re-sync suave si el drift supera la tolerancia
    // (comparar paths: el.src refleja la URL absoluta; ts.url puede ser relativa o absoluta)
    const urlPath = u => { try { return new URL(u, window.location.href).pathname; } catch { return String(u); } };
    const urlChanged = !(el.currentSrc || el.src) || urlPath(el.currentSrc || el.src) !== urlPath(ts.url);
    el.loop = !!ts.loop;
    if (urlChanged) {
      el.src = ts.url;
      // esperar metadatos para hacer seek exacto
      await new Promise(resolve => {
        const done = () => { el.removeEventListener('loadedmetadata', done); resolve(); };
        el.addEventListener('loadedmetadata', done);
        // timeout de seguridad: si no hay metadatos en 4 s, intentá igual
        setTimeout(done, 4000);
      });
      if (seq !== appliedSeq) return;
    }
    const duration = el.duration && Number.isFinite(el.duration) ? el.duration : 0;
    const offset = playbackOffsetSec(ts, duration);
    if (duration > 0 && Math.abs((el.currentTime || 0) - offset) > syncTolerance() / 1000) {
      try { el.currentTime = Math.min(offset, duration - 0.05); } catch { /* seek inválido: play desde el inicio */ }
    }
    applyStageAudio(stage, { sweep: 0 });
    if (ctx.state !== 'running') {
      try { await ctx.resume(); } catch { /* sigue suspendido */ }
      if (ctx.state !== 'running') {
        // autoplay bloqueado (p.ej. Safari/iOS): pedir un gesto — el chip 🔊
        try { el.pause(); } catch { /* noop */ }
        setEnergy(false);
        emit('unlock', { needed: true });
        return;
      }
    }
    try {
      await el.play();
      unlocked = true;
      setEnergy(true);
      emit('unlock', { needed: false });
      emit('state', { status: 'playing', name: ts.name, trackId: ts.trackId, duration });
    } catch (e) {
      if (e && (e.name === 'NotAllowedError' || e.name === 'NotSupportedError')) {
        setEnergy(false);
        emit('unlock', { needed: true });
      } else {
        emit('error', { message: 'No se pudo reproducir el audio' });
      }
    }
  }

  function pauseFromState(ts) {
    trackState = ts;
    appliedSeq++;
    trackerEngine = false;
    stopEl();
    setEnergy(false);
    emit('state', { status: 'paused', name: ts?.name || null });
  }

  function applyState(ts) {
    if (!ts || typeof ts !== 'object') return;
    if (ts.status === 'playing') playFromState(ts);
    else if (ts.status === 'paused') pauseFromState(ts);
    else { trackState = ts; appliedSeq++; trackerEngine = false; stopEl(); setEnergy(false); emit('state', { status: 'stopped', name: null }); }
  }

  function startWatchdog() {
    if (watchdog) return;
    watchdog = setInterval(() => {
      const ts = trackState;
      if (!ts || ts.status !== 'playing') return;
      if (trackerEngine) {
        // ── watchdog de módulos ──
        if (!tracker || !tracker.isLoaded()) return;
        const duration = trackerDuration;
        if (!(duration > 0)) return; // sin duración finita: sin corrección
        const pos = tracker.positionSec();
        if (!ts.loop && pos >= duration - 0.3) {
          // fin natural sin loop: silencio local + stopped local (igual que el MP3)
          trackerEngine = false;
          try { tracker.pause(); } catch { /* noop */ }
          setEnergy(false);
          emit('state', { status: 'stopped', name: ts.name || null, trackId: ts.trackId });
          return;
        }
        const expected = playbackOffsetSec(ts, duration);
        const tol = syncTolerance() / 1000;
        const diff = Math.abs(pos - expected);
        if (diff <= tol) return;
        if (Math.abs(diff - duration) < tol) return; // cruce de fin de loop: no es deriva
        if (Date.now() - lastReseekAt < reseekMinGap()) return; // posicionar cuesta CPU
        lastReseekAt = Date.now();
        tracker.seek(expected);
        return;
      }
      if (!el || el.paused) return;
      const duration = el.duration && Number.isFinite(el.duration) ? el.duration : 0;
      const expected = playbackOffsetSec(ts, duration);
      if (duration > 0 && Math.abs(el.currentTime - expected) > syncTolerance() / 1000) {
        try { el.currentTime = expected; } catch { /* noop */ }
      }
    }, 4000);
    if (watchdog.unref) watchdog.unref();
  }
  startWatchdog();

  /** Primer toque del usuario: desbloquea autoplay y arranca lo que esté sonando. */
  async function unlock() {
    if (!ensureGraph()) return false;
    try { await ctx.resume(); } catch { /* noop */ }
    if (trackState?.status === 'playing') {
      const seq = ++appliedSeq;
      void seq;
      await playFromState(trackState);
      return true;
    }
    unlocked = true;
    emit('unlock', { needed: false });
    return true;
  }

  /** Cruce de puerta calle ↔ salón: abre/cierra el filtro con barrido. */
  function sweepStage(stage) {
    const sweep = Math.max(0, Number(streetCfg().doorSweepMs) || 0);
    applyStageAudio(stage, { sweep });
  }

  function dispose() {
    if (watchdog) { clearInterval(watchdog); watchdog = null; }
    appliedSeq++;
    trackerEngine = false;
    stopEl();
    setEnergy(false);
    if (tracker) { try { tracker.dispose(); } catch { /* noop */ } tracker = null; }
    if (ctx) { try { ctx.suspend(); } catch { /* noop */ } }
    trackState = null;
  }

  const handle = {
    applyState,
    applyStageAudio,
    sweepStage,
    unlock,
    dispose,
    getState: () => (trackState ? { ...trackState, playing: trackState.status === 'playing' } : { status: 'stopped', playing: false, name: null }),
  };
  window.__vpp = window.__vpp || {};
  window.__vpp.audio = { getState: handle.getState, unlock, applyState };
  window.__vpp.tracker = {
    positionSec: () => (tracker ? tracker.positionSec() : 0),
    isLoaded: () => !!(tracker && tracker.isLoaded()),
  };
  // para tests headless: frecuencia actual del lowpass de calle/salón
  window.__vpp.audio.getFilterFreq = () => (filter ? filter.frequency.value : null);
  return handle;
}
