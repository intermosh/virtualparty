/* Adaptador de storage de objetos.
   Interfaz: get(key) · set(key, value) · delete(key) · list(prefix) · append(key, line)
   FileStorage persiste JSON en disco con escritura atómica (tmp + rename).
   En producción se enchufa un adaptador KV/DB con la misma interfaz. */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const safeKey = key => {
  // las keys son rutas relativas simples: 'config', 'sessions', 'codes', 'audit.log', 'config-history/v3'…
  const clean = String(key).replace(/[^a-zA-Z0-9_./-]/g, '_').replace(/\.\.+/g, '_');
  return clean;
};

export class FileStorage {
  constructor(rootDir) {
    this.rootDir = rootDir;
    fs.mkdirSync(rootDir, { recursive: true });
  }

  _abs(key) {
    return path.join(this.rootDir, safeKey(key));
  }

  /** Lee JSON. Devuelve null si no existe; lanza si está corrupto (el caller decide). */
  async get(key) {
    const file = this._abs(key);
    try {
      const raw = await fs.promises.readFile(file, 'utf8');
      try {
        return JSON.parse(raw);
      } catch {
        // .log files are plain text, not JSON
        return raw;
      }
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      throw e;
    }
  }

  /** Escritura atómica: escribe en un tmp del mismo fs y renombra. */
  async set(key, value) {
    const file = this._abs(key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const payload = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
    await fs.promises.writeFile(tmp, payload);
    await fs.promises.rename(tmp, file);
    return true;
  }

  async delete(key) {
    try {
      await fs.promises.unlink(this._abs(key));
      return true;
    } catch (e) {
      if (e && e.code === 'ENOENT') return false;
      throw e;
    }
  }

  /** Lista keys (rutas relativas) con un prefijo dado. */
  async list(prefix = '') {
    const out = [];
    const walk = async (dir, rel) => {
      let entries;
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path.join(dir, e.name), r);
        else if (!e.name.endsWith('.tmp') && !e.name.includes('.tmp-')) out.push(r);
      }
    };
    await walk(this.rootDir, '');
    const p = safeKey(prefix);
    return out.filter(k => k.startsWith(p));
  }

  /** Append de una línea a un archivo de texto (auditoría). */
  async append(key, line) {
    const file = this._abs(key);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.appendFile(file, String(line).replace(/\n/g, ' ') + '\n');
  }
}

/** Crea el storage según entorno. STORAGE=file (default); STORAGE_DIR sobreescribe la carpeta. */
export function createStorage() {
  const kind = process.env.STORAGE || 'file';
  const root = process.env.STORAGE_DIR || path.join(process.cwd(), 'data');
  switch (kind) {
    case 'file':
      return new FileStorage(root);
    default:
      throw new Error(`STORAGE=${kind} no soportado en este build (solo 'file')`);
  }
}

export const tmpJson = value => JSON.parse(JSON.stringify(value));
