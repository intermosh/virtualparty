/* Pantalla gigante del salón (etapa 7) — surface video YouTube.
   - El estado vive en la CONFIG PÚBLICA: rooms.venue.screen
     { enabled, youtubeId, mode, startedAt, volume, renderWidth, mobile, geometría… }
     El admin la edita en config.html «Pantalla»; el servidor NORMALIZA el
     youtubeId (ID o URL) y, en modo sync, SELLA startedAt al cambiar el video
     → todos lo reciben por `config.updated` y arrancan desde el mismo punto.
   - screen.mode: 'live' (default) | 'sync' — para DIRECTOS vs grabados:
       live: no se pasa `start` → el iframe cae en el borde en vivo y YouTube
             mantiene alineados a todos, aunque entren horas tarde (antes, con
             start=offset-del-sellado + clamping de DVR, un cliente arrancaba
             "del principio" y el otro quedaba en vivo).
       sync: start = serverNow − startedAt (arranque común ±s) — para videos
             programados/grabados (ej. un show), como antes.
   - El <iframe> no deja controlar volumen/mute por query params → se usa el
     YouTube IFrame Player API (mute real para la calle y para DJ-sonando).
   - Volumen resultante:
       salón, sin DJ      → screen.volume
       salón + DJ sonando → 0 / duckLevel / volume   (audio.screenWhenTrackPlaying: mute|duck|keep)
       calle              → 0 / duckLevel / volume   (audio.street.screenAudio: mute|duck|keep)
   - En móviles (mobile=tap-to-load) o si el navegador bloquea el autoplay,
     la pantalla queda en «tocá para ver» hasta un gesto (no rompe la fiesta).
   - La overlay HTML se proyecta sobre la pared norte con la cámara del engine
     (matrix CSS); el video no recibe clicks (la pantalla no es interactiva). */
'use strict';

const YT_API_SRC = 'https://www.youtube.com/iframe_api';

