/* Endpoints HTTP legacy (heredados del v1), ahora detrás de ADMIN_TOKEN.
   Sirven para que editor.html y objetos.html sigan funcionando hasta que sus
   etapas (9) los porten a la arquitectura nueva. No forman parte del núcleo v2:
   son adaptadores de contenido (config de sala y pool de objetos).
   0.9.0: POST /upload acepta módulos tracker (.mod/.xm/.s3m/.it/.mptm); la subida
   de audio clásico (MP3/…) queda anulada por defecto detrás del flag
   audio.upload.legacyAudioEnabled (el camino legacy se conserva intacto). */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { trackKindOf } from './core/audio.js';
import { parsePng } from './core/png.js';

const MAX_UPLOAD_FALLBACK = 24 * 1024 * 1024; // fallback si no hay config; en v2 manda audio.maxUploadMb

const LEGACY_EXTS = ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac'];
const TRACKER_EXTS = ['.mod', '.xm', '.s3m', '.it', '.mptm'];
// compuerta gruesa anti-basura (el validador real es libopenmpt en el cliente):
// tamaño mínimo + firma donde el formato la tiene (MOD/MPTM: solo extensión + tamaño).
const MODULE_MIN_BYTES = { '.mod': 1100, '.xm': 100, '.s3m': 96, '.it': 200, '.mptm': 100 };
const XM_SIG = Buffer.from('Extended Module: ', 'ascii');
const IT_SIG = Buffer.from('IMPM', 'ascii');
const S3M_SIG = Buffer.from('SCRM', 'ascii');
const MAX_MODULE_MB_HARD = 16; // techo duro del servidor (por encima de cualquier config)

const readJsonSafe = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

const isValidModule = (ext, buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < (MODULE_MIN_BYTES[ext] || 0)) return false;
  if (ext === '.xm') return buf.length >= XM_SIG.length && buf.subarray(0, XM_SIG.length).equals(XM_SIG);
  if (ext === '.it') return buf.length >= IT_SIG.length && buf.subarray(0, IT_SIG.length).equals(IT_SIG);
  if (ext === '.s3m') return buf.length >= 48 && buf.subarray(44, 48).equals(S3M_SIG);
  return true; // .mod y .mptm: sin firma asumida (ver contrato §4.3)
};

