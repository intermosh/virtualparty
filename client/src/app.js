/* Ciberdelia v2 — etapas 1-4: creador + sesión reanudable + mundo + movimiento/presencia + canje de código. */
'use strict';

import { createNet } from './core/net.js';
import { createClock } from './core/clock.js';
import { loadCharacters, bakeSprite, splitSkinId, parseCompositeId, invalidateCharactersCache } from './core/sprites.js';
import { enterGame, exitGame } from './game.js';
import { profile, sessionToken, prefs, deviceId } from './core/prefs.js';
import { createLiveAudio } from './audio.js';
import { createBigScreen } from './screen.js';

const $ = (sel, root = document) => root.querySelector(sel);

const ui = {
  views: { creator: $('#viewCreator'), street: $('#viewStreet') },
  connChip: $('#connChip'),
  connText: $('#connText'),
  form: $('#creatorForm'),
  nameInput: $('#nameInput'),
  nameCount: $('#nameCount'),
  avatarPreview: $('#avatarPreview'),
  headPrev: $('#headPrev'),
  headNext: $('#headNext'),
  outfitPrev: $('#outfitPrev'),
  outfitNext: $('#outfitNext'),
  colorGrid: $('#colorGrid'),
  skinGrid: $('#skinGrid'),
  error: $('#creatorError'),
  submit: $('#creatorSubmit'),
  changeBtn: $('#creatorChange'),
  replaced: $('#replacedOverlay'),
  replacedUseHere: $('#replacedUseHere'),
  replacedDismiss: $('#replacedDismiss'),
  toast: $('#toast'),
  redeem: {
    overlay: $('#redeemOverlay'),
    title: $('#redeemTitle'),
    form: $('#redeemForm'),
    input: $('#redeemInput'),
    error: $('#redeemError'),
    submit: $('#redeemSubmit'),
    close: $('#redeemClose'),
  },
  wall: {
    overlay: $('#wallOverlay'),
    form: $('#wallForm'),
    input: $('#wallInput'),
    count: $('#wallCount'),
    error: $('#wallError'),
    submit: $('#wallSubmit'),
    close: $('#wallClose'),
  },
  arcade: {
    overlay: $('#arcadeOverlay'),
    frame: $('#arcadeFrame'),
    close: $('#arcadeClose'),
  },
  door: $('#doorTransition'),
  exit: $('#gameExit'),
  chat: {
    wrap: $('#chatWrap'),
    log: $('#chatLog'),
    bar: $('#chatBar'),
    input: $('#chatInput'),
    sendBtn: $('#chatSendBtn'),
    bubbleBtn: $('#bubbleBtn'),
    scopeBtn: $('#chatScopeBtn'),
    lockNote: $('#chatLockNote'),
    picker: $('#bubblePicker'),
    mutedBanner: $('#mutedBanner'),
    mutedCountdown: $('#mutedCountdown'),
  },
  mod: {
    popover: $('#modPopover'),
    targetName: $('#modTargetName'),
    close: $('#modClose'),
  },
  kicked: {
    overlay: $('#kickedOverlay'),
    detail: $('#kickedDetail'),
    leave: $('#kickedLeave'),
  },
  dj: {
    btn: $('#djBtn'),
    console: $('#djConsole'),
    close: $('#djClose'),
    status: $('#djStatus'),
    playPause: $('#djPlayPause'),
    stop: $('#djStop'),
    loop: $('#djLoop'),
    restart: $('#djRestart'),
    skip: $('#djSkip'),
    trackList: $('#djTracks'),
    uploadBtn: $('#djUploadBtn'),
    uploadInput: $('#djUploadInput'),
    uploadStatus: $('#djUploadStatus'),
    uploadHelp: $('#djUploadHelp'),
    tokenRow: $('#djTokenRow'),
    tokenInput: $('#djTokenInput'),
    tokenSave: $('#djTokenSave'),
    tokenCancel: $('#djTokenCancel'),
  },
  act: {
    dance: $('#actDance'),
    jump: $('#actJump'),
    wave: $('#actWave'),
    sit: $('#actSit'),
  },
  mic: {
    popover: $('#micPopover'),
    close: $('#micClose'),
    brindis: $('#brindisBtn'),
    form: $('#announceForm'),
    input: $('#announceInput'),
  },
  staffBanner: {
    el: $('#staffBanner'),
    icon: $('#staffBannerIcon'),
    text: $('#staffBannerText'),
  },
  nowPlaying: $('#nowPlaying'),
  nowPlayingText: $('#nowPlayingText'),
  audioUnlock: $('#audioUnlock'),
};

const state = {
  charactersDoc: null,
  selectedAvatar: null,
  handshook: false,
  sessionActive: false,
  names: { minLength: 2, maxLength: 16, blocklist: [] },
  savedProfile: null,
  resumePending: false, // true si el hello en vuelo es una reanudación (no un alta nueva)
  session: null,        // último session.state conocido (para transiciones etapa 4)
  enteringVenue: false, // canje en curso: session.state con stage=venue no reentra por su cuenta
  switchingStage: false, // puerta stage.go: session.state no reentra por su cuenta
  chatScope: 'local',   // 'local' | 'global' (solo con cap chat.global)
  rolesCfg: {},         // config pública de roles (para espejar caps en la UI; el servidor manda)
  roomsCfg: {},         // config pública de salas (chat/bubbles habilitados)
  audioCfg: {},         // etapa 6: config pública de audio (audio.street, sync…)
  roomsScreen: {},      // etapa 7: config pública de la pantalla (rooms.venue.screen)
  actionsCfg: {},       // etapa 8: config pública de acciones (actions.*)
  ownAction: null,      // acción activa propia (interruptora; el servidor manda)
  tracksCatalog: [],    // etapa 6: catálogo de /api/tracks para la consola del DJ
  lastAudio: null,      // etapa 6: último audio.state del servidor
  maxChatLines: 12,
  chatMaxLength: 140,
  muteTimer: null,
  modTarget: null,      // { userId, name }
};

// mensajes del mundo (room.state/path, user.joined/left): se entregan al engine;
// si aún está cargando, se encolan y flushGameMessages los entrega al montar.
const GAME_TYPES = new Set(['room.state', 'room.path', 'user.joined', 'user.left', 'bubble.show', 'chat.message', 'room.action', 'wall.state', 'wall.message']);
const pendingGameMsgs = [];
function routeGameMessage(msg) {
  const engine = window.__vpp && window.__vpp.engine;
  if (engine && engine.handleMessage) {
    engine.handleMessage(msg);
    return;
  }
  pendingGameMsgs.push(msg);
}
function flushGameMessages() {
  const engine = window.__vpp && window.__vpp.engine;
  if (!engine || !engine.handleMessage) return;
  while (pendingGameMsgs.length) engine.handleMessage(pendingGameMsgs.shift());
}

// ── etapa 8/14: acciones de avatar (toggle) + micrófono de staff ──
const actionsEnabled = () => state.actionsCfg?.enabled !== false;
const ACTION_BTNS = () => ({ dance: ui.act.dance, jump: ui.act.jump, wave: ui.act.wave });
function refreshActionButtons() {
  const show = actionsEnabled() && !!state.session;
  for (const [key, btn] of Object.entries(ACTION_BTNS())) {
    btn.hidden = !show;
    btn.classList.toggle('active', state.ownAction === key);
    btn.setAttribute('aria-pressed', state.ownAction === key ? 'true' : 'false');
  }
}
/** Fija (o suelta) la acción activa propia a partir del eco del servidor. */
function setOwnActionFromServer(d) {
  const action = d?.action;
  if (action !== 'dance' && action !== 'wave' && action !== 'jump') return;
  if (d?.active === false) {
    if (state.ownAction === action) state.ownAction = null;
  } else {
    state.ownAction = action; // el servidor reemplaza: una acción a la vez
  }
  refreshActionButtons();
}
function sendAction(action) {
  if (!actionsEnabled()) { toast('Las acciones están apagadas', 2200); return; }
  net.send('action.play', { action }); // el servidor valida y devuelve el estado real (room.action)
}
let staffBannerTimer = null;
function showStaffBanner({ text, by, role }) {
  if (!text) return;
  const icon = badgeOf(role) || '📢';
  ui.staffBanner.icon.textContent = icon;
  ui.staffBanner.text.textContent = by ? `${by}: ${text}` : String(text);
  ui.staffBanner.el.hidden = false;
  if (staffBannerTimer) clearTimeout(staffBannerTimer);
  staffBannerTimer = setTimeout(() => { ui.staffBanner.el.hidden = true; }, 4600);
  // campanilla suave (best effort: el navegador puede tener el AudioContext suspendido)
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) {
      const ctx = new Ctx();
      const now = ctx.currentTime;
      [[880, 0], [1174.66, 0.18]].forEach(([freq, dt]) => {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = freq;
        g.gain.setValueAtTime(0, now + dt);
        g.gain.linearRampToValueAtTime(0.18, now + dt + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, now + dt + 0.32);
        o.connect(g); g.connect(ctx.destination);
        o.start(now + dt); o.stop(now + dt + 0.35);
      });
      setTimeout(() => ctx.close?.(), 1200);
    }
  } catch { /* sin campanilla; el banner se ve igual */ }
}
const micAllowed = () => actionsEnabled() && state.actionsCfg?.staffAnnounce !== false && capsOf().has('staff.announce');
function openMicPopover() {
  if (!micAllowed()) { toast('Solo el staff puede tomar el micrófono 🎙️', 2600); return; }
  ui.mic.popover.hidden = false;
  ui.mic.input.value = '';
  ui.mic.input.focus();
}
function closeMicPopover() { ui.mic.popover.hidden = true; }
function sendAnnounce(text) {
  const clean = String(text || '').trim().slice(0, 140);
  if (!clean) return;
  net.send('staff.announce', { text: clean });
  closeMicPopover();
}

