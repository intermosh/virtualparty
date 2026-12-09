#!/usr/bin/env node
/* Genera client/assets/characters.json — pixel art por grilla de índices de paleta.

   Tipos de personaje:
   - legacy  (neon/luna/rex/nube): los 4 originales — arte sin cambios (verificado vs backup).
   - persona (rori/mora × tee/buzo/tank × 5 colores): cuerpos crudos estilo referencia
     "mspaint" (chibi simple, ojos 1px).
   - disfraz (vaca/cerdo/pinguino/zorro/pinguino-real/lobo): onesies estilo referencia
     "costumes" (capucha, corazón en el pecho, patas cortas).

   Los frames W se generan espejando los E. Sit = idle con piernas plegadas (filas 10-12). */
'use strict';
const fs = require('fs');
const path = require('path');

const W = 10, H = 13;
const T = 0, SKIN = 1, HAIR = 2, SHIRT = 3, PANTS = 4, DARK = 5, ACCENT = 6, SHADE = 7;
const SLOT8 = 8, SLOT9 = 9, SLOT10 = 10, SLOT11 = 11;

/* Tonos de piel seleccionables en el creador (índice 1 de la paleta).
   'clara'/'miel' reproducen exactamente el arte actual (rori/mora), así los
   avatares guardados sin sufijo de piel se ven idénticos. */
const SKIN_TONES = [
  { id: 'clara',    name: 'Clara',    hex: '#f3c39a' },
  { id: 'miel',     name: 'Miel',     hex: '#e8b98a' },
  { id: 'trigo',    name: 'Trigo',    hex: '#c98d5a' },
  { id: 'moreno',   name: 'Moreno',   hex: '#8d5a34' },
  { id: 'profundo', name: 'Profundo', hex: '#59371f' },
];
// persona: 8=ojo izq, 9=ojo der
// disfraz: 8=parche claro, 9=corazón, 10=detalle (cuernos/hocico/pico/máscara), 11=ámbar (ojos lobo)

class Grid {
  constructor() { this.d = Array.from({ length: H }, () => Array(W).fill(T)); }
  px(x, y, v) { if (x >= 0 && x < W && y >= 0 && y < H) this.d[y][x] = v; }
  rect(x, y, w, h, v) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, v); }
  clear(x, y, w, h) { this.rect(x, y, w, h, T); }
  toStrings() { return this.d.map(r => r.join(',')); }
  flipX() { const g = new Grid(); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g.d[y][W - 1 - x] = this.d[y][x]; return g; }
}

