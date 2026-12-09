#!/usr/bin/env node
/* Genera client/assets/objects-pool.json — el pool inicial de objetos de
   decoración. Después de generado, el archivo es la fuente de verdad y se
   edita a mano o desde objetos.html (no hace falta volver a correr esto). */
'use strict';
const fs = require('fs');
const path = require('path');

const T = -1; // índice transparente

function grid(w, h, fill = T) {
  return Array.from({ length: h }, () => Array(w).fill(fill));
}
function set(g, x, y, v) { if (g[y] && x >= 0 && x < g[y].length) g[y][x] = v; }
function rect(g, x, y, w, h, v) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(g, x + i, y + j, v); }
function hline(g, x, y, w, v) { rect(g, x, y, w, 1, v); }
function vline(g, x, y, h, v) { rect(g, x, y, 1, h, v); }

/* ── speaker «Parlante» 8×12 ───────────────────────────────
   1 cuerpo · 2 panel · 3 cono cyan · 4 cono rosa · 5 centro oscuro */
function makeSpeaker() {
  const g = grid(8, 12);
  rect(g, 1, 0, 6, 12, 1);
  rect(g, 2, 1, 4, 10, 2);
  rect(g, 2, 2, 4, 3, 3); hline(g, 3, 3, 2, 5); vline(g, 3, 3, 1, 5); // cono sup + hueco
  rect(g, 3, 3, 2, 1, 5);
  rect(g, 2, 7, 4, 3, 4); rect(g, 3, 8, 2, 1, 5);
  hline(g, 1, 0, 6, 1); // borde superior color cuerpo
  set(g, 6, 0, 6); // LED rojo, esquina superior derecha
  return {
    id: 'speaker', name: 'Parlante', width: 8, height: 12,
    walkable: false, layer: 'above_floor',
    palette: ['-1', '#0e0e1a', '#1e1e30', '#06b6d4', '#f472b6', '#0b0b14', '#ef4444'],
    pixels: g,
  };
}

/* ── plant «Planta» 8×12 ───────────────────────────────────
   1 hoja oscuro · 2 hoja claro · 3 maceta · 4 maceta sombra */
function makePlant() {
  const g = grid(8, 12);
  // hojas: blob central + laterales
  const leaves = [
    [3, 0], [4, 0],
    [2, 1], [3, 1], [4, 1], [5, 1],
    [1, 2], [2, 2], [3, 2], [4, 2], [5, 2], [6, 2],
    [2, 3], [3, 3], [4, 3], [5, 3],
    [1, 4], [2, 4], [3, 4], [4, 4], [5, 4], [6, 4],
    [2, 5], [3, 5], [4, 5], [5, 5],
    [3, 6], [4, 6],
  ];
  for (const [x, y] of leaves) set(g, x, y, (x + y) % 3 === 0 ? 1 : 2);
  set(g, 3, 7, 4); set(g, 4, 7, 4); // cuello
  // maceta trapezoidal
  rect(g, 2, 8, 4, 1, 3);
  rect(g, 2, 9, 4, 1, 3);
  rect(g, 2, 10, 4, 1, 3);
  rect(g, 3, 11, 2, 1, 4);
  hline(g, 2, 8, 4, 4); // borde superior maceta
  return {
    id: 'plant', name: 'Planta', width: 8, height: 12,
    walkable: false, layer: 'above_floor',
    palette: ['-1', '#15803d', '#22c55e', '#b45309', '#7c3f0c'],
    pixels: g,
  };
}

/* ── neon_onair «Neón ON AIR» 18×7 (pared) ─────────────────
   1 tubo rosa · 2 núcleo encendido (letras abstractas) */
