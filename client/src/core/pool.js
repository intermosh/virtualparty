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
    for (const def of data.objects || []) this.bake(def);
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