/* ═══════════ cabezas humanas (filas 0-5) ═══════════ */
function headLegacy(g, facing) { // arte original
  g.rect(3, 0, 4, 1, HAIR);
  g.rect(2, 1, 6, 1, HAIR);
  g.rect(2, 2, 6, 3, SKIN);
  g.px(2, 2, HAIR); g.px(7, 2, HAIR);
  if (facing === 'n') {
    g.rect(2, 2, 6, 3, HAIR);
    g.px(4, 4, SHADE); g.px(5, 4, SHADE);
  } else if (facing === 's') {
    g.px(3, 3, DARK); g.px(6, 3, DARK);
    g.px(4, 4, SHADE); g.px(5, 4, SHADE);
  } else {
    g.rect(2, 2, 2, 3, HAIR);
    g.px(6, 3, DARK);
    g.px(7, 4, SKIN);
    g.px(6, 4, SHADE);
  }
}
function headRori(g, facing) { // mop pelirrojo despeinado; heterocromía (azul/verde)
  if (facing === 'n') {
    g.px(2, 0, HAIR); g.px(3, 0, HAIR); g.px(6, 0, HAIR); g.px(7, 0, HAIR);
    g.rect(1, 1, 8, 1, HAIR);
    g.px(0, 2, HAIR); g.px(9, 2, HAIR);
    g.rect(1, 2, 8, 1, HAIR);
    g.rect(1, 3, 8, 1, HAIR);
    g.rect(2, 4, 6, 1, HAIR);
    g.px(4, 4, SHADE); g.px(5, 4, SHADE);
    return;
  }
  if (facing === 'e') {
    g.px(2, 0, HAIR); g.px(3, 0, HAIR); g.px(6, 0, HAIR); g.px(7, 0, HAIR);
    g.rect(1, 1, 8, 1, HAIR);
    g.px(0, 2, HAIR); g.px(9, 2, HAIR);
    g.rect(1, 2, 8, 1, HAIR);
    g.rect(1, 3, 3, 1, HAIR); g.rect(4, 3, 4, 1, SKIN); g.px(8, 3, HAIR);
    g.px(6, 3, SLOT9);            // ojo visible (verde)
    g.rect(1, 4, 2, 1, HAIR); g.rect(3, 4, 4, 1, SKIN);
    g.px(7, 4, SKIN);             // nariz
    g.px(6, 4, SHADE);
    g.rect(2, 5, 6, 1, SKIN);
    return;
  }
  g.px(2, 0, HAIR); g.px(3, 0, HAIR); g.px(6, 0, HAIR); g.px(7, 0, HAIR);
  g.rect(1, 1, 8, 1, HAIR);
  g.px(0, 2, HAIR); g.px(9, 2, HAIR);
  g.rect(1, 2, 8, 1, HAIR);       // flequillo
  g.px(1, 3, HAIR); g.rect(2, 3, 6, 1, SKIN); g.px(8, 3, HAIR);
  g.px(3, 3, SLOT8); g.px(6, 3, SLOT9);
  g.px(1, 4, HAIR); g.rect(2, 4, 6, 1, SKIN); g.px(8, 4, HAIR);
  g.px(4, 4, SHADE); g.px(5, 4, SHADE);
  g.rect(2, 5, 6, 1, SKIN);
}
function headMora(g, facing) { // bob rubio despeinado; ojos azules
  if (facing === 'n') {
    g.rect(2, 0, 6, 1, HAIR);
    g.px(1, 1, HAIR); g.px(8, 1, HAIR);
    g.rect(2, 1, 6, 1, HAIR);
    g.rect(1, 2, 8, 1, HAIR);
    g.rect(1, 3, 8, 1, HAIR);
    g.rect(1, 4, 8, 1, HAIR);
    g.px(4, 4, SHADE); g.px(5, 4, SHADE);
    g.px(1, 5, HAIR); g.px(8, 5, HAIR); g.rect(3, 5, 4, 1, SKIN);
    return;
  }
  if (facing === 'e') {
    g.rect(2, 0, 6, 1, HAIR);
    g.px(1, 1, HAIR); g.px(8, 1, HAIR);
    g.rect(2, 1, 6, 1, HAIR);
    g.rect(1, 2, 8, 1, HAIR);
    g.rect(1, 3, 2, 1, HAIR); g.rect(3, 3, 5, 1, SKIN);
    g.px(6, 3, SLOT8);
    g.rect(1, 4, 2, 1, HAIR); g.rect(3, 4, 4, 1, SKIN);
    g.px(7, 4, SKIN);
    g.px(6, 4, SHADE);
    g.px(1, 5, HAIR); g.rect(2, 5, 5, 1, SKIN);
    return;
  }
  g.rect(2, 0, 6, 1, HAIR);
  g.px(1, 1, HAIR); g.px(8, 1, HAIR);
  g.rect(2, 1, 6, 1, HAIR);
  g.rect(1, 2, 8, 1, HAIR);       // flequillo
  g.px(1, 3, HAIR); g.rect(2, 3, 6, 1, SKIN); g.px(8, 3, HAIR);
  g.px(3, 3, SLOT8); g.px(6, 3, SLOT8);
  g.px(1, 4, HAIR); g.rect(2, 4, 6, 1, SKIN); g.px(8, 4, HAIR);
  g.px(4, 4, SHADE); g.px(5, 4, SHADE);
  g.px(1, 5, HAIR); g.rect(2, 5, 6, 1, SKIN); g.px(8, 5, HAIR); // bob a la mandíbula
}
/* ═══════════ capuchas de disfraz (filas 0-5) ═══════════ */
function hoodBase(g, facing, spec) {
  const rim = spec.ring ? SLOT8 : SHIRT; // pingüinos: anillo claro
  g.rect(2, 1, 6, 1, SHIRT);             // tope/calota (siempre color onesie)
  g.px(1, 2, rim); g.px(8, 2, rim); g.rect(2, 2, 6, 1, rim);
  if (facing === 'n') {
    g.px(1, 3, SHIRT); g.rect(2, 3, 6, 1, SHIRT); g.px(8, 3, SHIRT);
    g.px(1, 4, SHIRT); g.rect(2, 4, 6, 1, SHIRT); g.px(8, 4, SHIRT);
    g.px(4, 4, SHADE); g.px(5, 4, SHADE);
    g.px(1, 5, SHIRT); g.rect(2, 5, 6, 1, SHIRT); g.px(8, 5, SHIRT);
    return 'back';
  }
  if (facing === 'e') {
    g.rect(1, 3, 3, 1, SHIRT); g.rect(4, 3, 4, 1, spec.ring ? SLOT8 : SKIN); g.px(8, 3, SHIRT);
    g.rect(1, 4, 2, 1, SHIRT); g.rect(3, 4, 5, 1, spec.ring ? SLOT8 : SKIN);
    if (spec.ring) g.rect(4, 3, 3, 1, SKIN), g.rect(4, 4, 3, 1, SKIN);
    g.px(7, 4, SKIN); g.px(6, 4, SHADE);
    g.rect(1, 5, 2, 1, SHIRT); g.rect(3, 5, 5, 1, spec.ring ? SLOT8 : SKIN);
    if (spec.ring) g.rect(4, 5, 3, 1, SKIN);
    return 'profile';
  }
  // frente: cara SKIN cols 2-7, borde de capucha col 1 y 8
  g.px(1, 3, rim); g.rect(2, 3, 6, 1, SKIN); g.px(8, 3, rim);
  g.px(1, 4, rim); g.rect(2, 4, 6, 1, SKIN); g.px(8, 4, rim);
  g.px(1, 5, rim); g.rect(2, 5, 6, 1, SKIN); g.px(8, 5, rim);
  g.px(4, 4, SHADE); g.px(5, 4, SHADE);
  return 'front';
}
function costumeHead(g, facing, spec) {
  spec.top(g);                   // fila 0-1: orejas/cuernos/calota
  const face = hoodBase(g, facing, spec);
  if (face === 'front') {
    g.px(3, 3, spec.eyeIdx ?? DARK); g.px(6, 3, spec.eyeIdx ?? DARK);
    if (spec.front) spec.front(g);
  } else if (face === 'profile') {
    g.px(6, 3, spec.eyeIdx ?? DARK);
    if (spec.profile) spec.profile(g);
  }
  if (spec.tail) {               // cola del zorro asomando a la izquierda (detrás de brazos/piernas)
    g.rect(0, 7, 1, 5, SHIRT);
    g.rect(0, 11, 1, 2, SLOT8);
  }
}
/* ═══════════ rareza heads (6 nuevas, filas 0-5) ═══════════
   Cada head "persona" compone encima del torso compartido en el cliente
   (bakeComposite en src/core/sprites.js):
   - capas Cabeza (rows 0-5) por dirección s/n/e (W = espejo de E en runtime)
   - el índice 1 de la paleta de cada head es la piel (remplazable por el usuario)
   - convención ojos: 8 = ojo izq, 9 = ojo der; la boca es 7 (negro cálido)  */