// ── toast ─────────────────────────────────────────────
let toastTimer = null;
// etapa 9 (live-apply): la sala se reconstruyó por un guardado del editor
window.addEventListener('vpp:rooms-updated', () => toast('La sala se actualizó ✨', 2400));

function toast(msg, ms = 3200) {
  ui.toast.textContent = msg;
  ui.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast.hidden = true; }, ms);
}

// ── conexión (chip superior) ───────────────────────────
const net = createNet();
const clock = createClock(net);

// ── etapa 6: audio del DJ (radio en vivo) ──
// El servidor es la fuente de verdad (mensaje `audio.state`); acá solo
// programar el <audio> y pintar los chips.
const liveAudio = createLiveAudio({
  clock,
  getStage: () => state.session?.stage || 'street',
  getAudioCfg: () => state.audioCfg || {},
  onEvent: handleAudioEvent,
});

const screenCtl = createBigScreen({
  clock,
  getStage: () => state.session?.stage || 'street',
  getScreenCfg: () => state.roomsScreen,
  getAudioCfg: () => state.audioCfg || {},
  getAudioEnergy: () => (window.__vpp && window.__vpp.audioEnergy) || 0,
  onEvent: (type, message) => {
    if (type === 'error') toast(message || 'Error de pantalla', 3600);
  },
});

function handleAudioEvent(type, detail) {
  if (type === 'state') {
    // 0.9.0: mientras carga un módulo remoto, DJ y oyentes ven «cargando…»
    state.audioLoading = detail?.status === 'loading';
    if (detail?.status === 'loading') {
      ui.nowPlayingText.textContent = `⏳ Cargando: ${detail?.name || 'módulo'}`;
      ui.nowPlaying.hidden = false;
    } else if (detail?.status === 'playing' && detail?.name) {
      ui.nowPlayingText.textContent = detail.name;
      ui.nowPlaying.hidden = false;
    } else {
      ui.nowPlaying.hidden = true;
    }
    refreshActionButtons();
  refreshDjUI();
  } else if (type === 'unlock') {
    ui.audioUnlock.hidden = !detail?.needed;
  } else if (type === 'error') {
    toast(detail?.message || 'Error de audio', 3400);
  }
  screenCtl.refreshMix(); // mute/duck al ritmo del DJ
}

// ── subida de MP3 propios (POST /upload, token admin una vez por pestaña) ──
// Mismo almacén que el resto de herramientas admin (editor/objetos/config): sessionStorage 'vpp.admin'.
const djAdminToken = {
  get: () => { try { return sessionStorage.getItem('vpp.admin') || ''; } catch { return ''; } },
  set: t => { try { sessionStorage.setItem('vpp.admin', t); } catch {} },
  clear: () => { try { sessionStorage.removeItem('vpp.admin'); } catch {} },
};
const TRACKER_ACCEPT = '.mod,.xm,.s3m,.it,.mptm';
const LEGACY_ACCEPT = '.mp3,.wav,.ogg,.m4a,.aac,.flac';
const TRACKER_EXTS = ['.mod', '.xm', '.s3m', '.it', '.mptm'];
const LEGACY_EXTS = ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac'];
// espejos de la config pública (el servidor es autoridad; defaults = defaults del servidor)
const uploadCfgLive = () => state.audioCfg?.upload || {};
const legacyAudioOn = () => uploadCfgLive().legacyAudioEnabled === true;
const maxModuleBytesLive = () => {
  const mb = Number(uploadCfgLive().maxModuleMb);
  return (Number.isFinite(mb) && mb > 0 ? Math.min(mb, 16) : 4) * 1024 * 1024;
};
const maxLegacyBytesLive = () => {
  const mb = Number(state.audioCfg?.maxUploadMb);
  return (Number.isFinite(mb) && mb > 0 ? mb : 60) * 1024 * 1024;
};
let pendingUploadFile = null;
let lastUploadUiKey = '';

// accept, botón y ayuda según flags en vivo (solo toca el DOM si algo cambió)
function refreshDjUploadUI() {
  if (!ui.dj.uploadInput || !ui.dj.uploadBtn) return;
  const legacy = legacyAudioOn();
  const key = JSON.stringify([legacy, maxModuleBytesLive(), maxLegacyBytesLive()]);
  if (key === lastUploadUiKey) return;
  lastUploadUiKey = key;
  const modMb = (maxModuleBytesLive() / 1048576).toFixed(0);
  ui.dj.uploadInput.accept = legacy ? `${TRACKER_ACCEPT},${LEGACY_ACCEPT}` : TRACKER_ACCEPT;
  ui.dj.uploadBtn.textContent = legacy ? '⬆️ Subir módulo o audio' : '⬆️ Subir módulo';
  ui.dj.uploadBtn.title = legacy
    ? 'Subir un módulo tracker o audio clásico (rol DJ/Artista; o token admin)'
    : 'Subir un módulo tracker .mod/.xm/.s3m/.it/.mptm (rol DJ/Artista; o token admin)';
  if (ui.dj.uploadHelp) {
    ui.dj.uploadHelp.textContent = legacy
      ? `Módulos ${TRACKER_ACCEPT} (máx ${modMb} MB) o audio ${(maxLegacyBytesLive() / 1048576).toFixed(0)} MB`
      : `Módulos ${TRACKER_ACCEPT} · máx ${modMb} MB`;
  }
}

function setDjUploadStatus(text, kind /* '' | 'ok' | 'error' */) {
  if (!ui.dj.uploadStatus) return;
  ui.dj.uploadStatus.textContent = text || '';
  ui.dj.uploadStatus.classList.toggle('ok', kind === 'ok');
  ui.dj.uploadStatus.classList.toggle('error', kind === 'error');
}
function showDjTokenRow(show) {
  if (ui.dj.tokenRow) ui.dj.tokenRow.hidden = !show;
  if (show && ui.dj.tokenInput) { ui.dj.tokenInput.value = ''; ui.dj.tokenInput.focus(); }
}
function djUploadDone(track) {
  state.tracksCatalog = [...(state.tracksCatalog || []).filter(t => t.id !== track.id), track];
  renderDjTracks();
  setDjUploadStatus(`✓ «${track.name}» subido`, 'ok');
  setTimeout(() => setDjUploadStatus('', ''), 2600);
}
// credencial para subir: sesión propia con cap audio.upload (DJ/Artista) si existe; si no, token admin guardado
const audioUploadCredential = () => {
  if (capsOf().has('audio.upload')) {
    const t = sessionToken.load();
    if (t) return { kind: 'session', token: t };
  }
  const admin = djAdminToken.get();
  return admin ? { kind: 'admin', token: admin } : null;
};