function makeNeonOnair() {
  const w = 18, h = 7, g = grid(w, h);
  rect(g, 1, 1, w - 2, h - 2, 1);
  rect(g, 2, 2, w - 4, h - 4, T);
  // tubos: marco
  hline(g, 1, 1, w - 2, 1); hline(g, 1, h - 2, w - 2, 1);
  vline(g, 1, 1, h - 2, 1); vline(g, w - 2, 1, h - 2, 1);
  // interior: núcleo + "letras" de dashes
  hline(g, 4, 3, 2, 2); vline(g, 4, 2, 3, 2); vline(g, 5, 2, 3, 2); // O
  hline(g, 8, 2, 1, 2); vline(g, 8, 2, 3, 2); hline(g, 8, 4, 1, 2); // N-ish
  hline(g, 11, 2, 1, 2); vline(g, 11, 2, 3, 2); hline(g, 11, 2, 2, 2); hline(g, 11, 3, 1, 2); // A-ish
  vline(g, 15, 2, 3, 2); // I
  return {
    id: 'neon_onair', name: 'Neón ON AIR', width: w, height: h,
    walkable: true, layer: 'wall',
    palette: ['-1', '#fb7185', '#ffe4e6'],
    pixels: g,
  };
}

/* ── neon_live «Neón LIVE» 14×7 (pared) ───────────────────
   1 tubo cyan · 2 núcleo */
function makeNeonLive() {
  const w = 14, h = 7, g = grid(w, h);
  rect(g, 1, 1, w - 2, h - 2, 1);
  rect(g, 2, 2, w - 4, h - 4, T);
  hline(g, 1, 1, w - 2, 1); hline(g, 1, h - 2, w - 2, 1);
  vline(g, 1, 1, h - 2, 1); vline(g, w - 2, 1, h - 2, 1);
  vline(g, 4, 2, 3, 2); // L
  hline(g, 4, 4, 2, 2);
  hline(g, 7, 2, 2, 2); vline(g, 9, 2, 3, 2); // I..? L2 → dibujo abstracto
  vline(g, 7, 2, 3, 2);
  hline(g, 11, 2, 1, 2); vline(g, 11, 2, 3, 2); hline(g, 11, 4, 1, 2);
  return {
    id: 'neon_live', name: 'Neón LIVE', width: w, height: h,
    walkable: true, layer: 'wall',
    palette: ['-1', '#22d3ee', '#ecfeff'],
    pixels: g,
  };
}

/* ── disco_ball «Bola disco» 9×12 (techo) ─────────────────
   1 cuerda · 2 cuerpo · 3 facetas claras · 4 faceta brillante */
function makeDiscoBall() {
  const g = grid(9, 12);
  vline(g, 4, 0, 3, 1); // cuerda
  // esfera (filas 3..11)
  const rows = [[4, 5, 7], [2, 7, 8], [1, 7, 9], [1, 7, 9], [0, 8, 10], [0, 8, 10], [0, 8, 10], [1, 7, 9], [1, 7, 9], [2, 7, 8], [4, 5, 7]];
  const widths = [2, 4, 6, 6, 8, 8, 8, 6, 6, 4, 2];
  const startX = [3, 2, 1, 1, 0, 0, 0, 1, 1, 2, 3];
  for (let i = 0; i < widths.length; i++) rect(g, startX[i], 3 + i, widths[i], 1, 2);
  // facetas
  set(g, 3, 4, 3); set(g, 5, 4, 3);
  set(g, 2, 5, 3); set(g, 4, 5, 4); set(g, 6, 5, 3);
  set(g, 1, 7, 3); set(g, 3, 7, 4); set(g, 5, 7, 4); set(g, 7, 7, 3);
  set(g, 2, 9, 3); set(g, 5, 9, 3);
  set(g, 4, 6, 4);
  return {
    id: 'disco_ball', name: 'Bola disco', width: 9, height: 12,
    walkable: true, layer: 'ceiling',
    palette: ['-1', '#475569', '#64748b', '#94a3b8', '#e2e8f0'],
    pixels: g,
  };
}

const objects = [makeSpeaker(), makePlant(), makeNeonOnair(), makeNeonLive(), makeDiscoBall()];
const pool = { pixelSize: 6, objects };

const outPath = path.join(__dirname, '..', 'client', 'assets', 'objects-pool.json');
fs.writeFileSync(outPath, JSON.stringify(pool, null, 1));

// preview ASCII
const legend = ['.', '█', '▓', '░', '●', '○', '✦', '+'];
for (const o of objects) {
  console.log(`\n=== ${o.id} «${o.name}» ${o.width}x${o.height} layer:${o.layer} walkable:${o.walkable} ===`);
  for (const row of o.pixels) console.log(row.map(v => (v < 0 ? '.' : (legend[v] || '?'))).join(''));
}
console.log('\nOK →', outPath);