const headRows = (g, rows) => rows.forEach((r, y) => r.split(',').forEach((v, x) => g.px(x, y, Number(v))));
const HEAD_TEMPLATES = {
  mohawk: {
    s: ['0,0,0,0,2,2,0,0,0,0',
        '0,0,0,0,2,2,0,0,0,0',
        '0,1,1,2,2,2,2,1,1,0',
        '0,1,8,1,1,1,9,1,1,0',
        '0,1,1,1,7,7,1,1,1,0',
        '0,0,1,1,1,1,1,1,0,0'],
    n: ['0,0,0,0,2,2,0,0,0,0',
        '0,0,0,0,2,2,0,0,0,0',
        '0,1,1,2,2,2,2,1,1,0',
        '0,1,1,2,2,2,2,1,1,0',
        '0,0,1,2,2,2,2,1,0,0',
        '0,0,0,0,1,1,0,0,0,0'],
    e: ['0,0,2,0,2,0,2,0,0,0',
        '0,2,2,2,2,2,2,2,0,0',
        '0,1,1,2,2,2,2,1,1,0',
        '0,1,1,1,1,1,9,1,1,0',
        '0,1,1,1,1,1,7,1,0,0',
        '0,0,1,1,1,1,1,1,0,0'],
  },
  pelado: {
    s: ['0,0,0,0,0,0,0,0,0,0',
        '0,0,1,10,1,1,1,1,0,0',
        '0,1,1,1,1,1,1,1,1,0',
        '0,1,8,1,1,1,9,1,1,0',
        '0,1,1,1,7,7,1,1,1,0',
        '0,0,1,1,1,1,1,1,0,0'],
    n: ['0,0,0,0,0,0,0,0,0,0',
        '0,0,1,10,1,1,1,1,0,0',
        '0,1,1,1,1,1,1,1,1,0',
        '0,1,1,1,1,1,1,1,1,0',
        '0,0,1,1,7,7,1,1,0,0',
        '0,0,0,0,1,1,0,0,0,0'],
    e: ['0,0,0,0,0,0,0,0,0,0',
        '0,0,1,10,1,1,1,0,0,0',
        '0,1,1,1,1,1,1,1,0,0',
        '0,1,1,1,1,1,9,1,0,0',
        '0,1,1,1,1,1,7,1,0,0',
        '0,0,1,1,1,1,1,1,0,0'],
  },
  alien: {
    s: ['0,0,2,2,2,2,2,2,0,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,5,5,2,2,5,5,2,0',
        '0,2,2,2,3,3,2,2,2,0',
        '0,0,2,2,2,2,2,2,0,0'],
    n: ['0,0,2,2,2,2,2,2,0,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,3,3,2,2,2,0',
        '0,0,2,2,2,2,2,2,0,0'],
    e: ['0,0,2,2,2,2,2,0,0,0',
        '0,2,2,2,2,2,2,2,0,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,5,5,2,0,0',
        '0,2,2,2,2,2,3,2,0,0',
        '0,0,2,2,2,2,2,0,0,0'],
  },
  gato: {
    s: ['0,2,2,0,0,0,0,2,2,0',
        '0,2,6,2,2,2,2,6,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,1,8,1,1,9,1,2,0',
        '0,2,1,1,6,1,1,1,2,0',
        '0,0,1,1,1,1,1,1,0,0'],
    n: ['0,2,2,0,0,0,0,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,7,7,2,2,2,0',
        '0,0,2,2,2,2,2,2,0,0'],
    e: ['0,2,0,0,0,0,0,0,0,0',
        '0,2,2,0,0,0,0,0,0,0',
        '0,2,2,2,2,2,2,2,0,0',
        '0,2,1,1,1,1,9,1,0,0',
        '0,1,1,1,1,1,1,6,0,0',
        '0,0,1,1,1,1,1,0,0,0'],
  },
  robot: {
    s: ['0,0,0,0,10,0,0,0,0,0',
        '0,0,0,0,5,0,0,0,0,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,10,2,2,2,10,2,2,0',
        '0,2,2,5,5,5,5,2,2,0',
        '0,0,2,2,2,2,2,2,0,0'],
    n: ['0,0,0,0,10,0,0,0,0,0',
        '0,0,0,0,5,0,0,0,0,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,5,5,5,5,2,2,0',
        '0,0,2,2,2,2,2,2,0,0'],
    e: ['0,0,0,0,10,0,0,0,0,0',
        '0,0,0,0,5,0,0,0,0,0',
        '0,0,2,2,2,2,2,0,0,0',
        '0,2,2,2,2,10,10,0,0,0',
        '0,2,2,2,5,5,5,0,0,0',
        '0,0,2,2,2,2,0,0,0,0'],
  },
  cuernos: {
    s: ['0,6,0,0,0,0,0,0,6,0',
        '0,6,6,2,2,2,2,6,6,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,1,8,1,1,9,1,2,0',
        '0,2,1,1,7,7,1,1,2,0',
        '0,0,1,1,1,1,1,1,0,0'],
    n: ['0,6,0,0,0,0,0,0,6,0',
        '0,6,6,2,2,2,2,6,6,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,2,2,2,2,2,2,2,2,0',
        '0,0,2,2,7,7,2,2,0,0',
        '0,0,0,0,1,1,0,0,0,0'],
    e: ['0,6,0,0,0,0,0,0,0,0',
        '0,6,6,2,2,2,0,0,0,0',
        '0,2,2,2,2,2,2,2,0,0',
        '0,2,1,1,1,1,9,1,0,0',
        '0,2,1,1,1,1,7,1,0,0',
        '0,0,1,1,1,1,1,0,0,0'],
  },
};
const NEW_HEADS = [
  { id: 'mohawk', name: 'Mohawk', palette: ['-1', '#f3c39a', '#ec4899', '#232330', '#0b0b12', '#0b0b12', '#f472b6', '#6e2c12', '#3b82f6', '#22c55e', '#fdf4ff', '#22c55e'] },
  { id: 'pelado', name: 'Pelado', palette: ['-1', '#f3c39a', '#e8b98a', '#232330', '#0b0b12', '#0b0b12', '#f472b6', '#6e2c12', '#3b82f6', '#22c55e', '#fefce8', '#22c55e'] },
  { id: 'alien',  name: 'Alien',  palette: ['-1', '#4ade80', '#4ade80', '#15803d', '#232330', '#0b0b12', '#f472b6', '#15803d', '#0b0b12', '#0b0b12', '#22d3ee', '#0b0b12'] },
  { id: 'gato',   name: 'Gato',   palette: ['-1', '#f3c39a', '#fb923c', '#232330', '#0b0b12', '#0b0b12', '#f472b6', '#6e2c12', '#3b82f6', '#22c55e', '#fff7ed', '#22c55e'] },
  { id: 'robot',  name: 'Robot',  palette: ['-1', '#cbd5e1', '#cbd5e1', '#94a3b8', '#232330', '#334155', '#f472b6', '#6e2c12', '#22d3ee', '#22d3ee', '#22d3ee', '#0b0b12'] },
  { id: 'cuernos', name: 'Cuernos', palette: ['-1', '#f3c39a', '#3f3f46', '#232330', '#0b0b12', '#0b0b12', '#ef4444', '#6e2c12', '#3b82f6', '#22c55e', '#fecaca', '#22c55e'] },
];