async function djDoUpload(file, cred) {
  if (ui.dj.uploadBtn) ui.dj.uploadBtn.disabled = true;
  setDjUploadStatus('Subiendo…', '');
  try {
    const r = await fetch(window.vppApi('/upload?name=' + encodeURIComponent(file.name || 'track.mp3')), {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + cred.token },
      body: file,
    });
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      // 0.9.0: errores tipados de /upload con mensaje en castellano (no son de auth: no pedir token)
      const UPLOAD_ES = {
        legacy_audio_disabled: 'La subida de MP3 está desactivada; subí un módulo.',
        tracker_disabled: 'La subida de módulos está desactivada.',
        format_not_supported: 'Formato no soportado: subí un módulo (.mod .xm .s3m .it .mptm).',
        bad_module: 'El archivo no es un módulo válido.',
        quota_exceeded: 'Cuota de uploads agotada.',
        module_too_big: e.detail || 'El módulo supera el tope.',
      };
      if (e.error && UPLOAD_ES[e.error]) {
        setDjUploadStatus(UPLOAD_ES[e.error], 'error');
        return;
      }
      if (r.status === 413) {
        setDjUploadStatus(e.detail || e.error || 'Archivo demasiado grande', 'error');
        return;
      }
      if (r.status === 401 || r.status === 403) {
        pendingUploadFile = file; // conservar para reintentar
        if (cred.kind === 'admin') {
          djAdminToken.clear();
          setDjUploadStatus('Token inválido — probá de nuevo', 'error');
        } else {
          setDjUploadStatus('El servidor no aceptó el permiso DJ — probá con token admin', 'error');
        }
        showDjTokenRow(true);
        return;
      }
      setDjUploadStatus(e.error || `Error al subir (${r.status})`, 'error');
      return;
    }
    const { track } = await r.json();
    if (track) djUploadDone(track);
  } catch {
    setDjUploadStatus('Sin conexión — no se subió', 'error');
  } finally {
    if (ui.dj.uploadBtn) ui.dj.uploadBtn.disabled = false;
    if (ui.dj.uploadInput) ui.dj.uploadInput.value = '';
  }
}
function djHandleUploadFile(file) {
  if (!file) return;
  // 0.9.0: prevalidación en cliente (extensión y tamaño; el servidor es autoridad)
  const ext = '.' + String(file.name || '').split('.').pop().toLowerCase();
  const isTracker = TRACKER_EXTS.includes(ext);
  const isLegacy = LEGACY_EXTS.includes(ext);
  if (isLegacy && !legacyAudioOn()) {
    setDjUploadStatus('La subida de MP3 está desactivada; subí un módulo.', 'error');
    return;
  }
  if (!isTracker && !isLegacy) {
    setDjUploadStatus('Formato no soportado: subí un módulo (.mod .xm .s3m .it .mptm).', 'error');
    return;
  }
  const cap = isTracker ? maxModuleBytesLive() : maxLegacyBytesLive();
  if (file.size > cap) { setDjUploadStatus(`El archivo supera ${(cap / 1048576).toFixed(0)} MB`, 'error'); return; }
  if (file.size < (isTracker ? 100 : 1024)) { setDjUploadStatus('Archivo vacío o corrupto', 'error'); return; }
  const cred = audioUploadCredential();
  if (!cred) { pendingUploadFile = file; showDjTokenRow(true); setDjUploadStatus(capsOf().has('audio.upload') ? 'Error de sesión — recargá la página' : 'Necesitás token admin (o un rol DJ/Artista)', ''); return; }
  pendingUploadFile = null;
  djDoUpload(file, cred);
}

// re-lee la config pública y aplica TODO (config.updated y reconexión usan la misma ruta)
function reapplyPublicConfig({ engine = false } = {}) {
  if (engine) {
    const eng = window.__vpp && window.__vpp.engine;
    if (eng && eng.applyConfigUpdate) eng.applyConfigUpdate();
  }
  // el servidor no reenvía el config completo: re-leer la copia pública y
  // aplicar TODO desde ella (audio.street.* y rooms.venue.screen.*)
  fetch(window.vppApi('/api/config')).then(r => (r.ok ? r.json() : null)).then(cfg => {
    if (!cfg) return;
    if (cfg.roles) state.rolesCfg = cfg.roles;
    if (cfg.rooms) state.roomsCfg = cfg.rooms;
    if (cfg.audio) state.audioCfg = cfg.audio;
    if (cfg.rooms?.venue?.screen) state.roomsScreen = cfg.rooms.venue.screen;
    if (cfg.actions) state.actionsCfg = cfg.actions;
    refreshActionButtons();
    liveAudio.applyStageAudio(state.session?.stage || 'street'); // audio.street.* aplica en vivo
    refreshDjUploadUI(); // audio.upload.* aplica en vivo (accept/texto del botón)
    screenCtl.refreshConfig(); // rooms.venue.screen.* aplica en vivo (nuevo video → startedAt del servidor)
    if (cfg.chat) {
      state.maxChatLines = Number(cfg.chat.maxLines) || 12;
      state.chatMaxLength = Number(cfg.chat.maxLength) || 140;
      state.chatTtlMs = Number(cfg.chat.ttlMs) || 5000;
      ui.chat.input.maxLength = state.chatMaxLength;
    }
    refreshChatBar();
  }).catch(() => {});
}

// reinicio del servidor: sin texto ni anuncios — apenas una luz naranja que titila.
// (el servidor avisa con server.restarting antes de cerrar las conexiones; reconectamos solos)
function showRestartDot() {
  const dot = document.getElementById('restartDot');
  if (dot) dot.hidden = false;
}
function hideRestartDot() {
  const dot = document.getElementById('restartDot');
  if (dot) dot.hidden = true;
}

function setConn(mode, text) {
  ui.connChip.className = 'conn-chip conn-' + mode;
  // text === null → conservar el texto actual (p. ej. el contador del engine);
  // solo cambian el modo (color/dot) y el texto lo reescribe updateChip().
  if (text !== null && text !== undefined) ui.connText.textContent = text;
}
let hadConnectedEver = false;
net.on('open', () => {
  setConn('connecting', 'conectando…');
  hideRestartDot(); // abierto de nuevo: el punto de reinicio ya no aplica
  const token = sessionToken.load();
  if (token) {
    // toda reconexión reanuda con el mismo token (adoptar/supersede automático)
    net.send('session.hello', { protocol: 1, token, deviceId: deviceId() });
  }
  if (hadConnectedEver) {
    // reconexión (no el primer connect): lo que cambió fuera de línea se re-sincroniza
    reapplyPublicConfig({ engine: true });
    toast('Reconectado ✨', 1800);
  }
  hadConnectedEver = true;
});
net.on('close', () => setConn('offline', 'reconectando…'));
net.on('replaced', () => {
  setConn('offline', 'sesión en otra pestaña');
  ui.replaced.hidden = false;
});
clock.onSync(() => setConn('online', null)); // no pisar el contador de conectados

// ── canje de código: overlay de la ventanita ─────────
let redeemBusy = false;
function redeemSettled() {
  redeemBusy = false;
  if (ui.redeem.submit) ui.redeem.submit.disabled = false;
}
function openRedeem() {
  ui.redeem.overlay.hidden = false;
  ui.redeem.error.hidden = true;
  ui.redeem.input.value = '';
  ui.redeem.submit.disabled = false;
  setTimeout(() => ui.redeem.input.focus(), 60);
}
function closeRedeem() {
  ui.redeem.overlay.hidden = true;
}

// ── La Pared: popup para dejar un mensaje en el muro ────
let wallBusy = false;
function openWall() {
  ui.wall.overlay.hidden = false;
  ui.wall.error.hidden = true;
  ui.wall.input.value = '';
  ui.wall.count.textContent = '0/60';
  ui.wall.submit.disabled = false;
  setTimeout(() => ui.wall.input.focus(), 60);
}
function closeWall() {
  ui.wall.overlay.hidden = true;
}
function wallError(msg) {
  ui.wall.error.textContent = msg;
  ui.wall.error.hidden = false;
  ui.wall.submit.disabled = false;
}

// ── Arcade: ventana sin decoración con el juego configurado ────
function openArcade(url) {
  // el server validó la url del pool (http(s) o path propio); fallback al demo incluido
  const src = (typeof url === 'string' && url) ? url : '/games/arcade-demo.html';
  if (ui.arcade.frame.getAttribute('src') !== src) ui.arcade.frame.setAttribute('src', src);
  ui.arcade.overlay.hidden = false;
}
function closeArcade() {
  ui.arcade.overlay.hidden = true;
  // descargar el juego al cerrar: teclas liberadas, audio parado
  ui.arcade.frame.setAttribute('src', 'about:blank');
}
function redeemError(msg) {
  ui.redeem.error.textContent = msg;
  ui.redeem.error.hidden = false;
  ui.redeem.submit.disabled = false;
}
function showDoorTransition() {
  if (!ui.door) return;
  ui.door.hidden = false;
  // doble rAF: deja que el browser pinte el estado inicial antes de transicionar
  requestAnimationFrame(() => requestAnimationFrame(() => ui.door.classList.add('show')));
}
function hideDoorTransition() {
  if (!ui.door) return;
  ui.door.classList.remove('show');
  setTimeout(() => { ui.door.hidden = true; }, 420);
}
function enterVenueThroughDoor(d) {
  // el servidor ya movió la sesión al salón (code.ok). Desmontamos la calle YA
  // (para que nada de la calle pise el room.state nuevo) y cargamos el venue.
  redeemSettled();
  state.enteringVenue = true;
  closeRedeem();
  const venueSession = { ...(state.session || {}), stage: 'venue', role: (d && d.role) || 'attendee', pos: (d && d.pos) || undefined };
  state.session = venueSession;
  showDoorTransition();
  exitGame(); // descarta la engine de la calle sincrónicamente
  showStreet(venueSession, false)
    .catch(() => {})
    .finally(() => {
      hideDoorTransition();
      state.enteringVenue = false;
    });
  toast('¡Bienvenido al salón! 🪩', 2800);
}

