#!/usr/bin/env node
/* Genera un módulo .mod original (ProTracker M.K., 31 slots, 4 canales) de forma
   programática: samples sintetizados (cuadrada/triángulo/ruido/seno), 6 patrones,
   loop. Composición propia, dedicada CC0. Sirve de fixture de test y de pista
   de fábrica.
   Uso: node tools/generate-demo-module.js [salida.mod] */
'use strict';
const fs = require('fs');
const path = require('path');

const OUT = process.argv[2] || path.join(__dirname, '..', 'client', 'assets', 'tracks', 'ciberdelia-demo.mod');

// ── síntesis ────────────────────────────────────────────────────────────
const SR = 11025;            // sample rate de síntesis (8-bit: la mitad de datos, tamaño ≤20KB)
const AMIGA_CLOCK = 3546895; // PAL: rate = clock / período

function makeSample(wave, freq, seconds) {
  const n = Math.floor(seconds * SR);
  const buf = new Int8Array(n);
  let phase = 0;
  const step = freq / SR;
  let noiseState = 22222;
  for (let i = 0; i < n; i++) {
    phase += step;
    const p = phase - Math.floor(phase);
    let v;
    switch (wave) {
      case 'square': v = p < 0.5 ? 1 : -1; break;
      case 'tri': v = p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4; break;
      case 'noise':
        noiseState = (noiseState * 1103515245 + 12345) & 0x7fffffff;
        v = (noiseState / 0x40000000) - 1; break;
      default: v = Math.sin(2 * Math.PI * p);
    }
    // envolvente: ataque 5ms, decaimiento suave, release 5ms (evita clicks)
    const t = i / SR;
    const env = Math.min(1, t / 0.005) * Math.max(0, 1 - t / seconds * 0.6)
      * Math.min(1, (seconds - t) / 0.005);
    buf[i] = Math.max(-127, Math.min(127, Math.round(v * 110 * env)));
  }
  return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
}

// f0 = frecuencia base con la que se grabó el sample (determina la afinación)
const SAMPLES = [
  { name: 'BASS_SQ', wave: 'square', f0: 220, seconds: 0.5,  volume: 64 }, // A3
  { name: 'LEAD_TRI', wave: 'tri',   f0: 660, seconds: 0.4,  volume: 52 }, // E5
  { name: 'HAT_NOISE', wave: 'noise', f0: 0,   seconds: 0.06, volume: 38 }, // ruido (período fijo)
  { name: 'KICK_SINE', wave: 'sine',  f0: 110, seconds: 0.24, volume: 64 }, // A2
];
const sampleData = SAMPLES.map(s => makeSample(s.wave, s.f0, s.seconds));

// Período Amiga para que un sample grabado a f0 suene a la nota MIDI dada.
// Rango ProTracker válido: 113..856.
function periodFor(f0, midi) {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const p = Math.round(f0 * AMIGA_CLOCK / (f * SR));
  return Math.max(113, Math.min(856, p));
}
const HAT_PERIOD = 322; // rate 1:1 (11025 Hz) para el ruido

// ── composición: 6 patrones de 64 filas, 4 canales ────────────────────
const N = { C3: 48, D3: 50, E3: 52, F3: 53, G3: 55, A3: 57, B3: 59, C4: 60, D4: 62, E4: 64, F4: 65, G4: 67, A4: 69, B4: 71, C5: 72, D5: 74, E5: 76, G5: 79, A5: 81 };
const HAT = -1; // nota centinela: período fijo HAT_PERIOD
const P = [];
function blank() { return Array.from({ length: 64 }, () => [null, null, null, null]); }
function put(pat, row, ch, sample, note, fx = 0, param = 0) { pat[row][ch] = [sample, note, fx, param]; }