/* ═══════════ torsos (filas 5-9) ═══════════ */
function legacyTorso(g) { // arte original
  g.rect(4, 5, 2, 1, SKIN);
  g.rect(2, 6, 6, 4, SHIRT);
  g.px(4, 7, ACCENT); g.px(5, 7, ACCENT);
  g.px(4, 8, ACCENT); g.px(5, 8, ACCENT);
  g.rect(2, 9, 6, 1, DARK);
}
const teeTorso = legacyTorso;    // misma silueta que el original
function buzoTorso(g, facing) {  // capucha + cierre + canguro
  if (facing === 'n') g.rect(3, 5, 4, 1, SHADE); else { g.px(3, 5, SHADE); g.px(6, 5, SHADE); }
  g.rect(2, 6, 6, 4, SHIRT);
  g.px(2, 6, SHADE); g.px(7, 6, SHADE);                 // hombros
  g.px(4, 6, ACCENT); g.px(5, 6, ACCENT);               // tiradores
  g.px(4, 7, SHADE); g.px(5, 7, SHADE);                 // cierre
  g.px(4, 8, SHADE); g.px(5, 8, SHADE);
  g.rect(3, 9, 4, 1, SHADE);                            // canguro
}
function tankTorso(g) {          // musculosa: escote + logo
  g.rect(4, 5, 2, 1, SKIN);
  g.rect(2, 6, 6, 4, SHIRT);
  g.px(4, 6, SKIN); g.px(5, 6, SKIN);                   // escote
  g.px(4, 8, ACCENT); g.px(5, 8, ACCENT);               // logo
  g.rect(2, 9, 6, 1, DARK);
}
function costumeTorso(g, facing, spec) {
  g.rect(2, 6, 6, 4, SHIRT);     // cuerpo del onesie (SIN cinturón: silueta continua)
  if (facing === 'n') { g.px(4, 7, SHADE); g.px(5, 8, SHADE); return; }
  if (facing === 'e') return;
  if (spec.belly === 'white') g.rect(3, 6, 4, 4, SLOT8);
  else if (spec.belly === 'cream') g.rect(3, 8, 4, 2, SLOT8);
  if (spec.cheekRuffs) { g.px(0, 5, SLOT8); g.px(9, 5, SLOT8); g.px(0, 6, SLOT8); g.px(9, 6, SLOT8); }
  g.px(3, 7, SLOT9); g.px(6, 7, SLOT9);   // corazón
  g.rect(3, 8, 4, 1, SLOT9);
  g.px(4, 9, SLOT9); g.px(5, 9, SLOT9);
}
/* ═══════════ extremidades ═══════════ */
const legsIdle = (g, foot = DARK) => {
  g.rect(2, 10, 3, 2, PANTS); g.rect(5, 10, 3, 2, PANTS);
  g.rect(2, 12, 3, 1, foot); g.rect(5, 12, 3, 1, foot);
};
const legsWalkA = (g, facing, foot = DARK) => {
  if (facing === 'e') {
    g.rect(5, 10, 2, 2, PANTS); g.rect(5, 12, 3, 1, foot);
    g.rect(2, 10, 2, 2, PANTS); g.rect(1, 12, 3, 1, foot);
  } else {
    g.rect(2, 10, 3, 3, PANTS); g.rect(2, 12, 3, 1, foot);
    g.rect(5, 10, 3, 2, PANTS); g.rect(5, 11, 3, 1, foot);
  }
};
const legsWalkB = (g, facing, foot = DARK) => {
  if (facing === 'e') {
    g.rect(4, 10, 2, 2, PANTS); g.rect(3, 12, 3, 1, foot);
    g.rect(6, 10, 2, 2, PANTS); g.rect(7, 12, 3, 1, foot);
  } else {
    g.rect(5, 10, 3, 3, PANTS); g.rect(5, 12, 3, 1, foot);
    g.rect(2, 10, 3, 2, PANTS); g.rect(2, 11, 3, 1, foot);
  }
};
const legsDanceA = (g, foot = DARK) => {
  g.rect(1, 10, 3, 2, PANTS); g.rect(1, 12, 3, 1, foot);
  g.rect(6, 10, 3, 2, PANTS); g.rect(6, 12, 3, 1, foot);
  g.px(5, 10, ACCENT);
};
const legsDanceB = (g, foot = DARK) => {
  g.rect(2, 10, 3, 2, PANTS); g.rect(2, 12, 3, 1, foot);
  g.rect(5, 10, 3, 2, PANTS); g.rect(6, 11, 3, 1, foot);
};
const armsIdle = (g, facing, sleeve, hand) => {
  g.rect(1, 6, 1, 3, sleeve); g.rect(8, 6, 1, 3, sleeve);
  g.px(1, 9, hand); g.px(8, 9, hand);
};
const armsWalkA = (g, facing, sleeve, hand) => {
  if (facing === 'e') {
    g.rect(3, 6, 1, 3, sleeve); g.px(3, 9, hand);
    g.rect(6, 6, 1, 3, sleeve); g.px(7, 9, hand);
  } else {
    g.rect(1, 6, 1, 3, sleeve); g.px(1, 8, hand);
    g.rect(8, 6, 1, 4, sleeve); g.px(8, 10, hand);
  }
};
const armsWalkB = (g, facing, sleeve, hand) => {
  if (facing === 'e') {
    g.rect(6, 6, 1, 4, sleeve); g.px(6, 10, hand);
    g.rect(4, 6, 1, 3, sleeve); g.px(3, 9, hand);
  } else {
    g.rect(8, 6, 1, 3, sleeve); g.px(8, 8, hand);
    g.rect(1, 6, 1, 4, sleeve); g.px(1, 10, hand);
  }
};
const armsDanceA = (g, sleeve, hand) => {
  g.rect(8, 2, 1, 5, sleeve); g.px(8, 1, hand);
  g.rect(1, 5, 1, 3, sleeve); g.px(0, 8, hand);
};
const armsDanceB = (g, sleeve, hand) => {
  g.rect(1, 2, 1, 5, sleeve); g.px(1, 1, hand);
  g.rect(8, 5, 1, 3, sleeve); g.px(9, 8, hand);
};
const armsWaveA = (g, sleeve, hand) => {
  g.rect(8, 2, 1, 5, sleeve); g.px(8, 1, hand);
  g.rect(1, 6, 1, 3, sleeve); g.px(1, 9, hand);
};
const armsWaveB = (g, sleeve, hand) => {
  g.rect(8, 3, 1, 4, sleeve); g.px(9, 2, hand); g.px(9, 3, sleeve);
  g.rect(1, 6, 1, 3, sleeve); g.px(1, 9, hand);
};
const sitLegsS = (g, handIdx, foot = DARK) => { // frente/espalda: muslos horizontales, canillas colgando a los lados
  g.clear(0, 9, W, 4);
  g.px(1, 9, handIdx); g.px(8, 9, handIdx);
  g.rect(2, 9, 6, 1, SHIRT);
  g.rect(1, 10, 8, 1, PANTS);
  g.px(1, 11, PANTS); g.px(8, 11, PANTS);
  g.px(1, 12, foot); g.px(8, 12, foot);
};
const sitLegsE = (g, handIdx, foot = DARK) => { // perfil: muslos hacia adelante, canillas cuelgan al frente
  g.clear(0, 9, W, 4);
  g.px(2, 9, handIdx); g.px(6, 9, handIdx);
  g.rect(3, 9, 3, 1, SHIRT);
  g.rect(2, 10, 5, 1, PANTS);
  g.px(6, 11, PANTS); g.px(7, 11, PANTS);
  g.px(6, 12, foot); g.px(7, 12, foot);
};
/* ═══════════ capas de cabeza (para el composer del cliente) ═══════════ */
const headLayerFrames = painter => {
  const frames = {};
  for (const d of ['s', 'n', 'e']) {
    const g = new Grid();
    if (typeof painter === 'function') painter(g, d); else headRows(g, painter[d]);
    frames[d] = g.d.slice(0, 6).map(r => r.join(','));
  }
  return frames;
};
const HEADS = [
  { id: 'rori', name: 'Rori', palette: ['-1', '#f3c39a', '#7c2d12', '#a9441f', '#232330', '#0b0b12', '#fb923c', '#6e2c12', '#3b82f6', '#22c55e', '#fb923c', '#22c55e'], painter: headRori },
  { id: 'mora', name: 'Mora', palette: ['-1', '#e8b98a', '#f2c063', '#a9441f', '#232330', '#0b0b12', '#fb923c', '#6e2c12', '#2563eb', '#2563eb', '#fb923c', '#2563eb'], painter: headMora },
  ...NEW_HEADS.map(h => ({ ...h, painter: HEAD_TEMPLATES[h.id] })),
];
const heads = {};
for (const h of HEADS) heads[h.id] = { name: h.name, palette: h.palette, frames: headLayerFrames(h.painter) };