// ── puerta calle ↔ salón (0.9.4): cruzar con el ticket intacto, sin recargar ──
function switchStageThroughDoor(stage, d, welcomeToast) {
  state.switchingStage = true;
  closeRedeem();
  closeMicPopover();
  closeArcade();
  closeWall();
  const nextSession = { ...(state.session || {}), stage, pos: (d && d.pos) || undefined };
  state.session = nextSession;
  showDoorTransition();
  exitGame(); // descarta la engine vieja sincrónicamente
  showStreet(nextSession, false)
    .catch(() => {})
    .finally(() => {
      hideDoorTransition();
      state.switchingStage = false;
    });
  if (welcomeToast) toast(welcomeToast, 2800);
}

// ── botón 🚪 (0.9.4): en el salón sale a la calle (conserva la entrada); en la calle sale de la fiesta ──
function handleExitButton() {
  if ((state.session?.stage || 'street') === 'venue') {
    net.send('stage.go', { stage: 'street' });
    return;
  }
  try { sessionToken.clear(); } catch { /* noop */ }
  try { profile.clear(); } catch { /* noop */ }
  location.reload();
}

// ── ventanita (0.9.4): con entrada canjeada te deja pasar sin pedir el código ──
function handleBoothTap() {
  if (state.session && state.session.role && state.session.role !== 'guest') {
    net.send('stage.go', { stage: 'venue' });
    return;
  }
  openRedeem();
}

// ── etapa 5: chat de proximidad + burbujas + moderación ─────────
const BUBBLES = ['👍','❤️','😂','😮','🎉','🥳','👏','🔥','💃','🕺','🙌','😍','🤝','🍻','🎶','😎','🤩','✨','💜','🙏'];
const capsOf = () => new Set(state.rolesCfg?.[state.session?.role]?.caps || []);
const BADGE_EMOJI_FALLBACK = { badge_dj: '🎧', badge_mod: '🛡️', badge_artist: '🎙️' };
const badgeOf = role => (state.actionsCfg?.badgeEmojis?.[state.rolesCfg?.[role]?.badge] || BADGE_EMOJI_FALLBACK[state.rolesCfg?.[role]?.badge] || '');
const roleClassOf = role => (role === 'dj' ? 'who-dj' : role === 'moderator' ? 'who-mod' : role === 'artist' ? 'who-artist' : '');

function refreshChatBar() {
  const stage = state.session?.stage || 'street';
  const roomCfg = state.roomsCfg?.[stage] || {};
  const caps = capsOf();
  const canLocal = caps.has('chat.local');
  const canGlobal = caps.has('chat.global');
  const canBubbles = caps.has('bubbles.use');
  const muted = !!state.session?.muted;
  ui.chat.wrap.hidden = false;
  // burbujas
  ui.chat.bubbleBtn.hidden = !(roomCfg.bubbles !== false && canBubbles);
  // barra de texto
  if (roomCfg.chat && canLocal) {
    ui.chat.bar.hidden = false;
    ui.chat.lockNote.hidden = true;
    ui.chat.input.disabled = muted;
    ui.chat.sendBtn.disabled = muted;
    ui.chat.input.placeholder = muted ? 'Estás silenciado…' : (state.chatPlaceholder || 'Escribí algo… (se escucha a 3 bloques)');
    ui.chat.scopeBtn.hidden = !canGlobal;
    ui.chat.scopeBtn.classList.toggle('global', state.chatScope === 'global');
    ui.chat.scopeBtn.textContent = state.chatScope === 'global' ? '🌐' : '📍';
    ui.chat.scopeBtn.title = state.chatScope === 'global' ? 'Alcance: TODA LA SALA' : 'Alcance: cerca (3 bloques)';
  } else if (roomCfg.chat && !canLocal) {
    ui.chat.bar.hidden = true;
    ui.chat.lockNote.hidden = false;
    ui.chat.lockNote.textContent = '🔒 Necesitás una entrada para chatear';
  } else {
    ui.chat.bar.hidden = true;
    ui.chat.lockNote.hidden = false;
    ui.chat.lockNote.textContent = '📵 En la calle no hay chat — tirá burbujas 🫧';
  }
  // banner de silencio + cuenta regresiva
  const until = Number(state.session?.mutedUntil) || 0;
  if (muted && until > Date.now()) {
    ui.chat.mutedBanner.hidden = false;
    if (state.muteTimer) clearInterval(state.muteTimer);
    const tick = () => {
      const left = Math.max(0, until - Date.now());
      const min = Math.floor(left / 60000);
      const sec = Math.floor((left % 60000) / 1000);
      ui.chat.mutedCountdown.textContent = min > 0 ? ` · ${min} min` : ` · ${sec} s`;
      if (left <= 0) {
        clearInterval(state.muteTimer);
        state.muteTimer = null;
        ui.chat.mutedBanner.hidden = true;
        if (state.session) state.session.muted = false;
        refreshChatBar();
      }
    };
    tick();
    state.muteTimer = setInterval(tick, 1000);
  } else {
    ui.chat.mutedBanner.hidden = true;
    if (state.muteTimer && !muted) { clearInterval(state.muteTimer); state.muteTimer = null; }
  }
  refreshDjUI();
}

function appendRichText(parent, text, mentionNames) {
  const names = (mentionNames || []).filter(Boolean);
  if (!names.length) { parent.textContent = text; return; }
  // envuelve las menciones con <span class="mention"> (case-insensitive, longest first)
  const sorted = [...names].sort((a, b) => b.length - a.length);
  let remaining = String(text);
  while (remaining.length) {
    let hit = null;
    for (const n of sorted) {
      const idx = remaining.toLowerCase().indexOf('@' + n.toLowerCase());
      if (idx !== -1 && (!hit || idx < hit.idx)) hit = { idx, name: remaining.substr(idx + 1, n.length) };
    }
    if (!hit) { parent.appendChild(document.createTextNode(remaining)); break; }
    if (hit.idx > 0) parent.appendChild(document.createTextNode(remaining.slice(0, hit.idx)));
    const span = document.createElement('span');
    span.className = 'mention';
    span.textContent = '@' + hit.name;
    parent.appendChild(span);
    remaining = remaining.slice(hit.idx + 1 + hit.name.length);
  }
}

function appendChatLine(msg, isSelf) {
  const log = ui.chat.log;
  log.hidden = false;
  const maxLines = state.maxChatLines;
  const line = document.createElement('div');
  line.className = 'chat-line' + (isSelf ? ' self' : '') + (msg.global ? ' global' : '');
  if (msg.global) {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = '🌐 SALA';
    line.appendChild(tag);
  }
  const who = document.createElement('span');
  who.className = 'who ' + roleClassOf(msg.role);
  who.textContent = (badgeOf(msg.role) ? badgeOf(msg.role) + ' ' : '') + (msg.name || '…') + ': ';
  line.appendChild(who);
  const body = document.createElement('span');
  appendRichText(body, String(msg.text || ''), msg.mentionNames || []);
  line.appendChild(body);
  log.insertBefore(line, log.firstChild);
  while (log.children.length > maxLines) log.removeChild(log.lastChild);
  const ttl = Number(state.chatTtlMs) || 5000;
  setTimeout(() => {
    line.classList.add('gone');
    setTimeout(() => line.remove(), 650);
  }, ttl);
  return line;
}

function showKickedOverlay(detail) {
  ui.kicked.detail.textContent = detail || 'Un moderador te sacó de la sala.';
  ui.kicked.overlay.hidden = false;
}

function openModPopover(target) {
  state.modTarget = { userId: target.userId, name: target.name };
  ui.mod.targetName.textContent = (badgeOf(target.role) ? badgeOf(target.role) + ' ' : '') + target.name;
  const wrap = ui.views.street.getBoundingClientRect();
  const W = 222, H = 190;
  const x = Math.max(8, Math.min((target.x ?? 120) - W / 2, wrap.width - W - 8));
  const y = Math.max(8, Math.min((target.y ?? 120) + 26, wrap.height - H - 8));
  ui.mod.popover.style.left = x + 'px';
  ui.mod.popover.style.top = y + 'px';
  ui.mod.popover.hidden = false;
}
function closeModPopover() {
  ui.mod.popover.hidden = true;
  state.modTarget = null;
}

