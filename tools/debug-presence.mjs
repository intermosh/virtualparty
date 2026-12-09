/** E2E de regresión — bug: tras un reinicio del servidor, un attendee deja de ver al otro usuario.
 *  Reproduce: 2 attendees con código propio en el venue → SIGTERM → respawn (mismo puerto/storage)
 *  y mide si ambos siguen viéndose (engine.getRemoteCount + chip "conectados") SIN recargar.
 *  Uso: node tools/e2e-presence-restart.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 25000 + Math.floor(Math.random() * 4000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'presence-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-presence-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));

const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}${extra ? '  [' + extra + ']' : ''}`); };

const startServer = () => {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), STORAGE_DIR: STORAGE, ADMIN_TOKEN: ADMIN, HOST: '127.0.0.1', RESTART_NOTICE_MS: '1500' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.env.DEBUG && process.stdout.write('[srv] ' + d));
  child.stderr.on('data', d => process.stderr.write('[srv-err] ' + d));
  return child;
};
const waitHealth = async () => {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return true; } catch { /* aún no */ }
    await wait(250);
  }
  return false;
};
const adminApi = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN }, body: JSON.stringify(body) }).then(r => r.json());

let server = startServer();
if (!(await waitHealth())) throw new Error('el servidor no arrancó');

const gen = await adminApi('/admin/codes/generate', { count: 2, role: 'attendee', maxUses: 1, prefix: 'BUG' });
const codes = gen.codes.map(c => c.code);
console.log('códigos:', codes.join(', '), '\n');

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const mkCtx = () => browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' });
const DEBUG = process.argv.includes('--debug');
const capture = ctx => ctx.addInitScript(() => {
  window.__wsFrames = [];
  const Orig = window.WebSocket;
  function Spy(url, proto) {
    const ws = proto ? new Orig(url, proto) : new Orig(url);
    const origSend = ws.send.bind(ws);
    ws.send = data => { window.__wsFrames.push([Date.now(), 'out', String(data).slice(0, 300)]); return origSend(data); };
    ws.addEventListener('message', ev => window.__wsFrames.push([Date.now(), 'in', String(ev.data).slice(0, 300)]));
    return ws;
  }
  Spy.prototype = Orig.prototype;
  Object.setPrototypeOf(Spy, Orig);
  window.WebSocket = Spy;
});
const ctxA = await mkCtx();
const ctxB = await mkCtx();
if (DEBUG) { await capture(ctxA); await capture(ctxB); }
const pageA = await ctxA.newPage();
const pageB = await ctxB.newPage();
pageA.on('pageerror', e => console.log('   [A pageerror]', String(e).slice(0, 160)));
pageB.on('pageerror', e => console.log('   [B pageerror]', String(e).slice(0, 160)));

const enterParty = async (page, name) => {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#viewCreator:not([hidden])', { timeout: 8000 });
  await page.fill('#nameInput', name);
  await page.click('#avatarGrid button');
  await page.click('#creatorSubmit');
  await page.waitForSelector('#viewStreet:not([hidden])', { timeout: 8000 });
};
const redeem = async (page, code) => {
  let pt = null;
  for (let i = 0; i < 40 && !pt; i++) {
    pt = await page.evaluate(() => {
      const r = document.querySelector('#gameCanvas')?.getBoundingClientRect();
      const b = window.__vpp?.engine?.getBoothScreen?.();
      return r && b ? { x: r.x + b.x, y: r.y + b.y } : null;
    });
    if (!pt) await wait(200);
  }
  await page.mouse.click(pt.x, pt.y);
  await page.waitForSelector('#redeemOverlay:not([hidden])', { timeout: 5000 });
  await page.fill('#redeemInput', code);
  await page.click('#redeemSubmit');
  await page.waitForSelector('#redeemOverlay[hidden]', { timeout: 8000 }).catch(() => {});
};
const connText = page => page.evaluate(() => document.querySelector('#connText')?.textContent || '');
const remoteCount = page => page.evaluate(() => window.__vpp?.engine?.getRemoteCount?.() ?? null);
const waitOnline = (page, n, timeoutMs = 25000) => (async () => {
  for (let i = 0; i < timeoutMs / 250; i++) {
    const t = await connText(page);
    if (t.includes(`· ${n} conectado`)) return true;
    await wait(250);
  }
  return false;
})();

try {
  await enterParty(pageA, 'AttendeUno');
  await enterParty(pageB, 'AttendeDos');
  await redeem(pageA, codes[0]);
  await redeem(pageB, codes[1]);
  await wait(800);

  check('tras el canje, A ve a B (venue)', await waitOnline(pageA, 2, 8000), await connText(pageA));
  check('tras el canje, B ve a A (venue)', await waitOnline(pageB, 2, 8000), await connText(pageB));
  check('engine A remoteCount=1', (await remoteCount(pageA)) === 1, `remoteCount=${await remoteCount(pageA)}`);
  check('engine B remoteCount=1', (await remoteCount(pageB)) === 1, `remoteCount=${await remoteCount(pageB)}`);

  // ── reinicio del servidor ──
  const exitPromise = new Promise(r => server.once('exit', r));
  console.log('\n— SIGTERM al servidor —');
  server.kill('SIGTERM');
  await Promise.race([exitPromise, wait(10000)]);
  check('el proceso terminó tras el aviso', server.exitCode !== null || server.signalCode !== null);

  server = startServer();
  if (!(await waitHealth())) throw new Error('el servidor no volvió');

  // ── ¿ambos se siguen viendo, sin recargar? ──
  const reA = await waitOnline(pageA, 2, 30000);
  const reB = await waitOnline(pageB, 2, 30000);
  check('tras reinicio, A sigue viendo a B (sin recargar)', reA, await connText(pageA));
  check('tras reinicio, B sigue viendo a A (sin recargar)', reB, await connText(pageB));
  const countA = await remoteCount(pageA), countB = await remoteCount(pageB);
  check('engine A remoteCount=1 post-restart', countA === 1, `remoteCount=${countA}`);
  check('engine B remoteCount=1 post-restart', countB === 1, `remoteCount=${countB}`);
  const listA = await pageA.evaluate(() => window.__vpp?.engine?.getRemoteList?.().map(r => r.name).join(',') || '[]');
  const listB = await pageB.evaluate(() => window.__vpp?.engine?.getRemoteList?.().map(r => r.name).join(',') || '[]');
  console.log('   remotos en A:', listA, '· remotos en B:', listB);
  if (DEBUG) {
    for (const [label, page] of [['A', pageA], ['B', pageB]]) {
      const frames = await page.evaluate(() => (window.__wsFrames || []).filter(([, dir, data]) => dir === 'in' && !/time.pong|time.ping|chat/.test(data)));
      console.log(`\n— frames WS relevantes en ${label} (${frames.length}):`);
      for (const [t, dir, data] of frames) {
        if (/room.state/.test(data)) {
          try { const m = JSON.parse(data); console.log(`   ${new Date(t).toISOString().slice(11,23)} room.state stage=${m.d.stage} members=[${(m.d.members||[]).map(x=>x.name+'('+x.userId.slice(0,8)+')').join(', ')}]`); } catch {}
        } else console.log(`   ${new Date(t).toISOString().slice(11, 23)} ${dir} ${data.slice(0, 180)}`);
      }
    }
  }
} finally {
  try { server.kill('SIGKILL'); } catch {}
  await browser.close();
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} checks OK`);
process.exit(failed.length ? 1 : 0);
