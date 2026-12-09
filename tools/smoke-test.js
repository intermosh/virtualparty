/* RETIRADO (protocolo v1) — se reescribe en la etapa 3+ del contrato v2.
   Para la etapa 1 usar tools/smoke-stage1.js. Este script prueba el mundo v1
   (BFS/chat/audio) que todavía existe como referencia en editor.html. */
/* Prueba de humo integral: protocolo base + chat de proximidad + bloqueo de decoración.
   Topología: artista A(5,1) · asistente B(2,8→se mueve a 6,2) · asistente C(3,8)
   - B lejos de A: A NO recibe, C SÍ (adyacente a B), B SÍ (su propio mensaje)
   - B cerca de A: A recibe; C NO (quedó a 6 tiles)
   - throttle: ráfaga de 3 mensajes → el emisor y los destinatarios reciben solo 1
   - (3,0) tiene Parlante (walkable:false en el pool) → move-to debe ser denegado */
'use strict';
const WebSocket = require('ws');
const URL = process.env.SMOKE_URL || 'ws://127.0.0.1:3000/ws';
const log = (who, ...a) => console.log(`[${who}]`, ...a);
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok) => { results.push([name, !!ok]); console.log(`${ok ? '✅' : '❌'} ${name}`); };

function client(who) {
  const ws = new WebSocket(URL);
  const st = { ws, who, msgs: [] };
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString());
    st.msgs.push(m);
    if (m.type !== 'pong' && m.type !== 'batch') log(who, '→', JSON.stringify(m).slice(0, 160));
  });
  ws.on('error', e => log(who, 'ERROR', e.message));
  return st;
}
const flatEvents = st => st.msgs.flatMap(m => (m.type === 'batch' ? (m.events || []) : [m]));
const got = (st, pred) => flatEvents(st).some(pred);
const chats = (st) => flatEvents(st).filter(m => m.type === 'chat-message');

(async () => {
  console.log('Conectando 3 clientes...\n');
  const A = client('A:DJ'), B = client('B:ANA'), C = client('C:LU');
  await wait(300);
  A.ws.send(JSON.stringify({ type: 'join', name: 'DJ Prueba', avatarId: 'neon', role: 'artist' }));
  await wait(150);
  B.ws.send(JSON.stringify({ type: 'join', name: 'Ana', avatarId: 'luna', role: 'attendee' }));
  C.ws.send(JSON.stringify({ type: 'join', name: 'Lu', avatarId: 'rex', role: 'attendee' }));
  await wait(400);

  // posiciones reportadas en room-state
  const posOf = st => { const rs = st.msgs.find(m => m.type === 'room-state'); return Object.fromEntries(rs.users.map(u => [u.name, [Math.round(u.x), Math.round(u.y)]]) ); };
  console.log('posiciones:', JSON.stringify(posOf(A)), '\n');

  // ── 1. chat con B lejos de A ───────────────────────────────
  A.msgs.length = 0; B.msgs.length = 0; C.msgs.length = 0;
  B.ws.send(JSON.stringify({ type: 'chat', text: 'hola estando lejos' }));
  await wait(500);
  check('B ve su propio mensaje', chats(B).some(m => m.text === 'hola estando lejos'));
  check('C (adyacente a B) recibe el mensaje', chats(C).some(m => m.text === 'hola estando lejos' && m.name === 'Ana'));
  check('A (a 7 tiles de B) NO recibe', !chats(A).some(m => m.text === 'hola estando lejos'));

  // ── 2. B se mueve junto al booth y vuelve a escribir ───────
  B.ws.send(JSON.stringify({ type: 'move-to', x: 6, y: 2 }));
  await wait(4000); // ~10 tiles × 280ms + margen
  A.msgs.length = 0; C.msgs.length = 0;
  B.ws.send(JSON.stringify({ type: 'chat', text: 'hola desde el booth' }));
  await wait(500);
  check('A recibe cuando B está a ≤3 tiles', chats(A).some(m => m.text === 'hola desde el booth'));
  check('C (a 6 tiles de B) ya NO recibe', !chats(C).some(m => m.text === 'hola desde el booth'));

  // ── 3. throttle: 3 mensajes en ráfaga → 1 solo pasa ────────
  await wait(1100); // salir de la ventana del mensaje anterior
  A.msgs.length = 0; B.msgs.length = 0;
  B.ws.send(JSON.stringify({ type: 'chat', text: 'rafaga 1' }));
  B.ws.send(JSON.stringify({ type: 'chat', text: 'rafaga 2' }));
  B.ws.send(JSON.stringify({ type: 'chat', text: 'rafaga 3' }));
  await wait(500);
  const receivedByA = chats(A).filter(m => m.text.startsWith('rafaga'));
  const receivedByB = chats(B).filter(m => m.text.startsWith('rafaga'));
  check(`throttle: A recibió exactamente 1 de 3 (recibió ${receivedByA.length})`, receivedByA.length === 1);
  check(`throttle: B recibió su propio mensaje exactamente 1 vez (recibió ${receivedByB.length})`, receivedByB.length === 1);

  // ── 4. decoración walkable:false bloquea el pathfinding ────
  C.msgs.length = 0;
  C.ws.send(JSON.stringify({ type: 'move-to', x: 3, y: 0 })); // Parlante (speaker)
  await wait(600);
  check('move-to a casilla con Parlante es denegado', got(C, m => m.type === 'move-denied'));

  // ── 5. flujo base intacto ──────────────────────────────────
  A.msgs.length = 0; B.msgs.length = 0;
  A.ws.send(JSON.stringify({ type: 'set-track', trackId: 'pista-de-baile' }));
  await wait(300);
  B.ws.send(JSON.stringify({ type: 'move-to', x: 6, y: 3 }));
  await wait(400);
  A.ws.send(JSON.stringify({ type: 'play-control', action: 'skip' }));
  await wait(400);
  check('set-track/track-changed sigue funcionando', got(B, m => m.type === 'track-changed'));
  check('skip pasa a la siguiente pista', got(B, m => m.type === 'track-changed' && m.trackState && m.trackState.trackId === 'medianoche-en-el-salon'));
  check('move-to emite user-path (BFS)', got(A, m => m.type === 'user-path' && m.userId));

  const failed = results.filter(([, ok]) => !ok);
  console.log('\n══════════ RESUMEN:', results.length - failed.length, '/', results.length, 'OK ══════════');
  A.ws.close(); B.ws.close(); C.ws.close();
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