// ── etapa 6: consola del DJ + now playing ────────────
function fmtTrackDur(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

async function refreshTracksCatalog() {
  try {
    const r = await fetch(window.vppApi('/api/tracks'));
    if (!r.ok) return;
    const data = await r.json();
    state.tracksCatalog = Array.isArray(data.tracks) ? data.tracks : [];
    renderDjTracks();
  } catch { /* sin catálogo: la consola queda vacía pero usable con los controles */ }
}

function renderDjTracks() {
  const wrap = ui.dj.trackList;
  if (!wrap) return;
  const activeId = state.lastAudio && state.lastAudio.trackId;
  wrap.innerHTML = '';
  for (const track of state.tracksCatalog) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dj-track' + (track.id === activeId ? ' active' : '');
    btn.setAttribute('role', 'listitem');
    const trackIsModule = track.kind === 'tracker'
      || (!track.kind && TRACKER_EXTS.some(e => String(track.url || '').toLowerCase().endsWith(e)));
    btn.title = trackIsModule ? 'Módulo tracker' : track.source === 'upload' ? 'Tu subida' : 'Precargada';
    const name = document.createElement('span');
    name.className = 'dj-track-name';
    name.textContent = (trackIsModule ? '🎹 ' : track.source === 'upload' ? '🎵 ' : '💿 ') + (track.name || track.id);
    btn.appendChild(name);
    if (Number(track.duration) > 0) {
      const dur = document.createElement('span');
      dur.className = 'dj-track-dur';
      dur.textContent = fmtTrackDur(track.duration);
      btn.appendChild(dur);
    }
    btn.addEventListener('click', () => net.send('audio.set', { trackId: track.id }));
    wrap.appendChild(btn);
  }
  if (!state.tracksCatalog.length) {
    const empty = document.createElement('p');
    empty.className = 'dj-note';
    empty.textContent = 'Todavía no hay pistas. Subí la primera ⬆️';
    wrap.appendChild(empty);
  }
}

function refreshDjUI() {
  const canDJ = capsOf().has('audio.control');
  if (ui.dj.btn) ui.dj.btn.hidden = !canDJ;
  if (!canDJ) { if (ui.dj.console) ui.dj.console.hidden = true; return; }
  const a = state.lastAudio || { status: 'stopped' };
  if (state.audioLoading && a.status === 'playing') {
    ui.dj.status.textContent = `⏳ Cargando: ${a.name || a.trackId}`;
    ui.dj.status.classList.remove('playing');
  } else if (a.status === 'playing') {
    ui.dj.status.textContent = `▶ Sonando: ${a.name || a.trackId}`;
    ui.dj.status.classList.add('playing');
  } else if (a.status === 'paused') {
    ui.dj.status.textContent = `⏸ En pausa: ${a.name || a.trackId}`;
    ui.dj.status.classList.remove('playing');
  } else {
    ui.dj.status.textContent = 'En silencio';
    ui.dj.status.classList.remove('playing');
  }
  if (ui.dj.loop) {
    const loopOn = !state.lastAudio || state.lastAudio.loop !== false;
    ui.dj.loop.classList.toggle('active', loopOn);
    ui.dj.loop.setAttribute('aria-pressed', loopOn ? 'true' : 'false');
  }
  if (!ui.dj.console.hidden) renderDjTracks();
  refreshDjUploadUI(); // flags de subida en vivo (el admin puede prender/apagar)
}

// ── vistas ─────────────────────────────────────────────
function showView(name) {
  ui.views.creator.hidden = name !== 'creator';
  ui.views.street.hidden = name !== 'street';
}

function showCreator(prefill) {
  showView('creator');
  ui.error.hidden = true;
  if (prefill && prefill.name) {
    ui.nameInput.value = prefill.name;
    ui.nameCount.textContent = `${prefill.name.length}/${state.names.maxLength}`;
    restoreAvatarSelection(prefill.avatarId);
    updateAvatarSelection();
    ui.submit.textContent = 'Ingresar';
    ui.changeBtn.hidden = false;
  } else {
    ui.nameCount.textContent = `${ui.nameInput.value.length}/${state.names.maxLength}`;
    ui.submit.textContent = 'Ingresar';
    ui.changeBtn.hidden = true;
  }
}

let lastRoom = null; // para limpiar el log al cambiar de sala
async function showStreet(session, resumed) {
  showView('street');
  const roomId = session.stage === 'venue' ? 'venue' : 'street';
  const sameWorld = lastRoom === roomId && window.__vpp && window.__vpp.engine;
  if (lastRoom !== roomId) {
    ui.chat.log.innerHTML = '';
    ui.chat.log.hidden = true;
    lastRoom = roomId;
  }
  if (ui.exit) {
    const label = roomId === 'venue' ? 'Salir a la calle' : 'Salir de la fiesta';
    ui.exit.title = label;
    ui.exit.setAttribute('aria-label', label);
  }
  if (sameWorld) {
    // resume/reconexión en el mundo YA montado (p. ej. tras un reinicio del servidor):
    // NO reconstruir — el engine actual conserva remotes/paths y los mensajes que
    // acaban de llegar (room.state entre ellos) ya los procesó. Reconstruir acá
    // descartaba al mundo viejo con sus remotos y dejaba al nuevo vacío.
    flushGameMessages();
    refreshChatBar();
    refreshActionButtons();
    liveAudio.sweepStage(roomId);
    screenCtl.refreshMix();
    if (resumed) toast('Bienvenido de nuevo 🌙', 2200);
    return;
  }
  try {
    await enterGame({
      roomId,
      session,
      serverNow: () => clock.serverNow(),
      send: (t, d) => net.send(t, d),
      onOpenRedeem: handleBoothTap, // la ventanita: canje (guest) o puerta directa (con entrada)
      onExit: handleExitButton, // 🚪: salón → calle (conserva entrada); calle → creador
      onOpenMic: openMicPopover, // el stand de micrófono (venue) abre el popover del staff
      onOpenWall: openWall,      // tocar la pared abre el popup para escribir
      onOpenArcade: openArcade,  // tocar la máquina abre el juego (ventana sin decoración)
      onNotice: msg => toast(msg, 2600), // 0.9.3: avisos de proximidad del mundo
      onSeatState: s => {
        state.seatState = s || null;
        if (!ui.act.sit) return;
        if (!s) { ui.act.sit.hidden = true; return; }
        ui.act.sit.hidden = false;
        ui.act.sit.dataset.mode = s.mode;
        if (s.mode === 'occupied') {
          ui.act.sit.textContent = '🪑 Ocupado';
          ui.act.sit.title = 'Ese sillón está ocupado';
          ui.act.sit.disabled = true;
          ui.act.sit.setAttribute('aria-label', 'Ese sillón está ocupado');
          ui.act.sit.setAttribute('aria-disabled', 'true');
          return;
        }
        ui.act.sit.disabled = false;
        ui.act.sit.removeAttribute('aria-disabled');
        ui.act.sit.textContent = s.mode === 'sit' ? '🪑 Sentarse' : '🪑 Levantarse';
        ui.act.sit.title = s.mode === 'sit' ? 'Sentarse en el sillón' : 'Levantarse del sillón';
        ui.act.sit.setAttribute('aria-label', ui.act.sit.title);
      },
      onAvatarTap: tap => {
        const caps = capsOf();
        const canMod = caps.has('mod.mute') || caps.has('mod.kick') || caps.has('mod.ban');
        if (canMod) { openModPopover(tap); return; }
        toast(`${badgeOf(tap.role) ? badgeOf(tap.role) + ' ' : ''}${tap.name} · ${tap.role}`, 1800);
      },
    });
    flushGameMessages();
    refreshChatBar();
    refreshActionButtons();
    liveAudio.sweepStage(roomId); // puerta calle ↔ salón: abre/cierra el bajo con barrido
    screenCtl.refreshMix();       // la pantalla se silencia/se oye según el lado de la puerta
    if (resumed) toast('Bienvenido de nuevo 🌙', 2200);
  } catch (e) {
    console.error('[app] no se pudo abrir el mundo:', e);
    exitGame();
    toast('No se pudo cargar la sala — probá refrescar', 4200);
  }
}

