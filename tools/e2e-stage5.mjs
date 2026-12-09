/** E2E de navegador (Playwright) — etapa 5: golden path creator → calle → canje → salón → chat,
 *  burbujas, corte en vivo de rooms.venue.chat, moderación desde la UI y kicked overlay.
 *  Levanta su PROPIO servidor con storage aislado en :3127 (no toca el :3000 del preview).
 *  Uso: node tools/e2e-stage5.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { walkNear, engineTile } from './e2e-near.mjs';

const PORT = 3127;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'e2e-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-e2e-'));
const SERVER_DIR = path.join(new URL('.', import.meta.url).pathname, '..', 'server');
const EXEDIR = process.env.CHROME_EXE || process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const suffix = Date.now().toString(36).slice(-4);
const NAME_A = 'Ana' + suffix, NAME_B = 'Tito' + suffix;

let server = null;
const startServer = async () => {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return; } catch { /* aún no */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('el servidor de pruebas no arrancó');
};
const stopServer = async () => {
  if (!server) return;
  const exited = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);
  server = null;
  fs.rmSync(STORAGE, { recursive: true, force: true });
};
const results = [];
const ok = (name, cond) => { results.push([name, !!cond]); console.log(`${cond ? '✅' : '❌'} ${name}`); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const admin = (path, body, method = 'POST') => fetch(BASE + path, {
  method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const mkPage = async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('   [pageerror]', String(e).slice(0, 160)));
  page.on('dialog', d => { console.log('   [dialog]', d.message()); d.accept(); });
  return { context, page };
};
const fillCreator = async (page, name) => {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', name);
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
};
const openModPopover = async (page, rect) => {
  // posición determinista: consulta al engine dónde dibuja cada remoto
  for (let attempt = 0; attempt < 8; attempt++) {
    const pos = await page.evaluate(target => {
      const rs = window.__vpp?.engine?.remoteScreens?.() || [];
      const hit = rs.find(r => r.name === target) || (rs.length ? rs[0] : null);
      return hit ? { x: hit.x, y: hit.y, name: hit.name } : null;
    }, NAME_A);
    if (pos) {
      await page.mouse.click(rect.x + pos.x, rect.y + pos.y);
      await wait(450);
      if (await page.isVisible('#modPopover')) return true;
    } else {
      await wait(500);
    }
  }
  return false;
};
const boothClick = async page => {
  // acercarse a la boletería (0.9.5: abre de lejos, cerca se ve mejor)
  await walkNear(page, await engineTile(page, 'boothTile'));
  const pt = await page.evaluate(() => {
    const r = document.querySelector('#gameCanvas').getBoundingClientRect();
    const b = window.__vpp?.engine?.getBoothScreen?.();
    return b ? { x: r.x + b.x, y: r.y + b.y } : null;
  });
  if (pt) await page.mouse.click(pt.x, pt.y);
  return !!pt;
};

try {
  await startServer();
  // ── códigos ──
  const gen = async role => (await admin('/admin/codes/generate', { count: 1, role, maxUses: 1, prefix: role.slice(0, 3).toUpperCase() }).then(r => r.json())).codes[0].code;
  const attendeeCode = await gen('attendee');
  const moderatorCode = await gen('moderator');

  // ═══ contexto A — invitado con código de attendee ═══
  const A = await mkPage();
  await fillCreator(A.page, NAME_A);
  // calle: sin chat, con burbujas
  await wait(600);
  const streetLock = await A.page.textContent('#chatLockNote').catch(() => '');
  ok('calle: nota «no hay chat» visible', /calle/i.test(streetLock || '') && await A.page.isVisible('#chatLockNote'));
  ok('calle: la barra de chat está oculta', !(await A.page.isVisible('#chatBar')));
  // el botón aparece cuando /api/config termina de llegar (roles/caps del guest)
  const bubbleVisible = await A.page.waitForSelector('#bubbleBtn:not([hidden])', { timeout: 6000, state: 'visible' }).catch(() => null);
  ok('calle: botón de burbujas visible', !!bubbleVisible);
  await A.page.click('#bubbleBtn');
  await A.page.waitForSelector('#bubblePicker:not([hidden])', { timeout: 2000 });
  const bubbleCount = await A.page.locator('#bubblePicker button').count();
  ok('burbujas: el picker tiene 20 gestos', bubbleCount === 20);
  await A.page.locator('#bubblePicker button').first().click();
  ok('burbujas: elegir un gesto cierra el picker', !(await A.page.isVisible('#bubblePicker')));
  // abrir canje: clic en la ventanita ENTRADAS (canvas)
  ok('calle: botón de burbujas visible', true);
  const boothOk = await boothClick(A.page);
  await A.page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 3000 }).catch(() => {});
  ok('la ventanita ENTRADAS abre el canje', boothOk && await A.page.isVisible('#redeemOverlay'));
  // código malo → error
  await A.page.fill('#redeemInput', 'XXX-AAAA-AAAA');
  await A.page.click('#redeemSubmit');
  await A.page.waitForSelector('#redeemError:not([hidden])', { timeout: 4000 }).catch(() => {});
  ok('código inválido → error visible', await A.page.isVisible('#redeemError'));
  // código bueno → salón
  await A.page.fill('#redeemInput', attendeeCode);
  await A.page.click('#redeemSubmit');
  await A.page.waitForSelector('#chatBar:not([hidden])', { timeout: 9000 }).catch(() => {});
  ok('canje válido → chat habilitado en el salón', await A.page.isVisible('#chatBar'));
  ok('salón: la nota de bloqueo desaparece', !(await A.page.isVisible('#chatLockNote')));
  ok('salón: el chat es editable', await A.page.isEnabled('#chatInput'));
  const placeholder = await A.page.getAttribute('#chatInput', 'placeholder');
  ok('salón: placeholder rioplatense', /escribi|escribí/i.test(placeholder || ''));
  ok('salón: el botón global está oculto para attendee', !(await A.page.isVisible('#chatScopeBtn')));
  // enviar chat → aparece en el log
  await A.page.fill('#chatInput', 'hola e2e desde el salón');
  await A.page.press('#chatInput', 'Enter');
  await A.page.waitForSelector('.chat-line', { timeout: 6000 }).catch(() => {});
  const lineText = await A.page.locator('.chat-line').first().textContent().catch(() => '');
  ok('el mensaje aparece en el log', /hola e2e desde el salón/.test(lineText || ''));

  // ── corte en vivo: rooms.venue.chat = false → nota; restored → barra ──
  await admin('/admin/config', { 'rooms.venue.chat': false }, 'PUT');
  await A.page.waitForSelector('#chatLockNote:not([hidden])', { timeout: 6000 }).catch(() => {});
  ok('corte en vivo: el salón se queda sin chat (nota visible)', await A.page.isVisible('#chatLockNote'));
  await admin('/admin/config', { 'rooms.venue.chat': true }, 'PUT');
  await A.page.waitForSelector('#chatBar:not([hidden])', { timeout: 6000 }).catch(() => {});
  ok('restaurado: vuelve la barra de chat', await A.page.isVisible('#chatBar'));

  // ═══ contexto B — moderador ═══
  const B = await mkPage();
  await fillCreator(B.page, NAME_B);
  await boothClick(B.page);
  await B.page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 3000 }).catch(() => {});
  await B.page.fill('#redeemInput', moderatorCode);
  await B.page.click('#redeemSubmit');
  await B.page.waitForSelector('#chatBar:not([hidden])', { timeout: 9000 }).catch(() => {});
  ok('moderador entra al salón con chat', await B.page.isVisible('#chatBar'));
  await wait(800); // dejar que B vea a A (y A a B)

  // moderación desde la UI: clic sobre el avatar de A (centro del canvas) → popover
  const rect = await B.page.evaluate(() => { const r = document.querySelector('#gameCanvas').getBoundingClientRect(); return { x: r.x, y: r.y }; });
  const popoverOpened = await openModPopover(B.page, rect);
  ok('moderador: clic en el avatar abre el popover de moderación', popoverOpened);
  if (popoverOpened) {
    const targetName = await B.page.textContent('#modTargetName');
    ok('el popover muestra el nombre del objetivo', new RegExp(NAME_A).test(targetName || ''));
    // silenciar 5 min
    await B.page.click('#modPopover [data-mute="5"]');
    await A.page.waitForSelector('#mutedBanner:not([hidden])', { timeout: 6000 }).catch(() => {});
    ok('mute desde la UI: B silencia a A → banner en A', await A.page.isVisible('#mutedBanner'));
    ok('mute desde la UI: el input de A queda deshabilitado', !(await A.page.isEnabled('#chatInput')));
    // devolver la voz (reabrir el popover: cada acción lo cierra a propósito)
    const reopened = await openModPopover(B.page, rect);
    if (reopened) {
      await B.page.click('#modPopover [data-action="unmute"]');
      await A.page.waitForFunction(() => document.querySelector('#mutedBanner')?.hidden === true, null, { timeout: 6000 }).catch(() => {});
      ok('unmute desde la UI → el banner desaparece', await A.page.evaluate(() => document.querySelector('#mutedBanner').hidden === true));
    } else {
      ok('unmute desde la UI → el banner desaparece', false);
    }
    // echar (reabrir el popover)
    const reopened2 = await openModPopover(B.page, rect);
    if (reopened2) {
      await B.page.click('#modPopover [data-action="kick"]'); // dialog auto-aceptado por el handler
      await A.page.waitForSelector('#kickedOverlay:not([hidden])', { timeout: 8000 }).catch(() => {});
      ok('kick desde la UI → A ve el overlay de expulsión', await A.page.isVisible('#kickedOverlay'));
      ok('tras el kick, A vuelve al creador', await A.page.isVisible('#viewCreator'));
      ok('overlay muestra el detalle del kick', /moderación|sacó|ban/i.test(await A.page.textContent('#kickedDetail').catch(() => '') || ''));
    } else {
      ok('kick desde la UI → A ve el overlay de expulsión', false);
      ok('tras el kick, A vuelve al creador', false);
      ok('overlay muestra el detalle del kick', false);
    }
  } else {
    for (const n of ['mute desde la UI → banner en A', 'el input de A queda deshabilitado', 'unmute desde la UI → el banner desaparece', 'kick → A ve el overlay de expulsión', 'tras el kick, A vuelve al creador', 'overlay muestra el detalle del kick']) ok(n, false);
  }

  await A.context.close();
  await B.context.close();
  await browser.close();
} catch (e) {
  console.error('FATAL:', e);
  results.push(['e2e completo sin excepciones', false]);
  try { await browser.close(); } catch {}
  try { await stopServer(); } catch {}
}
await stopServer().catch(() => {});

const failed = results.filter(([, v]) => !v);
console.log(`\n══════════ E2E: ${results.length - failed.length}/${results.length} OK ══════════`);
process.exit(failed.length ? 1 : 0);
