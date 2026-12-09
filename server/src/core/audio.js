/* Audio del DJ (etapa 6).
   El servidor es la fuente de verdad de la "radio en vivo" del salón:
     trackState = { status: 'playing'|'paused'|'stopped', trackId, url, name, kind,
                    startAt, offsetSec, loop, updatedAt }
   - kind: 'tracker' (módulo .mod/.xm/.s3m/.it/.mptm, sintetizado en el cliente)
     o 'audio' (clásico). Estados viejos sin kind: el cliente deduce por extensión.
   - startAt/offsetSec se interpretan con el reloj del servidor; los clientes
     usan serverNow() (RTT/2 medianas) para programar el <audio>/Web Audio.
   - El estado se persiste en data/audio.json (debounce): un restart no
     detiene el show — la pista sigue desde donde iba.
   - El catálogo son tracks.json (precargados en el cliente) + uploads del DJ
     (UPLOAD_DIR/uploads.json; por defecto client/assets/uploads). El cliente solo conoce URLs.
   - audio.state se difunde a TODAS las salas: la calle escucha el salón
     "a través del muro" (lowpass + ganancia bajas, ver audio.street en config). */
'use strict';

import fs from 'node:fs';
import path from 'node:path';

const SAVE_DEBOUNCE_MS = 500;

// 0.9.0: los módulos tracker se sintetizan en el cliente (libopenmpt/WASM);
// el resto es audio clásico (<audio>). La extensión manda; el cliente deduce
// igual si un estado viejo no trae `kind`.
const TRACKER_EXTS = new Set(['.mod', '.xm', '.s3m', '.it', '.mptm']);
export function trackKindOf(url) {
  const ext = path.extname(String(url || '').split('?')[0]).toLowerCase();
  return TRACKER_EXTS.has(ext) ? 'tracker' : 'audio';
}