/* Colores de outfit seleccionables (ropas Y disfraces). El runtime remapea
   índices 3/6/7 (remera/buzo/musculosa) y 2/3/4/7 (disfraz) a estos valores. */
const OUTFIT_COLORS = [
  { id: 'ladrillo',  name: 'Ladrillo',  hex: '#a9441f', shade: '#6e2c12', accent: '#fb923c' },
  { id: 'teal',      name: 'Teal',      hex: '#0f766e', shade: '#123f3a', accent: '#2dd4bf' },
  { id: 'violeta',   name: 'Violeta',   hex: '#6d28d9', shade: '#3f1d78', accent: '#c084fc' },
  { id: 'esmeralda', name: 'Esmeralda', hex: '#166534', shade: '#0d3b1e', accent: '#4ade80' },
  { id: 'rosa',      name: 'Rosa',      hex: '#be185d', shade: '#6d0f35', accent: '#f9a8d4' },
  { id: 'naranja',   name: 'Naranja',   hex: '#ea580c', shade: '#7c3508', accent: '#fdba74' },
  { id: 'amarillo',  name: 'Amarillo',  hex: '#eab308', shade: '#6f5504', accent: '#fef08a' },
  { id: 'negro',     name: 'Negro',     hex: '#232330', shade: '#101015', accent: '#94a3b8' },
];

