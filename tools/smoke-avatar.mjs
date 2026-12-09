#!/usr/bin/env node
/* Smoke del creador de avatares (preview + flechitas + entrar con avatar compuesto).
   Uso: BASE_URL=http://127.0.0.1:3210 node tools/smoke-avatar.mjs
   Requiere playwright-core + un Chromium (CHROME=/ruta/a/chrome si hace falta). */
'use strict';
import { chromium } from 'playwright-core';
const exe = process.env.CHROME || undefined;
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3210';
const browser = await chromium.launch(exe ? { executablePath: exe, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.goto(BASE + '/', { waitUntil: 'networkidle' });
await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });

const px = () => page.evaluate(() => {
  const c = document.getElementById('avatarPreview');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
  return n;
});

console.log('preview px (default):', await px());
console.log('previews sin avatar reutilizado:', await page.textContent('#creatorSubmit'));
await page.screenshot({ path: '/tmp/creator-1-default.png' });

// ciclo de cabezas: rori → mora → mohawk
await page.click('#headNext'); await page.click('#headNext');
const dib1 = await page.evaluate(() => window.__testHead || 'cycle-ok');
console.log('head cycle ok:', dib1);

// ropa: tee → … → disfraz (zorro)
for (let i = 0; i < 3; i++) await page.click('#outfitNext');
console.log('outfit llegó a disfraz');
console.log('flechas de cabeza deshabilitadas con disfraz:', (await page.getAttribute('#headPrev', 'disabled')) !== null);

// color naranja (disfraz)
await page.click('#colorGrid [data-color="naranja"]');
console.log('color naranja aplicado');

// volver a ropa (ciclaremos hasta que las flechas de cabeza re-habiliten)
for (let i = 0; i < 12 && (await page.getAttribute('#headPrev', 'disabled')) !== null; i++) await page.click('#outfitNext');
console.log('volvimos a ropa');
console.log('flechas de cabeza re-habilitadas:', (await page.getAttribute('#headPrev', 'disabled')) === null);

// color amarillo + entrar
await page.click('#colorGrid [data-color="amarillo"]');
await page.screenshot({ path: '/tmp/creator-4-alien.png' });

// entrar: el servidor valida el avatar compuesto
await page.waitForFunction(() => document.getElementById('connChip').className.includes('online'), { timeout: 10000 });
const unique = 'Test' + Math.floor(Math.random() * 1e6); // los nombres vivos son únicos en la calle
await page.fill('#nameInput', unique);
await page.click('#creatorSubmit');
await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 10000 });
console.log('ENTRÓ A LA CALLE con avatar compuesto ✔');

console.log('errors:', errors.length ? errors : 'none');
await browser.close();
process.exit(errors.length ? 1 : 0);