export function createAudioManager({ getConfig, storageDir, broadcast, log }) {
  const cfg = () => (getConfig ? getConfig() : {});
  const CLIENT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'client');
  const TRACKS_PATH = path.join(CLIENT_DIR, 'assets', 'tracks.json');
  // Debe coincidir con createLegacyApi: el manifiesto vive junto al UPLOAD_DIR (volumen en producción)
  const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(CLIENT_DIR, 'assets', 'uploads');
  const UPLOADS_MANIFEST = process.env.UPLOADS_MANIFEST || path.join(UPLOAD_DIR, 'uploads.json');
  const STATE_PATH = path.join(storageDir, 'audio.json');

  const readJsonSafe = (file, fallback) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
  };

  const allTracks = () => [
    ...(readJsonSafe(TRACKS_PATH, { tracks: [] }).tracks || []).map(t => ({ ...t, source: 'preloaded', kind: trackKindOf(t.url) })),
    ...(readJsonSafe(UPLOADS_MANIFEST, { tracks: [] }).tracks || []).map(t => ({ ...t, kind: t.kind || trackKindOf(t.url) })),
  ];
  const findTrack = id => allTracks().find(t => t.id === String(id)) || null;

  /** Estado autoritativo (mutable solo acá). */
  let trackState = readJsonSafe(STATE_PATH, null) || {
    status: 'stopped', trackId: null, url: null, name: null,
    startAt: 0, offsetSec: 0, loop: true, updatedAt: 0,
  };
  // 0.9.1: sin pistas de fábrica, un audio.json viejo puede apuntar a una
  // pista que ya no existe (precargada eliminada o upload borrado a mano).
  // Reanudarla colgaría una URL 404 al aire: resetear a silencio.
  if (trackState.trackId && !findTrack(trackState.trackId)) {
    console.warn(`[audio] estado persistido huérfano (${trackState.trackId}): no está en el catálogo, reseteo a silencio`);
    trackState = {
      status: 'stopped', trackId: null, url: null, name: null,
      startAt: 0, offsetSec: 0, loop: true, updatedAt: Date.now(),
    };
  }
  // al re-arrancar, re-basear un `playing` persistido: el track sigue sonando
  // desde donde iba (startAt queda en "ahora", offset acumulado).
  if (trackState.status === 'playing' && trackState.startAt > 0) {
    trackState = {
      ...trackState,
      offsetSec: (Number(trackState.offsetSec) || 0) + (Date.now() - trackState.startAt) / 1000,
      startAt: Date.now(),
    };
  }

  const publicState = () => ({ ...trackState, serverNow: Date.now() });
  const currentOffsetSec = (now = Date.now()) => (
    trackState.status === 'playing'
      ? trackState.offsetSec + (now - trackState.startAt) / 1000
      : trackState.offsetSec
  );

  // ── persistencia (debounce, escritura atómica) ──
  let saveTimer = null;
  const persist = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        const tmp = STATE_PATH + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify({ ...trackState }, null, 2));
        fs.renameSync(tmp, STATE_PATH);
      } catch (e) {
        console.error('[audio] no se pudo persistir audio.json:', e.message);
      }
    }, SAVE_DEBOUNCE_MS);
    if (saveTimer.unref) saveTimer.unref();
  };

  const announce = () => {
    persist();
    try { broadcast('audio.state', publicState()); } catch (e) { console.error('[audio] broadcast falló:', e.message); }
  };

  const setTrack = (track, offsetSec = 0) => {
    trackState = {
      status: 'playing', trackId: track.id, url: track.url, name: track.name,
      kind: track.kind || trackKindOf(track.url),
      startAt: Date.now(), offsetSec: Math.max(0, Number(offsetSec) || 0), loop: true, updatedAt: Date.now(),
    };
    if (log) log('audio', { action: 'set', trackId: track.id, trackName: track.name });
    announce();
  };

  const control = action => {
    const now = Date.now();
    if (action === 'play') {
      if (trackState.status === 'playing') return { ok: true, unchanged: true };
      if (trackState.trackId) {
        trackState = { ...trackState, status: 'playing', startAt: now, updatedAt: now };
      } else {
        const first = allTracks()[0];
        if (!first) return { ok: false, error: 'no_tracks' };
        setTrack(first, 0);
        return { ok: true };
      }
    } else if (action === 'pause') {
      if (trackState.status !== 'playing') return { ok: true, unchanged: true };
      trackState = { ...trackState, status: 'paused', offsetSec: currentOffsetSec(now), startAt: 0, updatedAt: now };
    } else if (action === 'restart') {
      if (!trackState.trackId) return { ok: false, error: 'no_tracks' };
      trackState = { ...trackState, status: 'playing', startAt: now, offsetSec: 0, updatedAt: now };
    } else if (action === 'stop') {
      if (!trackState.trackId) return { ok: true, unchanged: true };
      // silencia pero conserva la pista: "play" la retoma desde el principio
      trackState = { ...trackState, status: 'stopped', startAt: 0, offsetSec: 0, updatedAt: now };
    } else if (action === 'loop') {
      trackState = { ...trackState, loop: !(trackState.loop !== false), updatedAt: now };
    } else if (action === 'skip') {
      const list = allTracks();
      if (!list.length) return { ok: false, error: 'no_tracks' };
      const idx = Math.max(0, list.findIndex(t => t.id === trackState.trackId));
      setTrack(list[(idx + 1) % list.length], 0);
      return { ok: true };
    } else {
      return { ok: false, error: 'bad_action' };
    }
    if (log) log('audio', { action: 'control', control: action, trackId: trackState.trackId });
    announce();
    return { ok: true };
  };

  /** Mensaje inicial para quien acaba de adjuntarse a una sala. */
  const stateFor = () => publicState();

  /** Resumen para el arranque del proceso. */
  const bootSummary = () => ({ status: trackState.status, name: trackState.name || null });

  return { findTrack, allTracks, setTrack, control, stateFor, bootSummary, currentOffsetSec };
}
