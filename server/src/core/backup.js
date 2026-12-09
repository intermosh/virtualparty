/* Backup de personalización (0.9.12): junta todos los .json del storage
   (salas, pool de objetos, config, avatares, audio…) en un .zip con fecha.
   - Excluye secretos (codes.json nunca sale del servidor) y efímeros
     (sessions.json, config-history/).
   - Suma uploads.json (manifiesto de pistas; vive en UPLOAD_DIR, fuera del storage).
   - Sin dependencias: writer ZIP "stored" (sin compresión) + CRC32 de node:zlib.
   Restaurar = descompactar sobre la carpeta del storage con el servidor parado. */
'use strict';

import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const EXCLUDE_EXACT = new Set(['codes.json', 'sessions.json']);
const EXCLUDE_PREFIX = ['config-history/'];

/** ¿La key del storage entra al backup? Solo .json personalizados. */
export function isBackupKey(key) {
  const k = String(key || '');
  if (!k.endsWith('.json')) return false;
  if (EXCLUDE_EXACT.has(k)) return false;
  if (EXCLUDE_PREFIX.some(p => k.startsWith(p))) return false;
  if (k.includes('.tmp-')) return false;
  return true;
}

const dosDateTime = (d = new Date()) => {
  const time = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
  const date = ((((d.getFullYear() - 1980) & 0x7f) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  return { time, date };
};

/** Zip mínimo con entradas "stored" (método 0). files: [{ name, data: Buffer }]. */
export function zipStore(files) {
  const { time, date } = dosDateTime();
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // nombres en UTF-8
    lh.writeUInt16LE(0, 8); // método: stored
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const centralDir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, end]);
}

/** Arma el backup: { filename, buffer }. storage = adaptador (get/list); uploadDir opcional. */
export async function buildBackup({ storage, uploadDir = null, version = '?' } = {}) {
  const files = [];
  const skipped = [];
  let keys = [];
  try {
    keys = (await storage.list('')).filter(isBackupKey).sort();
  } catch (e) {
    throw new Error('no se pudo listar el storage: ' + e.message);
  }
  // UPLOAD_DIR suele vivir DENTRO del storage (/data/uploads): excluir ese
  // subárbol acá porque uploads.json ya entra aparte, en la raíz del zip.
  if (uploadDir && storage && typeof storage.rootDir === 'string') {
    const rel = path.relative(storage.rootDir, uploadDir);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const prefix = rel.split(path.sep).join('/') + '/';
      keys = keys.filter(k => !k.startsWith(prefix));
    }
  }
  for (const key of keys) {
    try {
      const val = await storage.get(key);
      if (val === null || val === undefined) { skipped.push(`${key} (vacío)`); continue; }
      files.push({ name: key, data: Buffer.from(typeof val === 'string' ? val : JSON.stringify(val, null, 2), 'utf8') });
    } catch (e) {
      skipped.push(`${key} (${e.message})`);
    }
  }
  if (uploadDir) {
    try {
      const raw = await fs.promises.readFile(path.join(uploadDir, 'uploads.json'));
      JSON.parse(raw.toString('utf8')); // sanity: tiene que ser JSON válido
      files.push({ name: 'uploads.json', data: Buffer.from(raw) });
    } catch (e) {
      if (e && e.code !== 'ENOENT') skipped.push(`uploads.json (${e.message})`);
    }
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const date = new Date().toISOString().slice(0, 10);
  const lines = [
    `Ciberdelia — backup de personalización (${date})`,
    `versión del servidor: ${version}`,
    '',
    `archivos: ${files.length}`,
    ...files.map(f => `  - ${f.name} (${f.data.length} B)`),
  ];
  if (skipped.length) lines.push('', `omitidos: ${skipped.length}`, ...skipped.map(s => `  ! ${s}`));
  lines.push(
    '',
    'Excluidos siempre: codes.json (códigos: secretos, nunca salen del servidor),',
    'sessions.json (sesiones efímeras) y config-history/ (historial de versiones).',
    '',
    'Restaurar: parar el servidor, descompactar sobre la carpeta del storage',
    '(STORAGE_DIR; en producción /data) y arrancar. uploads.json solo referencia',
    'pistas: los MP3/módulos viven aparte en UPLOAD_DIR y no están en este zip.',
  );
  files.push({ name: 'BACKUP.txt', data: Buffer.from(lines.join('\n') + '\n', 'utf8') });
  return { filename: `ciberdelia-backup-${date}.zip`, buffer: zipStore(files) };
}