// ── avatar customizer (una sola vista: flechitas por parte) ──
const AVATAR_DEFAULTS = { head: 'rori', outfit: 'tee', color: 'ladrillo', skin: null };
const HEAD_ORDER = ['rori', 'mora', 'mohawk', 'pelado', 'alien', 'gato', 'robot', 'cuernos'];
const ROPA_OPTIONS = [ // orden de ciclado: ropa y, al final, los disfraces
  { id: 'tee', label: 'Remera', costume: false },
  { id: 'buzo', label: 'Buzo', costume: false },
  { id: 'tank', label: 'Musculosa', costume: false },
  { id: 'zorro', label: 'Zorro', costume: true },
  { id: 'vaca', label: 'Vaca', costume: true },
  { id: 'cerdo', label: 'Cerdo', costume: true },
  { id: 'pinguino', label: 'Pingüino', costume: true },
  { id: 'pinguino-real', label: 'Pingüino real', costume: true },
  { id: 'lobo', label: 'Lobo', costume: true },
];
const ROPA_BY_ID = Object.fromEntries(ROPA_OPTIONS.map(o => [o.id, o]));
const ROPA_IDS = ROPA_OPTIONS.map(o => o.id);
const FALLBACK_COLORS = [
  { id: 'ladrillo', name: 'Ladrillo', hex: '#a9441f' },
  { id: 'teal', name: 'Teal', hex: '#0f766e' },
  { id: 'violeta', name: 'Violeta', hex: '#6d28d9' },
  { id: 'esmeralda', name: 'Esmeralda', hex: '#166534' },
  { id: 'rosa', name: 'Rosa', hex: '#be185d' },
  { id: 'naranja', name: 'Naranja', hex: '#ea580c' },
  { id: 'amarillo', name: 'Amarillo', hex: '#eab308' },
  { id: 'negro', name: 'Negro', hex: '#232330' },
];
const colorOptions = doc => (Array.isArray(doc?.outfitColors) && doc.outfitColors.length ? doc.outfitColors : FALLBACK_COLORS);
const isCostumeSel = () => !!ROPA_BY_ID[avatarSel.outfit]?.costume;
// Piel: null = piel nativa del arte elegido (rori=clara, mora=miel…); un id de tono la fija.
const nativeSkinId = () => ({ rori: 'clara', mora: 'miel' }[avatarSel.head] || 'clara');
const effectiveSkinId = () => avatarSel.skin || nativeSkinId();
const baseAvatarId = () => (isCostumeSel()
  ? `${avatarSel.outfit}-${avatarSel.color}`
  : `${avatarSel.head}-${avatarSel.outfit}-${avatarSel.color}`);
const resolvedAvatarId = () => `${baseAvatarId()}-${effectiveSkinId()}`;
let avatarSel = { ...AVATAR_DEFAULTS };

function bakeInto(canvas, avatarId, scale) {
  const sprite = bakeSprite(state.charactersDoc, avatarId, 'idle_s', scale);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;
  if (sprite) ctx.drawImage(sprite, Math.floor((canvas.width - sprite.width) / 2), canvas.height - sprite.height - 3);
}