/* ═══════════ frame sets ═══════════ */
function buildFrames(paintHead, paintTorso, sleeve, hand, sitHand, foot = DARK) {
  const mk = facing => { const g = new Grid(); paintHead(g, facing); paintTorso(g, facing); return g; };
  const frames = {
    idle_s: () => { const g = mk('s'); legsIdle(g, foot); armsIdle(g, 's', sleeve, hand); return g; },
    idle_n: () => { const g = mk('n'); legsIdle(g, foot); armsIdle(g, 'n', sleeve, hand); return g; },
    idle_e: () => { const g = mk('e'); legsIdle(g, foot); armsIdle(g, 'e', sleeve, hand); return g; },
    walk_s_a: () => { const g = mk('s'); legsWalkA(g, 's', foot); armsWalkA(g, 's', sleeve, hand); return g; },
    walk_s_b: () => { const g = mk('s'); legsWalkB(g, 's', foot); armsWalkB(g, 's', sleeve, hand); return g; },
    walk_n_a: () => { const g = mk('n'); legsWalkA(g, 'n', foot); armsWalkA(g, 'n', sleeve, hand); return g; },
    walk_n_b: () => { const g = mk('n'); legsWalkB(g, 'n', foot); armsWalkB(g, 'n', sleeve, hand); return g; },
    walk_e_a: () => { const g = mk('e'); legsWalkA(g, 'e', foot); armsWalkA(g, 'e', sleeve, hand); return g; },
    walk_e_b: () => { const g = mk('e'); legsWalkB(g, 'e', foot); armsWalkB(g, 'e', sleeve, hand); return g; },
    dance_a: () => { const g = mk('s'); legsDanceA(g, foot); armsDanceA(g, sleeve, hand); g.px(4, 7, ACCENT); return g; },
    dance_b: () => { const g = mk('s'); legsDanceB(g, foot); armsDanceB(g, sleeve, hand); g.px(5, 7, ACCENT); return g; },
    wave_a: () => { const g = mk('s'); legsIdle(g, foot); armsWaveA(g, sleeve, hand); return g; },
    wave_b: () => { const g = mk('s'); legsIdle(g, foot); armsWaveB(g, sleeve, hand); return g; },
  };
  const built = {};
  for (const [name, fn] of Object.entries(frames)) built[name] = fn();
  built.idle_w = built.idle_e.flipX();
  built.walk_w_a = built.walk_e_a.flipX();
  built.walk_w_b = built.walk_e_b.flipX();
  const sitFor = d => { const g = mk(d); legsIdle(g, foot); armsIdle(g, d, sleeve, hand); (d === 'e' ? sitLegsE : sitLegsS)(g, sitHand, foot); return g; };
  built.sit_s = sitFor('s');
  built.sit_n = sitFor('n');
  built.sit_e = sitFor('e');
  built.sit_w = built.sit_e.flipX();
  return built;
}
const str = g => g.toStrings();
const entry = (id, name, palette, frames, meta) => ({
  id, name, width: W, height: H, palette,
  frames: Object.fromEntries(Object.entries(frames).map(([k, g]) => [k, str(g)])),
  meta,
});

