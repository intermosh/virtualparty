/** Probe focalizado — item 2: qué recibe cada cliente tras el restart y qué hace el engine.
 *  Uso: node tools/debug-presence2.mjs */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 26000 + Math.floor(Math.random() * 3000);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'presence-admin-token';
const STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'vpp-presence2-'));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, '..', 'server');
const EXEDIR = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const wait = ms => new Promise(r => setTimeout(r, ms));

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

const browser = await chromium.launch({ executablePath: EXEDIR, args: ['--no-sandbox'] });
const capture = ctx => ctx.addInitScript(() => {
  window.__wsFrames = [];
  const Orig = window.WebSocket;
  function Spy(url, proto) {
    const ws = proto ? new Orig(url, proto) : new Orig(url);
    const origSend = ws.send.bind(ws);
    ws.send = data => { window.__wsFrames.push([Date.now(), 'out', String(data)]); return origSend(data); };
    ws.addEventListener('message', ev => window.__wsFrames.push([Date.now(), 'in', String(ev.data)]));
    return ws;
  }
  Spy.prototype = Orig.prototype;
  Object.setPrototypeOf(Spy, Orig);
  window.WebSocket = Spy;
});
const mkCtx = async () => { const c = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'es-AR' }); await capture(c); return c; };
const ctxA = await mkCtx(), ctxB = await mkCtx();
const pageA = await ctxA.newPage(), pageB = await ctxB.newPage();
pageA.on('pageerror', e => console.log('   [A pageerror]', String(e).slice(0, 300)));
pageB.on('pageerror', e => console.log('   [B pageerror]', String(e).slice(0, 300)));
pageA.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('   [A console.' + m.type() + ']', m.text().slice(0, 200)); });
pageB.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('   [B console.' + m.type() + ']', m.text().slice(0, 200)); });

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

await enterParty(pageA, 'AttendeUno');
await enterParty(pageB, 'AttendeDos');
await redeem(pageA, codes[0]);
await redeem(pageB, codes[1]);
await wait(1500);
console.log('PRE-RESTART  A remotes=', await pageA.evaluate(() => window.__vpp?.engine?.getRemoteCount?.()), ' chip=', await pageA.evaluate(() => document.querySelector('#connText')?.textContent));
console.log('PRE-RESTART  B remotes=', await pageB.evaluate(() => window.__vpp?.engine?.getRemoteCount?.()), ' chip=', await pageB.evaluate(() => document.querySelector('#connText')?.textContent));

const exitPromise = new Promise(r => server.once('exit', r));
server.kill('SIGTERM');
await Promise.race([exitPromise, wait(10000)]);
console.log('\n— SIGTERM; respawn —\n');
server = startServer();
await waitHealth();
// muestreo cada 500 ms durante 8 s, SIN tocar nada
for (let i = 0; i < 16; i++) {
  await wait(500);
  const a = await pageA.evaluate(() => [window.__vpp?.engine?.getRemoteCount?.(), document.querySelector('#connText')?.textContent]);
  const b = await pageB.evaluate(() => [window.__vpp?.engine?.getRemoteCount?.(), document.querySelector('#connText')?.textContent]);
  console.log(`t+${((i + 1) * 0.5).toFixed(1)}s  A remotes=${a[0]} "${a[1]}"   B remotes=${b[0]} "${b[1]}"`);
}
for (const [label, page] of [['A', pageA], ['B', pageB]]) {
  const frames = await page.evaluate(() => (window.__wsFrames || []).filter(([, dir, data]) => dir === 'in' && /room\.state|user\.joined|user\.left|session\.state|server\.restarting/.test(data)));
  console.log(`\n=== frames relevantes ${label} ===`);
  for (const [t, dir, data] of frames) {
    const d = (() => { try { return JSON.parse(data); } catch { return null; } })();
    if (d?.t === 'room.state') console.log(`  ${new Date(t).toISOString().slice(11, 23)} room.state stage=${d.d.stage} members=[${(d.d.members || []).map(m => m.name + '(' + String(m.userId).slice(0, 6) + ',' + (m.role || '?') + ')').join(', ')}]`);
    else console.log(`  ${new Date(t).toISOString().slice(11, 23)} ${d?.t || 'PARSE-FAIL'} ${String(data).slice(0, 160)}`);
  }
}
try { server.kill('SIGKILL'); } catch {}
await browser.close();