// Patrón 0: intro — bajo + kick
{
  const p = blank();
  for (let r = 0; r < 64; r += 8) {
    put(p, r, 0, 1, N.A3); put(p, r, 3, 4, N.C3);
  }
  for (let r = 4; r < 64; r += 8) put(p, r, 0, 1, N.E3);
  P.push(p);
}
// Patrón 1: groove — bajo + lead
{
  const p = blank();
  const bass = [N.A3, null, N.A3, null, N.C4, null, N.A3, null];
  for (let r = 0; r < 64; r += 4) {
    const b = bass[(r / 4) % 8];
    if (b) put(p, r, 0, 1, b);
    put(p, r, 3, 4, N.C3);
  }
  const lead = [N.E4, null, null, N.G4, null, N.A4, null, N.G4, N.E4, null, null, N.D4, null, N.E4, null, null];
  for (let r = 0; r < 64; r += 4) {
    const l = lead[(r / 4) % 16];
    if (l) put(p, r, 1, 2, l);
  }
  for (let r = 2; r < 64; r += 4) put(p, r, 2, 3, HAT);
  P.push(p);
}
// Patrón 2: variación — bajo sube
{
  const p = blank();
  const bass = [N.F3, null, N.F3, null, N.G3, null, N.A3, null];
  for (let r = 0; r < 64; r += 4) {
    const b = bass[(r / 4) % 8];
    if (b) put(p, r, 0, 1, b);
    put(p, r, 3, 4, N.C3);
  }
  const lead = [N.A4, null, N.G4, null, N.E4, null, N.D4, null, N.E4, null, null, N.G4, null, null, N.A4, null];
  for (let r = 0; r < 64; r += 4) {
    const l = lead[(r / 4) % 16];
    if (l) put(p, r, 1, 2, l);
  }
  for (let r = 0; r < 64; r += 2) put(p, r, 2, 3, HAT);
  P.push(p);
}
// Patrón 3: clímax — todo junto
{
  const p = blank();
  for (let r = 0; r < 64; r += 2) {
    put(p, r, 0, 1, [N.A3, N.A3, N.C4, N.A3][(r / 2) % 4]);
    put(p, r, 3, 4, N.C3);
  }
  const lead = [N.E5, null, N.D5, null, N.C5, null, N.D5, null, N.E5, null, N.G5, null, N.A5, null, N.G5, null,
                N.E5, null, N.D5, null, N.C5, null, N.D5, null, N.E5, null, N.D5, null, N.C5, null, null, null];
  for (let r = 0; r < 64; r += 2) {
    const l = lead[(r / 2) % 32];
    if (l) put(p, r, 1, 2, l);
  }
  for (let r = 1; r < 64; r += 2) put(p, r, 2, 3, HAT);
  P.push(p);
}
// Patrón 4: breakdown — solo lead + hats
{
  const p = blank();
  const lead = [N.A4, null, null, null, N.G4, null, null, null, N.E4, null, null, null, N.D4, null, N.E4, null];
  for (let r = 0; r < 64; r += 4) {
    const l = lead[(r / 4) % 16];
    if (l) put(p, r, 1, 2, l);
  }
  for (let r = 2; r < 64; r += 4) put(p, r, 2, 3, HAT);
  put(p, 0, 0, 1, N.A3); put(p, 32, 0, 1, N.F3);
  P.push(p);
}
// Patrón 5: cierre — vuelve el groove y loop
{
  const p = blank();
  for (let r = 0; r < 64; r += 4) {
    put(p, r, 0, 1, [N.A3, null, N.C4, null, N.A3, null, N.E3, null][(r / 4) % 8] || N.A3);
    put(p, r, 3, 4, N.C3);
  }
  const lead = [N.E4, null, null, N.G4, null, N.A4, null, null];
  for (let r = 0; r < 64; r += 4) {
    const l = lead[(r / 4) % 8];
    if (l) put(p, r, 1, 2, l);
  }
  for (let r = 2; r < 64; r += 4) put(p, r, 2, 3, HAT);
  P.push(p);
}

// ── serialización MOD (ProTracker M.K.: 31 slots × 30 bytes) ──────────
const chunks = [];
const push = b => chunks.push(b);

// header: título(20) + 31×sample(30) + songlen(1) + restart(1) + orders(128) + firma(4) = 1084
const header = Buffer.alloc(1084, 0);
header.write('CIBERDELIA DEMO', 0, 'ascii');
let off = 20;
for (let i = 0; i < 31; i++) {
  const s = SAMPLES[i];
  const data = sampleData[i];
  if (s && data) {
    header.write(s.name, off, 22, 'ascii');
    header.writeUInt16BE(Math.ceil(data.length / 2), off + 22); // length en words (del buffer real)
    header.writeUInt8(0, off + 24);                             // finetune
    header.writeUInt8(s.volume, off + 25);                      // volume 0..64
    header.writeUInt16BE(0, off + 26);                          // loop start
    header.writeUInt16BE(0, off + 28);                          // loop length
  }
  // slots vacíos quedan en 0
  off += 30;
}
header.writeUInt8(P.length, off); off += 1; // song length (órdenes usadas)
header.writeUInt8(0, off); off += 1;        // restart position (loop desde 0)
for (let i = 0; i < 128; i++) header.writeUInt8(i < P.length ? i : 0, off + i);
off += 128;
header.write('M.K.', off, 4, 'ascii'); off += 4;
if (off !== 1084) throw new Error('header MOD corrupto: off=' + off);
push(header);

// datos de patrones (1024 bytes cada uno: 64 filas × 4 canales × 4 bytes)
for (const pat of P) {
  const buf = Buffer.alloc(1024, 0);
  for (let row = 0; row < 64; row++) {
    for (let ch = 0; ch < 4; ch++) {
      const cell = pat[row][ch];
      const o = (row * 4 + ch) * 4;
      if (!cell) continue;
      const [sample, note, fx, param] = cell;
      const per = note === HAT ? HAT_PERIOD : periodFor(SAMPLES[sample - 1].f0, note);
      buf.writeUInt8(((sample & 0x10) << 4) | ((per >> 8) & 0x0f), o);
      buf.writeUInt8(per & 0xff, o + 1);
      buf.writeUInt8(((sample & 0x0f) << 4) | (fx & 0x0f), o + 2);
      buf.writeUInt8(param & 0xff, o + 3);
    }
  }
  push(buf);
}

// datos de samples en orden de slot (alineados a word)
for (const data of sampleData) {
  push(data.length % 2 === 0 ? data : Buffer.concat([data, Buffer.from([0])]));
}

const out = Buffer.concat(chunks);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out);
console.log(`OK ${OUT} — ${out.length} bytes (${P.length} patrones, ${sampleData.length} samples, firma M.K. en 1080)`);