export function createLegacyApi({ CLIENT_DIR, requireAdmin, requireUpload, sendJson, getConfig, readBody, isTrackPlaying }) {
  const requireUploadFn = requireUpload || requireAdmin; // compat: sin requireUpload, cae a admin
  const maxUploadBytes = () => {
    const mb = Number(getConfig?.()?.audio?.maxUploadMb);
    return (Number.isFinite(mb) && mb > 0 ? mb : 24) * 1024 * 1024;
  };
  const uploadCfg = () => getConfig?.()?.audio?.upload || {};
  const maxModuleBytes = () => {
    const mb = Number(uploadCfg().maxModuleMb);
    const sane = Number.isFinite(mb) && mb > 0 ? mb : 4;
    return Math.min(sane, MAX_MODULE_MB_HARD) * 1024 * 1024;
  };
  const quotaBytes = () => {
    const mb = Number(uploadCfg().quotaMb);
    return (Number.isFinite(mb) && mb > 0 ? mb : 200) * 1024 * 1024;
  };
  const TRACKS_PATH = path.join(CLIENT_DIR, 'assets', 'tracks.json');
  const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(CLIENT_DIR, 'assets', 'uploads');
  const UPLOADS_MANIFEST = process.env.UPLOADS_MANIFEST || path.join(UPLOAD_DIR, 'uploads.json');

  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  let uploads = readJsonSafe(UPLOADS_MANIFEST, { tracks: [] }).tracks || [];

  const saveUploadsManifest = () => {
    try { fs.writeFileSync(UPLOADS_MANIFEST, JSON.stringify({ tracks: uploads }, null, 2)); } catch (e) { console.error('manifest', e.message); }
  };
  // uso real del directorio de uploads (archivos de audio; se excluyen manifiesto y temporales)
  const uploadsUsageBytes = () => {
    try {
      return fs.readdirSync(UPLOAD_DIR).reduce((acc, f) => {
        if (f === 'uploads.json' || f.startsWith('.') || f.endsWith('.tmp')) return acc;
        try { return acc + (fs.statSync(path.join(UPLOAD_DIR, f)).size || 0); } catch { return acc; }
      }, 0);
    } catch {
      return 0;
    }
  };
  const allTracks = () => [
    ...(readJsonSafe(TRACKS_PATH, { tracks: [] }).tracks || []).map(t => ({ ...t, source: 'preloaded', kind: trackKindOf(t.url) })),
    ...uploads.map(t => ({ ...t, kind: t.kind || trackKindOf(t.url) })),
  ];

  /** Devuelve true si la ruta era un endpoint legacy manejado. */
  function handle(req, res, pathname, url) {
    if (req.method === 'GET' && pathname === '/api/tracks') {
      sendJson(res, 200, { tracks: allTracks() });
      return true;
    }

    if (req.method === 'POST' && pathname === '/upload') {
      if (!requireUploadFn(req, res)) return true;
      const name = String(url.searchParams.get('name') || 'track.mp3').replace(/[^\w.\- ]/g, '_').slice(-80);
      const ext = path.extname(name).toLowerCase();
      const isTracker = TRACKER_EXTS.includes(ext);
      const isLegacy = LEGACY_EXTS.includes(ext);
      if (!isTracker && !isLegacy) {
        sendJson(res, 400, { error: 'format_not_supported' });
        return true;
      }
      if (isTracker && uploadCfg().trackerEnabled === false) {
        sendJson(res, 403, { error: 'tracker_disabled', detail: 'La subida de módulos está desactivada' });
        return true;
      }
      if (isLegacy && uploadCfg().legacyAudioEnabled !== true) {
        // anulada, no eliminada: sin escribir nada
        sendJson(res, 403, { error: 'legacy_audio_disabled', detail: 'La subida de MP3 está desactivada; subí un módulo (.mod .xm .s3m .it .mptm)' });
        return true;
      }
      if (isTracker) {
        // ── camino módulo (0.9.0): mismo patrón de drenaje que el legacy ──
        const chunks = [];
        let size = 0;
        let tooBig = false;
        req.on('data', c => {
          size += c.length;
          if (size > maxModuleBytes()) { tooBig = true; return; } // seguir drenando, no bufferizar más
          chunks.push(c);
        });
        req.on('end', () => {
          if (tooBig) return sendJson(res, 413, { error: 'module_too_big', detail: `El módulo supera el tope (${(maxModuleBytes() / 1048576).toFixed(0)} MB)` });
          const buf = Buffer.concat(chunks);
          if (!isValidModule(ext, buf)) return sendJson(res, 400, { error: 'bad_module' });
          if (uploadsUsageBytes() + buf.length > quotaBytes()) {
            return sendJson(res, 413, { error: 'quota_exceeded', detail: 'Cuota de uploads agotada; el admin puede liberar con POST /admin/uploads/delete' });
          }
          const id = 'upload-' + crypto.randomBytes(6).toString('hex');
          try {
            const dest = path.join(UPLOAD_DIR, id + ext);
            fs.writeFileSync(dest + '.tmp', buf);
            fs.renameSync(dest + '.tmp', dest);
            const nameNoExt = name.replace(/\.[^.]+$/, '') + ext;
            const track = { id, name: nameNoExt.replace(/\.[^.]+$/, ''), url: '/assets/uploads/' + id + ext, duration: null, source: 'upload', uploadedAt: Date.now(), kind: 'tracker', format: ext, bytes: buf.length };
            uploads.push(track);
            saveUploadsManifest();
            sendJson(res, 200, { track });
          } catch (e) {
            console.error('upload error', e);
            sendJson(res, 500, { error: 'No se pudo guardar el archivo' });
          }
        });
        req.on('error', () => {});
        return true;
      }
      // ── camino audio clásico: intacto detrás de legacyAudioEnabled ──
      const chunks = [];
      let size = 0;
      let tooBig = false;
      req.on('data', c => {
        size += c.length;
        if (size > maxUploadBytes()) { tooBig = true; return; } // seguir drenando, no bufferizar más
        chunks.push(c);
      });
      req.on('end', () => {
        if (tooBig) return sendJson(res, 413, { error: `Archivo demasiado grande (máx ${(maxUploadBytes() / 1048576).toFixed(0)} MB)` });
        const buf = Buffer.concat(chunks);
        if (buf.length < 1024) return sendJson(res, 400, { error: 'Archivo vacío o corrupto' });
        const id = 'upload-' + crypto.randomBytes(6).toString('hex');
        try {
          fs.writeFileSync(path.join(UPLOAD_DIR, id + ext), buf);
          const nameNoExt = name.replace(/\.[^.]+$/, '') + ext;
          const track = { id, name: nameNoExt.replace(/\.[^.]+$/, ''), url: '/assets/uploads/' + id + ext, duration: null, source: 'upload', uploadedAt: Date.now() };
          uploads.push(track);
          saveUploadsManifest();
          sendJson(res, 200, { track });
        } catch (e) {
          console.error('upload error', e);
          sendJson(res, 500, { error: 'No se pudo guardar el archivo' });
        }
      });
      req.on('error', () => {});
      return true;
    }

    // 0.9.10: PNG para objetos (sprites subidos desde objetos.html; máx 32×32 con alfa).
    // Solo admin (es contenido de decoración, no DJ). Sin manifiesto: la referencia vive
    // en el pool (def.image) y el validador exige que el archivo exista al guardar.
    if (req.method === 'POST' && pathname === '/admin/objects/image') {
      if (!requireAdmin(req, res)) return true;
      const name = String(url.searchParams.get('name') || 'sprite.png').replace(/[^\w.\- ]/g, '_').slice(-80);
      const ext = path.extname(name).toLowerCase();
      if (ext !== '.png') {
        sendJson(res, 400, { error: 'format_not_supported', detail: 'Subí un PNG (.png) de 32×32 como máximo, con transparencia' });
        return true;
      }
      const MAX_IMAGE_BYTES = 64 * 1024;
      const chunks = [];
      let size = 0;
      let tooBig = false;
      req.on('data', c => {
        size += c.length;
        if (size > MAX_IMAGE_BYTES) { tooBig = true; return; } // seguir drenando, no bufferizar más
        chunks.push(c);
      });
      req.on('end', () => {
        if (tooBig) return sendJson(res, 413, { error: 'image_too_big', detail: 'El PNG supera los 64 KB' });
        const buf = Buffer.concat(chunks);
        let meta;
        try {
          meta = parsePng(buf);
        } catch {
          return sendJson(res, 400, { error: 'bad_png', detail: 'El archivo no es un PNG válido' });
        }
        if (meta.width > 32 || meta.height > 32) {
          return sendJson(res, 400, { error: 'image_too_big', detail: `El PNG mide ${meta.width}×${meta.height}; el máximo es 32×32` });
        }
        if (!meta.hasAlpha) {
          return sendJson(res, 400, { error: 'image_no_alpha', detail: 'El PNG no tiene transparencia (usá un PNG con canal alfa)' });
        }
        const id = 'img-' + crypto.randomBytes(6).toString('hex');
        try {
          const dest = path.join(UPLOAD_DIR, id + '.png');
          fs.writeFileSync(dest + '.tmp', buf);
          fs.renameSync(dest + '.tmp', dest);
          sendJson(res, 200, { image: { id, url: '/assets/uploads/' + id + '.png', width: meta.width, height: meta.height, bytes: buf.length } });
        } catch (e) {
          console.error('image upload error', e);
          sendJson(res, 500, { error: 'No se pudo guardar el archivo' });
        }
      });
      req.on('error', () => {});
      return true;
    }

    if (req.method === 'POST' && pathname === '/admin/uploads/delete') {
      if (!requireAdmin(req, res)) return true;
      const read = readBody
        ? readBody(req, 4 * 1024)
        : Promise.reject(new Error('no_body_reader'));
      read.then(raw => {
        let body;
        try {
          body = JSON.parse(String(raw || '{}'));
        } catch {
          return sendJson(res, 400, { error: 'bad_json' });
        }
        const id = String(body?.id || '');
        const idx = uploads.findIndex(t => t.id === id);
        if (idx < 0) return sendJson(res, 404, { error: 'not_found' });
        if (typeof isTrackPlaying === 'function' && isTrackPlaying(id)) {
          return sendJson(res, 409, { error: 'track_playing', detail: 'Esa pista está sonando; parala antes de borrarla' });
        }
        const [gone] = uploads.splice(idx, 1);
        saveUploadsManifest();
        try {
          const base = path.basename(String(gone?.url || ''));
          const target = path.join(UPLOAD_DIR, base);
          if (base && base !== 'uploads.json' && target.startsWith(UPLOAD_DIR + path.sep)) {
            fs.rmSync(target, { force: true });
          }
        } catch (e) {
          console.error('delete upload', e.message);
        }
        sendJson(res, 200, { ok: true, id });
      }).catch(() => sendJson(res, 400, { error: 'bad_json' }));
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/room-config') {
      // etapa 9: el layout vive en Storage y se edita desde /editor.html → PUT /admin/room-layout/:roomId
      sendJson(res, 410, { error: 'gone', detail: 'El editor v2 vive en /editor.html (guardar → /admin/room-layout/:roomId). room-config.json quedó descartado.' });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/objects-pool') {
      // etapa 9: el pool vive en Storage y se edita desde /objetos.html → PUT /admin/objects-pool
      sendJson(res, 410, { error: 'gone', detail: 'El editor v2 vive en /objetos.html (guardar → /admin/objects-pool).' });
      return true;
    }

    return false;
  }

  return { handle, allTracks };
}