function updateAvatarSelection() {
  const doc = state.charactersDoc;
  if (!doc) return;
  state.selectedAvatar = resolvedAvatarId();
  const costume = isCostumeSel();
  // el disfraz trae su capucha: las flechas de Cabeza quedan deshabilitadas
  for (const btn of [ui.headPrev, ui.headNext]) {
    btn.disabled = costume;
    btn.classList.toggle('is-disabled', costume);
    btn.title = costume ? 'El disfraz trae su propia capucha' : '';
  }
    // muestras de color (ropa y disfraces)
  for (const btn of ui.colorGrid.querySelectorAll('.color-option')) {
    const active = btn.dataset.color === avatarSel.color;
    btn.classList.toggle('selected', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
  }
  // muestras de piel
  for (const btn of ui.skinGrid.querySelectorAll('.skin-option')) {
    const active = btn.dataset.skin === effectiveSkinId();
    btn.classList.toggle('selected', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
  }
  // preview grande (único personaje en pantalla)
  bakeInto(ui.avatarPreview, state.selectedAvatar, 10);
}

const cycleIn = (arr, current, dir) => {
  const i = arr.indexOf(current);
  return arr[(i + dir + arr.length) % arr.length];
};
function wireArrowButtons() {
  if (ui.headPrev.dataset.wired) return;
  ui.headPrev.dataset.wired = '1';
  ui.headPrev.addEventListener('click', () => { avatarSel.head = cycleIn(HEAD_ORDER, avatarSel.head, -1); updateAvatarSelection(); });
  ui.headNext.addEventListener('click', () => { avatarSel.head = cycleIn(HEAD_ORDER, avatarSel.head, +1); updateAvatarSelection(); });
  ui.outfitPrev.addEventListener('click', () => { avatarSel.outfit = cycleIn(ROPA_IDS, avatarSel.outfit, -1); updateAvatarSelection(); });
  ui.outfitNext.addEventListener('click', () => { avatarSel.outfit = cycleIn(ROPA_IDS, avatarSel.outfit, +1); updateAvatarSelection(); });
}

/* disfraz guardado sin color (arte original fijo): mapear al outfit-color más cercano */
const nearestOutfitColor = (doc, hex) => {
  const target = String(hex || '').replace('#', '');
  const parse = h => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  const colors = colorOptions(doc);
  if (!/^[0-9a-f]{6}$/i.test(target)) return colors[0].id;
  const [r, g, b] = parse(target);
  let best = colors[0].id, bestD = Infinity;
  for (const c of colors) {
    const [cr, cg, cb] = parse(String(c.hex).replace('#', ''));
    const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
    if (d < bestD) { bestD = d; best = c.id; }
  }
  return best;
};

function restoreAvatarSelection(id) {
  const doc = state.charactersDoc;
  if (!id) { avatarSel = { ...AVATAR_DEFAULTS }; return; }
  const { baseId, skinId } = splitSkinId(doc, id);
  const skin = skinId || null; // null → piel nativa del arte
  const comp = parseCompositeId(doc, baseId);
  if (comp?.kind === 'persona') {
    avatarSel = { ...avatarSel, head: comp.head, outfit: comp.top, color: comp.color, skin };
    return;
  }
  if (comp?.kind === 'costume') {
    avatarSel = { ...avatarSel, outfit: comp.costume, color: comp.color, skin };
    return;
  }
  const entry = (doc?.characters || []).find(c => c.id === baseId);
  if (entry?.meta?.kind === 'disfraz') {
    // disfraz guardado como arte original (sin recolor) → color más cercano del set
    avatarSel = { ...avatarSel, outfit: entry.meta?.costume || baseId, color: nearestOutfitColor(doc, entry.palette?.[2]), skin };
    return;
  }
  avatarSel = { ...AVATAR_DEFAULTS }; // legacy o desconocido → default nuevo
}

function renderAvatarPickers() {
  const doc = state.charactersDoc;
  if (!doc) return;
  // colores de outfit (los mismos para ropa y disfraces)
  ui.colorGrid.innerHTML = '';
  for (const opt of colorOptions(doc)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-option';
    btn.dataset.color = opt.id;
    btn.style.background = `linear-gradient(135deg, ${opt.hex} 0 60%, rgba(0,0,0,0.45) 60% 100%)`;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.setAttribute('aria-label', `Color ${opt.name}`);
    btn.title = opt.name;
    btn.addEventListener('click', () => { avatarSel.color = opt.id; updateAvatarSelection(); });
    ui.colorGrid.append(btn);
  }
  // colores de piel
  ui.skinGrid.innerHTML = '';
  for (const tone of state.charactersDoc?.skinTones || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-option skin-option';
    btn.dataset.skin = tone.id;
    btn.style.background = tone.hex;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.setAttribute('aria-label', `Piel ${tone.name}`);
    btn.title = tone.name;
    btn.addEventListener('click', () => { avatarSel.skin = tone.id; updateAvatarSelection(); });
    ui.skinGrid.append(btn);
  }
  wireArrowButtons();
  updateAvatarSelection();
}

// ── validación de nombre (espejo del servidor; el servidor es autoridad) ──
function nameError(name) {
  const { minLength, maxLength, blocklist } = state.names;
  const clean = name.trim();
  if (clean.length < minLength) return `Mínimo ${minLength} caracteres`;
  if (clean.length > maxLength) return `Máximo ${maxLength} caracteres`;
  const lower = clean.toLowerCase();
  const hit = (blocklist || []).find(w => w && lower.includes(String(w).toLowerCase()));
  if (hit) return 'Ese nombre no está permitido';
  return null;
}

// ── mensajes del servidor ─────────────────────────────
net.on('msg', msg => {
  const { t, d } = msg;
  if (t === 'session.state') {
    state.handshook = true;
    state.sessionActive = true;
    if (d && d.token) sessionToken.save(d.token);
    if (d && d.name && d.avatar) profile.save({ name: d.name, avatarId: d.avatar });
    state.resumed = !!(d && !d.token && state.resumed); // heurística simple
    state.session = d || state.session;
    refreshChatBar(); // mute/desmute en vivo (banner + input)
    if (state.enteringVenue || state.switchingStage) return; // la puerta ya está gestionando la transición
    if (d && (d.stage === 'street' || d.stage === 'venue')) showStreet(d, state.resumed);
    else showCreator(profile.load());
    return;
  }
  if (t === 'session.replaced') {
    // el servidor cierra con 4001; net.js ya mostró el overlay
    return;
  }
  if (t === 'server.full') {
    // la sala está llena: el servidor no adjunta sesión; volver al creador
    sessionToken.clear();
    state.handshook = false;
    state.sessionActive = false;
    showCreator(profile.load());
    ui.error.textContent = (d && d.message) || 'Está lleno, esperá afuera.';
    ui.error.hidden = false;
    ui.submit.disabled = false;
    return;
  }
  if (t === 'code.ok') {
    enterVenueThroughDoor(d);
    return;
  }
  if (t === 'stage.ok') {
    if (d && d.stage === 'venue') switchStageThroughDoor('venue', d, '¡De vuelta al salón! 🪩');
    else if (d && d.stage === 'street') switchStageThroughDoor('street', d, 'Saliste a la calle 🚪');
    return;
  }
  if (t === 'chat.message') {
    const self = state.session?.userId;
    const isSelf = !!self && d?.userId === self;
    if (state.session && d?.text) {
      appendChatLine(d, isSelf);
      // ¿me mencionaron?
      if (!isSelf && Array.isArray(d?.mentions) && d.mentions.includes(self)) {
        toast(`💬 ${d.name || 'Alguien'} te mencionó`, 3200);
        ui.connChip?.classList.add('chip-mention');
        setTimeout(() => ui.connChip?.classList.remove('chip-mention'), 2500);
      }
    }
    routeGameMessage(msg); // la engine dibuja la burbuja encima del avatar
    return;
  }
  if (t === 'kicked') {
    sessionToken.clear();
    state.handshook = false;
    state.sessionActive = false;
    state.session = null;
    exitGame();
    showCreator(profile.load());
    showKickedOverlay(d?.reason === 'ban' ? 'Ban permanente (este dispositivo no vuelve a entrar).' : `Moderación${d?.by ? ' — ' + d.by : ''} te sacó de la fiesta.`);
    return;
  }
  if (t === 'moderated') {
    if (d?.action === 'mute') toast(`🔇 Te silenciaron ${d.minutes || ''} min${d?.by ? ' (por ' + d.by + ')' : ''}`, 3600);
    else toast('🔊 Te devolvieron la voz', 2400);
    return;
  }
  if (t === 'mod.ok') {
    toast('✓ Acción aplicada', 2000);
    return;
  }
  if (t === 'staff.announce') {
    showStaffBanner({ text: d?.text, by: d?.by, role: d?.role });
    return;
  }
  if (t === 'room.action') {
    const self = state.session?.userId;
    if (self && d?.userId === self) setOwnActionFromServer(d);
    routeGameMessage(msg);
    return;
  }
  if (GAME_TYPES.has(t)) {
    routeGameMessage(msg);
    return;
  }
  if (t === 'audio.state') {
    state.lastAudio = d || null;
    liveAudio.applyState(d);
    refreshDjUI();
    return;
  }
  if (t === 'rooms.updated') {
    // etapa 9 (live-apply): la sala/pool se guardó en el editor → reconstruir en vivo
    const engine = window.__vpp && window.__vpp.engine;
    if (engine && engine.applyRoomsUpdate) engine.applyRoomsUpdate();
    return;
  }
  if (t === 'characters.updated') {
    // etapa 16: las caritas se guardaron en el editor → re-hornear sprites en vivo
    (async () => {
      try {
        invalidateCharactersCache();
        state.charactersDoc = await loadCharacters();
        updatePreview();
      } catch (e) {
        console.warn('[app] characters.updated falló:', e.message);
      }
      const engine = window.__vpp && window.__vpp.engine;
      if (engine && engine.applyCharactersUpdate) engine.applyCharactersUpdate();
    })();
    toast('Los personajes se actualizaron ✨', 2400);
    return;
  }
  if (t === 'config.updated') {
    reapplyPublicConfig({ engine: true });
    return;
  }
  if (t === 'server.restarting') {
    showRestartDot(); // sin texto: solo la luz naranja
    return;
  }
  if (t === 'error') {
    const code = d && d.code;
    const detail = d && d.detail;
    if (code === 'invalid_code' || code === 'redeem_limited' || code === 'venue_full' || code === 'no_ticket' || code === 'bad_stage') {
      redeemSettled();
      if (!ui.redeem.overlay.hidden) {
        redeemError(detail || 'No se pudo canjear el código.');
        return;
      }
      toast(detail || 'No se pudo canjear el código.', 3400);
      return;
    }
    if (code === 'kicked' || code === 'banned') {
      sessionToken.clear();
      state.handshook = false;
      state.sessionActive = false;
      state.session = null;
      exitGame();
      showCreator(profile.load());
      showKickedOverlay(detail || (code === 'banned' ? 'Este dispositivo está baneado.' : 'Te echaron temporalmente.'));
      return;
    }
    if (!state.handshook) {
      // falló el resume: el token murió → creador desde cero
      sessionToken.clear();
      showCreator(profile.load());
      ui.error.textContent = code === 'bad_profile'
        ? 'Tu sesión expiró. Volvé a entrar.'
        : (detail || 'No se pudo reanudar la sesión.');
      ui.error.hidden = false;
      return;
    }
    if (code === 'muted' || code === 'chat_disabled' || code === 'bubbles_disabled' || code === 'forbidden') {
      toast(detail || 'No podés hacer eso ahora.', 3400);
      return;
    }
    if (code === 'not_found' || code === 'no_device') {
      toast(detail || 'No está disponible.', 3000);
      return;
    }
    if (code === 'bad_name' || code === 'bad_avatar' || code === 'bad_profile') {
      ui.error.textContent = detail || 'Revisá tu nombre y tu avatar.';
      ui.error.hidden = false;
      return;
    }
    toast(detail || code || 'Error', 3000);
  }
});

// ── eventos UI ─────────────────────────────────────────
ui.nameInput.addEventListener('input', () => {
  ui.nameCount.textContent = `${ui.nameInput.value.length}/${state.names.maxLength}`;
  ui.error.hidden = true;
});
ui.changeBtn.addEventListener('click', () => {
  profile.clear();
  state.selectedAvatar = null;
  avatarSel = { ...AVATAR_DEFAULTS };
  ui.nameInput.value = '';
  showCreator(null);
  updateAvatarSelection();
  ui.nameInput.focus();
});
ui.form.addEventListener('submit', e => {
  e.preventDefault();
  const name = ui.nameInput.value.replace(/\s+/g, ' ').trim();
  const problem = nameError(name);
  if (problem) {
    ui.error.textContent = problem;
    ui.error.hidden = false;
    return;
  }
  if (!state.selectedAvatar) {
    ui.error.textContent = 'Elegí un avatar.';
    ui.error.hidden = false;
    return;
  }
  ui.error.hidden = true;
  ui.submit.disabled = true;
  state.resumePending = false;
  const sent = net.send('session.hello', {
    protocol: 1,
    profile: { name, avatarId: state.selectedAvatar },
    deviceId: deviceId(),
  });
  if (!sent) {
    ui.error.textContent = 'Sin conexión — espera un segundo y reintentá.';
    ui.error.hidden = false;
    ui.submit.disabled = false;
    return;
  }
  // el servidor contesta session.state; si hay error, se rehabilita el botón
  setTimeout(() => { ui.submit.disabled = false; }, 2500);
});
ui.chat.bar.addEventListener('submit', e => {
  e.preventDefault();
  const text = ui.chat.input.value.trim();
  if (text.length < 1) return;
  const sent = net.send('chat.send', { text, scope: state.chatScope });
  if (sent) {
    ui.chat.input.value = '';
    ui.chat.input.focus();
  } else {
    toast('Sin conexión — esperá un segundo.', 2600);
  }
});
ui.chat.scopeBtn.addEventListener('click', () => {
  state.chatScope = state.chatScope === 'global' ? 'local' : 'global';
  refreshChatBar();
});
// picker de gestos
for (const emoji of BUBBLES) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = emoji;
  btn.setAttribute('aria-label', 'gesto ' + emoji);
  btn.addEventListener('click', () => {
    net.send('bubble.send', { emoji });
    ui.chat.picker.hidden = true;
  });
  ui.chat.picker.appendChild(btn);
}
ui.chat.bubbleBtn.addEventListener('click', () => {
  ui.chat.picker.hidden = !ui.chat.picker.hidden;
});
document.addEventListener('pointerdown', e => {
  if (!ui.chat.picker.hidden && !ui.chat.picker.contains(e.target) && e.target !== ui.chat.bubbleBtn) {
    ui.chat.picker.hidden = true;
  }
  if (!ui.mod.popover.hidden && !ui.mod.popover.contains(e.target)) {
    closeModPopover();
  }
  if (!ui.dj.console.hidden && !ui.dj.console.contains(e.target) && e.target !== ui.dj.btn) {
    ui.dj.console.hidden = true;
  }
}, true);
// moderación
ui.mod.popover.addEventListener('click', e => {
  const btn = e.target.closest('[data-mute],[data-action]');
  if (!btn) return;
  const target = state.modTarget;
  if (!target) return;
  if (btn.dataset.mute) {
    net.send('mod.mute', { userId: target.userId, minutes: Number(btn.dataset.mute) });
  } else if (btn.dataset.action === 'unmute') {
    net.send('mod.unmute', { userId: target.userId });
  } else if (btn.dataset.action === 'kick') {
    if (confirm(`¿Echar a ${target.name}? No puede volver por 10 minutos.`)) net.send('mod.kick', { userId: target.userId });
  } else if (btn.dataset.action === 'ban') {
    if (confirm(`¿Banear PARA SIEMPRE a ${target.name}?`)) net.send('mod.ban', { userId: target.userId });
  }
  closeModPopover();
});
ui.mod.close.addEventListener('click', closeModPopover);
// etapa 6: consola del DJ + chip de desbloqueo
ui.dj.btn.addEventListener('click', () => {
  if (!ui.dj.console.hidden) { ui.dj.console.hidden = true; return; }
  refreshTracksCatalog();
  refreshDjUI();
  ui.dj.console.hidden = false;
});
ui.dj.close.addEventListener('click', () => { ui.dj.console.hidden = true; });
ui.dj.playPause.addEventListener('click', () => {
  const playing = state.lastAudio && state.lastAudio.status === 'playing';
  net.send('audio.control', { action: playing ? 'pause' : 'play' });
});
ui.dj.restart.addEventListener('click', () => net.send('audio.control', { action: 'restart' }));
ui.dj.skip.addEventListener('click', () => net.send('audio.control', { action: 'skip' }));
ui.dj.stop.addEventListener('click', () => net.send('audio.control', { action: 'stop' }));
ui.dj.loop.addEventListener('click', () => net.send('audio.control', { action: 'loop' }));
// subida de MP3 propios
ui.dj.uploadBtn.addEventListener('click', () => ui.dj.uploadInput.click());
ui.dj.uploadInput.addEventListener('change', () => djHandleUploadFile(ui.dj.uploadInput.files && ui.dj.uploadInput.files[0]));
ui.dj.tokenSave.addEventListener('click', () => {
  const t = String(ui.dj.tokenInput.value || '').trim();
  if (t.length < 8) { setDjUploadStatus('Token demasiado corto', 'error'); return; }
  djAdminToken.set(t);
  showDjTokenRow(false);
  setDjUploadStatus('', '');
  if (pendingUploadFile) { const f = pendingUploadFile; pendingUploadFile = null; djDoUpload(f, { kind: 'admin', token: t }); }
});
ui.dj.tokenInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ui.dj.tokenSave.click(); } });
ui.dj.tokenCancel.addEventListener('click', () => { pendingUploadFile = null; showDjTokenRow(false); setDjUploadStatus('', ''); });
ui.audioUnlock.addEventListener('click', () => { liveAudio.unlock(); });
// etapa 8/14: botones de acción (toggle) + micrófono de staff + atajos (W = saludar, click derecho = bailar)
ui.act.dance.addEventListener('click', () => sendAction('dance'));
ui.act.jump.addEventListener('click', () => sendAction('jump'));
ui.act.sit.addEventListener('click', () => {
  const s = state.seatState;
  if (!s || s.mode === 'occupied') return;
  if (s.mode === 'sit') net.send('seat.sit', { x: s.seat.x, y: s.seat.y });
  else net.send('seat.stand', {});
});
ui.act.wave.addEventListener('click', () => sendAction('wave'));
ui.mic.close.addEventListener('click', closeMicPopover);
ui.mic.brindis.addEventListener('click', () => sendAnnounce('¡Brindis! 🥂'));
ui.mic.form.addEventListener('submit', e => {
  e.preventDefault();
  sendAnnounce(ui.mic.input.value);
});
document.getElementById('gameCanvas')?.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (!ui.views.street.hidden) sendAction('dance');
});
// kicked
ui.kicked.leave.addEventListener('click', () => {
  ui.kicked.overlay.hidden = true;
  sessionToken.clear();
  profile.clear();
  location.reload();
});