/* ═══════════ personas (rori/mora × ropa × color) ═══════════ */
const TOP_NAMES = { tee: 'Remera', buzo: 'Buzo', tank: 'Musculosa' };
const COLORS = [
  { id: 'ladrillo',  name: 'ladrillo',  shirt: '#a9441f', shade: '#6e2c12', accent: '#fb923c' },
  { id: 'teal',      name: 'teal',      shirt: '#0f766e', shade: '#123f3a', accent: '#2dd4bf' },
  { id: 'violeta',   name: 'violeta',   shirt: '#6d28d9', shade: '#3f1d78', accent: '#c084fc' },
  { id: 'esmeralda', name: 'esmeralda', shirt: '#166534', shade: '#0d3b1e', accent: '#4ade80' },
  { id: 'rosa',      name: 'rosa',      shirt: '#be185d', shade: '#6d0f35', accent: '#f9a8d4' },
];
const SKIN_RORI = '#f3c39a', SKIN_MORA = '#e8b98a', PANTS_C = '#232330', OUTLINE = '#0b0b12';
const PERSONAS = [
  { id: 'rori', name: 'Rori', skin: '#f3c39a', hair: '#7c2d12', eyeL: '#3b82f6', eyeR: '#22c55e', head: headRori },
  { id: 'mora', name: 'Mora', skin: '#e8b98a', hair: '#f2c063', eyeL: '#2563eb', eyeR: '#2563eb', head: headMora },
];
const personaEntries = [];
for (const p of PERSONAS) {
  for (const color of COLORS) {
    for (const top of ['tee', 'buzo', 'tank']) {
      const id = `${p.id}-${top}-${color.id}`;
      const tank = top === 'tank';
      const torso = top === 'tee' ? teeTorso : top === 'buzo' ? buzoTorso : tankTorso;
      const sleeve = tank ? SKIN : SHADE, hand = SKIN;
      const palette = ['-1', p.skin, p.hair, color.shirt, PANTS_C, OUTLINE, color.accent, color.shade, p.eyeL, p.eyeR, color.accent, p.eyeR];
      const frames = buildFrames((g, f) => p.head(g, f), (g, f) => torso(g, f), sleeve, hand, SKIN);
      personaEntries.push(entry(id, `${p.name} · ${TOP_NAMES[top]} ${color.name}`, palette, frames, { kind: 'persona', body: p.id, top, color: color.id }));
    }
  }
}
/* ═══════════ disfraces (onesies) ═══════════ */
const COSTUMES = [
  {
    id: 'vaca', name: 'Vaca',
    palette: ['-1', '#f3c39a', '#7b5636', '#7b5636', '#5a3d24', '#241608', '#f472b6', '#452c19', '#f5efe2', '#f472b6', '#ece0c8', '#ece0c8'],
    top: g => { g.px(2, 0, SLOT10); g.px(7, 0, SLOT10); g.rect(2, 1, 6, 1, SHIRT); g.rect(4, 1, 2, 1, SLOT8); g.px(0, 2, SHIRT); g.px(9, 2, SHIRT); },
  },
  {
    id: 'cerdo', name: 'Cerdo',
    palette: ['-1', '#e8b98a', '#f4a8c0', '#f4a8c0', '#d97f9d', '#4a2530', '#be185d', '#c9758f', '#cf7f9c', '#be185d', '#cf7f9c', '#cf7f9c'],
    top: g => { g.px(2, 0, SHIRT); g.px(7, 0, SHIRT); g.rect(1, 1, 2, 1, SHIRT); g.rect(7, 1, 2, 1, SHIRT); g.px(0, 2, SHIRT); g.px(9, 2, SHIRT); },
    front: g => { g.rect(4, 1, 2, 1, SLOT10); g.px(4, 2, SLOT10); g.px(5, 2, SLOT10); }, // hocico
  },
  {
    id: 'pinguino', name: 'Pingüino',
    palette: ['-1', '#f3c39a', '#7a6ff0', '#7a6ff0', '#574ec4', '#171338', '#f472b6', '#574ec4', '#eef2ff', '#f472b6', '#eef2ff', '#eef2ff'],
    ring: true, belly: 'white',
    top: g => { g.rect(3, 0, 4, 1, SHIRT); },
  },
  {
    id: 'zorro', name: 'Zorro',
    palette: ['-1', '#e8b98a', '#f29a1f', '#f29a1f', '#b4530a', '#3f1d05', '#f472b6', '#b4530a', '#fff1cf', '#f472b6', '#3f1d05', '#fff1cf'],
    belly: 'cream', cheekRuffs: true, tail: true,
    top: g => { g.px(1, 0, SLOT10); g.px(8, 0, SLOT10); g.rect(1, 1, 2, 1, SHIRT); g.rect(7, 1, 2, 1, SHIRT); g.px(1, 1, SLOT8); g.px(8, 1, SLOT8); },
    front: g => { g.rect(3, 5, 4, 1, SLOT8); g.px(4, 5, SLOT10); g.px(5, 5, SLOT10); }, // morrillo + nariz
  },
  {
    id: 'pinguino-real', name: 'Pingüino real',
    palette: ['-1', '#f3c39a', '#322f4d', '#322f4d', '#232138', '#100e1e', '#f472b6', '#232138', '#f1f5f9', '#f472b6', '#fb923c', '#fb923c'],
    ring: true, belly: 'white', feetOrange: true,
    top: g => { g.rect(3, 0, 4, 1, SHIRT); },
    front: g => { g.px(4, 5, SLOT10); g.px(5, 5, SLOT10); }, // pico naranja
  },
  {
    id: 'lobo', name: 'Lobo',
    palette: ['-1', '#e8b98a', '#6b7280', '#6b7280', '#4b5563', '#111827', '#f472b6', '#4b5563', '#e5e7eb', '#f472b6', '#1f2937', '#fbbf24'],
    top: g => { g.px(2, 0, SLOT10); g.px(7, 0, SLOT10); g.px(2, 1, SHIRT); g.px(7, 1, SHIRT); },
    front: g => { g.rect(2, 3, 6, 1, SLOT10); g.px(3, 3, SLOT11); g.px(6, 3, SLOT11); g.rect(3, 5, 4, 1, SLOT8); g.px(4, 5, SLOT10); g.px(5, 5, SLOT10); }, // máscara + ámbar + jeta
  },
];
const costumeEntries = COSTUMES.map(spec => {
  const frames = buildFrames((g, f) => costumeHead(g, f, spec), (g, f) => costumeTorso(g, f, spec), SHIRT, SHADE, SHADE, spec.feetOrange ? SLOT10 : DARK);
  return entry(spec.id, spec.name, spec.palette, frames, { kind: 'disfraz', costume: spec.id });
});
/* ═══════════ legacy (arte idéntico al original) ═══════════ */
const LEGACY = [
  { id: 'neon', name: 'Neon Cyber', palette: ['-1', '#f2c49b', '#06e0ff', '#164e63', '#0f172a', '#0b0b12', '#22d3ee', '#1e6a84'] },
  { id: 'luna', name: 'Luna Violeta', palette: ['-1', '#d9a06b', '#a855f7', '#3b0764', '#1e1b4b', '#120a1e', '#e879f9', '#4c1d95'] },
  { id: 'rex', name: 'Rex Dorado', palette: ['-1', '#ffe0b2', '#f97316', '#7c2d12', '#292524', '#171310', '#facc15', '#9a3f16'] },
  { id: 'nube', name: 'Nube Blanca', palette: ['-1', '#f8d7c3', '#f8fafc', '#334155', '#1e293b', '#0f172a', '#fb7185', '#475569'] },
];
const legacyEntries = LEGACY.map(c => entry(c.id, c.name, c.palette,
  buildFrames(headLegacy, legacyTorso, SHADE, SKIN, SKIN), { kind: 'legacy' }));

const characters = [...legacyEntries, ...personaEntries, ...costumeEntries];
const outPath = path.join(__dirname, '..', 'client', 'assets', 'characters.json');
fs.writeFileSync(outPath, JSON.stringify({ pixelSize: 4, skinTones: SKIN_TONES, outfitTops: ['tee', 'buzo', 'tank'], outfitColors: OUTFIT_COLORS, heads, characters }));
console.log('OK →', outPath);
console.log('personajes:', characters.length, '| KB:', (fs.statSync(outPath).size / 1024).toFixed(1));