export function createBigScreen({ clock, getStage, getScreenCfg, getAudioCfg, getAudioEnergy, onEvent }) {
  const $ = sel => document.querySelector(sel);
  const overlay = $('#bigScreen');
  const slot = $('#bigScreenSlot');
  const tapBtn = $('#bigScreenTap');
  const noop = () => ({ dispose() {}, refreshConfig() {}, refreshMix() {}, getState: () => ({ available: false }) });
  if (!overlay || !slot || !tapBtn) return noop();

  const emit = (type, message) => { try { onEvent && onEvent(type, message); } catch { /* noop */ } };
  const cfg = () => (getScreenCfg && getScreenCfg()) || null;
  const audioCfg = () => (getAudioCfg && getAudioCfg()) || {};
  const djPlaying = () => !!(getAudioEnergy && getAudioEnergy());
  const stage = () => (getStage ? getStage() : 'venue') || 'venue';
  const isCoarse = () => {
    try { return window.matchMedia('(pointer: coarse)').matches || Math.min(window.innerWidth, window.innerHeight) < 600; }
    catch { return false; }
  };

  let player = null;
  let playerReady = false;
  let loadedId = '';
  let loadedMode = '';
  let mountedOffset = null; // segundos de start usados al montar (null en live)
  let ytApiPromise = null;
  let mountInFlight = false;
  let tapAccepted = false;

  const baseVolume = c => Math.max(0, Math.min(100, Number(c?.volume) ?? 80));
  const duckPercent = () => {
    const n = Number(audioCfg().duckLevel);
    return Math.round(Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0.15)) * 100);
  };
  const targetVolume = c => {
    if (stage() === 'street') {
      const m = (audioCfg().street || {}).screenAudio || 'mute';
      if (m === 'mute') return 0;
      if (m === 'duck') return duckPercent();
      return baseVolume(c);
    }
    if (djPlaying()) {
      const m = audioCfg().screenWhenTrackPlaying || 'mute';
      if (m === 'mute') return 0;
      if (m === 'duck') return duckPercent();
    }
    return baseVolume(c);
  };

  function applyMix() {
    const c = cfg();
    if (!player || !playerReady) return;
    const vol = targetVolume(c);
    try {
      if (vol <= 0) { player.mute(); return; }
      player.unMute();
      player.setVolume(vol);
    } catch { /* la API aún no está lista */ }
  }

  function loadApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { try { if (typeof prev === 'function') prev(); } catch { /* noop */ } resolve(); };
      const s = document.createElement('script');
      s.src = YT_API_SRC;
      s.async = true;
      s.onerror = () => reject(new Error('No se pudo cargar el reproductor de YouTube'));
      document.head.appendChild(s);
      setTimeout(() => reject(new Error('El reproductor de YouTube tardó demasiado')), 12000);
    });
    return ytApiPromise;
  }

  function showTap(label) {
    tapBtn.hidden = false;
    if (label) tapBtn.textContent = label;
  }
  const hideTap = () => { tapBtn.hidden = true; };

  function teardownPlayer() {
    if (player) { try { player.destroy(); } catch { /* noop */ } }
    player = null; playerReady = false; loadedId = ''; loadedMode = ''; mountedOffset = null;
  }

  function mountPlayer() {
    const c = cfg();
    if (!c?.enabled || !c?.youtubeId) { teardownPlayer(); hideTap(); return; }
    const tapGate = (c.mobile || 'tap-to-load') !== 'auto' && isCoarse() && !tapAccepted;
    if (tapGate) { showTap('📺 Tocá para ver la pantalla'); return; }
    hideTap();
    const modeOf = c => ((c?.mode || 'live') !== 'sync' ? 'live' : 'sync');
    if (player && loadedId === c.youtubeId && loadedMode === modeOf(c)) { applyMix(); return; }
    if (mountInFlight) return;
    mountInFlight = true;
    teardownPlayer();
    loadApi()
      .then(() => {
        const latest = cfg();
        if (!latest?.enabled || !latest?.youtubeId) return;
        const gate = (latest.mobile || 'tap-to-load') !== 'auto' && isCoarse() && !tapAccepted;
        if (gate) { showTap('📺 Tocá para ver la pantalla'); return; }
        slot.innerHTML = '';
        const holder = document.createElement('div');
        holder.id = 'bigScreenFrame';
        slot.appendChild(holder);
        // live: sin start → borde en vivo (YouTube alinea a todos los espectadores)
        // sync: arranque común desde el sellado del cambio de video
        loadedId = latest.youtubeId;
        loadedMode = (latest.mode || 'live') !== 'sync' ? 'live' : 'sync';
        const isLive = loadedMode === 'live';
        const offset = isLive ? undefined : Math.max(0, Math.floor((clock.serverNow() - (Number(latest.startedAt) || Date.now())) / 1000));
        mountedOffset = offset === undefined ? null : offset;
        player = new window.YT.Player(holder, {
          videoId: latest.youtubeId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1, ...(offset !== undefined ? { start: offset } : {}),
            controls: 0, rel: 0, modestbranding: 1,
            disablekb: 1, iv_load_policy: 3, playsinline: 1, fs: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: ev => {
              playerReady = true;
              applyMix();
              try { ev.target.playVideo(); } catch { /* bloqueado: se ofrece el tap */ }
              setTimeout(() => {
                try {
                  const st = player && player.getPlayerState ? player.getPlayerState() : 1;
                  if (st !== 1 && st !== 3) showTap('▶️ Tocá para reproducir la pantalla');
                } catch { /* la API difiere; no pasa nada */ }
              }, 1800);
            },
            onError: () => showTap('⚠️ Video no disponible'),
          },
        });
      })
      .catch(() => showTap('📺 Sin señal — tocá para reintentar la pantalla'))
      .finally(() => { mountInFlight = false; });
  }

  tapBtn.addEventListener('click', () => {
    tapAccepted = true;
    hideTap();
    const c = cfg();
    if (playerReady && player) {
      try { player.unMute(); applyMix(); player.playVideo(); } catch { /* noop */ }
      return;
    }
    if (c?.enabled && c?.youtubeId) mountPlayer();
    else refreshConfig();
  });

  /** Re-lee la config pública (tras config.updated): monta/desmonta y aplica mezcla. */
  function refreshConfig() {
    const c = cfg();
    if (!c?.enabled || !c?.youtubeId) { teardownPlayer(); hideTap(); return; }
    const modeNow = (c?.mode || 'live') !== 'sync' ? 'live' : 'sync';
    if (player && loadedId !== c.youtubeId) teardownPlayer(); // el servidor selló startedAt: re-sincronizar
    else if (player && loadedMode !== modeNow) teardownPlayer(); // cambió live↔sync: re-montar con/sin start
    mountPlayer();
    applyMix();
  }

  /** Aplica solo audio (DJ pausó/reanudó, cambió la etapa calle↔salón, cambió duckLevel). */
  function refreshMix() { applyMix(); }

  // ── loop de layout: proyecta la overlay sobre la pared norte cada frame ──
  let raf = 0;
  const layout = () => {
    raf = requestAnimationFrame(layout);
    const c = cfg();
    const engine = window.__vpp && window.__vpp.engine;
    const r = (c?.enabled && c?.youtubeId && stage() === 'venue' && engine?.surfaceScreenRect) ? engine.surfaceScreenRect() : null;
    if (!r || r.w < 10 || r.h < 10) { overlay.hidden = true; return; }
    const cos = (r.b.x - r.a.x) / r.w;
    const sin = (r.b.y - r.a.y) / r.w;
    overlay.style.width = r.w + 'px';
    overlay.style.height = r.h + 'px';
    // r.a es la ESQUINA INFERIOR (piso del muro): la caja arranca en su esquina superior
    // (y − alto) para quedar pegada al muro, de arriba hacia abajo.
    // CSS matrix() exige e/f UNITLESS (px implícitos del sistema local)
    overlay.style.transform = `matrix(${cos}, ${sin}, 0, 1, ${r.a.x}, ${r.a.y - r.h})`;
    overlay.hidden = false;
    if (!player && tapBtn.hidden) mountPlayer(); // engine recién montado después que la config
  };
  raf = requestAnimationFrame(layout);

  window.__vpp = window.__vpp || {};
  window.__vpp.screen = {
    refreshConfig,
    refreshMix,
    getState: () => ({
      mounted: !!player,
      ready: playerReady,
      videoId: loadedId || null,
      mode: loadedMode || null,
      offsetSec: mountedOffset,
      overlayHidden: overlay.hidden,
      tapShown: !tapBtn.hidden,
    }),
  };

  const handle = {
    refreshConfig,
    refreshMix,
    getState: window.__vpp.screen.getState,
    dispose: () => { cancelAnimationFrame(raf); teardownPlayer(); overlay.hidden = true; },
  };
  return handle;
}
