/* Pool de objetos de decoración: carga objects-pool.json y hornea cada objeto
   (grilla de índices de paleta × pixelSize) a un canvas off-screen cacheado.
   Es la llave entre objetos.html (dibuja) y editor.html (coloca) y la sala (renderiza). */
'use strict';

class ObjectPool {
  constructor() {
    this.pixelSize = 8;
    this.objects = new Map(); // id -> { def, canvas }
  }
  async load() {
    const res = await fetch(window.vppApi('/assets/objects-pool.json') + '?t=' + Date.now());
    if (!res.ok) throw new Error('objects-pool.json no encontrado');
    const data = await res.json();
    this.pixelSize = data.pixelSize || 8;
    this.objects.clear();
    for (const def of data.objects || []) {
      if (def && def.image) await this.bakeImage(def);
      else this.bake(def);
    }
    return this;
  }
  bake(def) {
    const px = this.pixelSize, w = def.width, h = def.height;
    const c = document.createElement('canvas');
    c.width = Math.max(1, w * px); c.height = Math.max(1, h * px);
    const ctx = c.getContext('2d');
    const rows = def.pixels || [];
    for (let y = 0; y < rows.length && y < h; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length && x < w; x++) {
        const idx = row[x];
        if (idx === -1 || idx == null) continue;
        const color = def.palette[idx];
        if (!color || color === '-1') continue;
        ctx.fillStyle = color;
        ctx.fillRect(x * px, y * px, px, px);
      }
    }
    this.objects.set(def.id, { def, canvas: c });
  }
  /* Sprite PNG subido (0.9.10): se dibuja a tamaño natural (sin ×pixelSize).
     Si la carga falla, placeholder a cuadros (visible) en lugar de silencio. */
  async bakeImage(def) {
    const w = Math.max(1, def.width | 0), h = Math.max(1, def.height | 0);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = window.vppApi(def.image);
      await img.decode();
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.clearRect(0, 0, w, h);
      g.drawImage(img, 0, 0, w, h);
    } catch (e) {
      console.warn('[pool] no se pudo cargar el PNG de', def.id, def.image);
      const g = c.getContext('2d');
      const s = Math.max(2, Math.floor(Math.min(w, h) / 4));
      for (let y = 0; y < h; y += s) for (let x = 0; x < w; x += s) {
        g.fillStyle = (((x + y) / s) | 0) % 2 ? '#ff00ff' : '#111111';
        g.fillRect(x, y, s, s);
      }
    }
    this.objects.set(def.id, { def, canvas: c });
  }
  /* def completo (layer, walkable…) o null si el id no existe en el pool */
  getDef(id) { const e = this.objects.get(id); return e ? e.def : null; }
  getCanvas(id) { const e = this.objects.get(id); return e ? e.canvas : null; }
  list() { return [...this.objects.values()].map(e => e.def); }
  /* ¿tapa su celda? misma regla en cliente, editor y servidor */
  blocksCell(def) {
    if (!def) return true;                       // objeto desconocido → bloquea (como antes)
    if ((def.layer || 'above_floor') !== 'above_floor') return false;
    return def.walkable === false;
  }
}
export const objectPool = new ObjectPool();