ui.redeem.close.addEventListener('click', closeRedeem);
ui.redeem.overlay.addEventListener('click', e => { if (e.target === ui.redeem.overlay) closeRedeem(); });
ui.redeem.form.addEventListener('submit', e => {
  e.preventDefault();
  if (redeemBusy) return;
  const code = ui.redeem.input.value.trim();
  if (code.replace(/[^A-Za-z0-9]/g, '').length < 8) {
    redeemError('Ese código está incompleto.');
    return;
  }
  redeemBusy = true;
  ui.redeem.submit.disabled = true;
  ui.redeem.error.hidden = true;
  const sent = net.send('code.redeem', { code });
  setTimeout(() => { redeemBusy = false; ui.redeem.submit.disabled = false; }, 3000); // anti doble-tap
  if (!sent) redeemError('Sin conexión — esperá un segundo y reintentá.');
});
ui.wall.close.addEventListener('click', closeWall);
ui.wall.overlay.addEventListener('click', e => { if (e.target === ui.wall.overlay) closeWall(); });
ui.wall.input.addEventListener('input', () => { ui.wall.count.textContent = `${ui.wall.input.value.length}/60`; });
ui.wall.form.addEventListener('submit', e => {
  e.preventDefault();
  if (wallBusy) return;
  const text = ui.wall.input.value.trim();
  if (!text) { wallError('Escribí algo antes de publicar.'); return; }
  wallBusy = true;
  ui.wall.submit.disabled = true;
  ui.wall.error.hidden = true;
  const sent = net.send('wall.post', { text });
  setTimeout(() => { wallBusy = false; if (!ui.wall.overlay.hidden) ui.wall.submit.disabled = false; }, 1500);
  if (sent) {
    closeWall();
    toast('Tu mensaje quedó en la pared 🖊️', 2200);
  } else {
    wallError('Sin conexión — esperá un segundo y reintentá.');
  }
});
ui.arcade.close.addEventListener('click', closeArcade);

window.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!ui.arcade.overlay.hidden) { closeArcade(); return; }
    if (!ui.wall.overlay.hidden) { closeWall(); return; }
    if (!ui.redeem.overlay.hidden) closeRedeem();
    if (!ui.chat.picker.hidden) ui.chat.picker.hidden = true;
    if (!ui.mod.popover.hidden) closeModPopover();
    if (!ui.dj.console.hidden) ui.dj.console.hidden = true;
    if (!ui.mic.popover.hidden) closeMicPopover();
    return;
  }
  // atajos de acción (fuera de inputs/textarea, solo dentro del juego)
  const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable);
  if (typing || ui.views.street.hidden) return;
  if (e.key === 'w' || e.key === 'W') { sendAction('wave'); }
});

ui.replacedUseHere.addEventListener('click', () => {
  ui.replaced.hidden = true;
  net.reconnectNow(); // el 'open' reenvía session.hello con el mismo token
});
ui.replacedDismiss.addEventListener('click', () => {
  ui.replaced.hidden = true;
});

// ── arranque ──────────────────────────────────────────
(async function boot() {
  // 1) nombre/avatar en caché → creador precargado; si hay token → reanuda directo
  const token = sessionToken.load();
  state.savedProfile = profile.load();

  // 2) config pública (solo para validación espejo; el servidor manda)
  fetch(window.vppApi('/api/config'))
    .then(r => (r.ok ? r.json() : null))
    .then(cfg => {
      if (cfg && cfg.names) state.names = { ...state.names, ...cfg.names };
      // actualizar el maxlength del input si cambió el límite
      ui.nameInput.maxLength = state.names.maxLength;
      if (cfg?.ui?.strings?.redeemTitle) ui.redeem.title.textContent = cfg.ui.strings.redeemTitle;
      // etapa 5: roles/salas/chat para la UI (el servidor sigue siendo autoridad)
      if (cfg?.roles) state.rolesCfg = cfg.roles;
      if (cfg?.rooms) state.roomsCfg = cfg.rooms;
      if (cfg?.audio) state.audioCfg = cfg.audio;
      if (cfg?.rooms?.venue?.screen) state.roomsScreen = cfg.rooms.venue.screen;
      if (cfg?.actions) state.actionsCfg = cfg.actions;
      state.maxChatLines = Number(cfg?.chat?.maxLines) || 12;
      state.chatMaxLength = Number(cfg?.chat?.maxLength) || 140;
      state.chatTtlMs = Number(cfg?.chat?.ttlMs) || 5000;
      state.chatPlaceholder = cfg?.ui?.strings?.chatPlaceholder || null;
      ui.chat.input.maxLength = state.chatMaxLength;
      refreshChatBar();
    })
    .catch(() => { /* valores por defecto */ });

  // 2b) catálogo de pistas para la consola del DJ
  refreshTracksCatalog();

  // 3) personajes
  try {
    state.charactersDoc = await loadCharacters();
    renderAvatarPickers();
  } catch (e) {
    ui.error.textContent = 'No se pudieron cargar los avatares. ¿Está corriendo el servidor?';
    ui.error.hidden = false;
  }

  // 4) conexión
  net.connect();

  // 5) vista inicial
  if (token) {
    // la reanudación directa salta el creador cuando el servidor confirma
    state.resumePending = true;
    showView('street'); // canvas en negro mientras confirma el servidor
  } else {
    showCreator(state.savedProfile);
  }
})();
