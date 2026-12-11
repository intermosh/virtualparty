/* Cyberpool relay (0.9.13) — WebSocket multijugador para client/games/cyberpool.html.
   Núcleo [RELAY CORE] de pool-relay.js (aportado por el dueño) montado en ESTE
   servidor vía `server.on('upgrade')` (opción B del header original): el juego
   usa por default el mismo origen `/pool-relay` (?room= opcional).
   Sin dependencias: frames RFC 6455 a mano. Sin Origin check a propósito
   (el HTML va embebido en iframes). */
import crypto from 'node:crypto';

const MAX_CLIENTS_PER_ROOM = 32;
const MAX_MSG = 2048;

/** true si el upgrade pide el relay (con o sin barra final). */
export function isPoolRelayRequest(req) {
  try {
    const u = (req.url || '').split('?')[0];
    return u === '/pool-relay' || u === '/pool-relay/';
  } catch { return false; }
}

const rooms = new Map();   // room -> Map(id -> conn)
let nextId = 0;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function roomOf(name) {
  let r = rooms.get(name);
  if (!r) { r = new Map(); rooms.set(name, r); }
  return r;
}

/* --- escritura de frames WS (servidor: sin máscara) --- */
function frame(op, payload) {
  const data = Buffer.from(payload);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | op;   // FIN + opcode
  return Buffer.concat([header, data]);
}
function wsSend(conn, obj) {
  if (conn.dead) return;
  try { conn.sock.write(frame(1, JSON.stringify(obj))); } catch (e) { kill(conn); }
}
function wsClose(conn) {
  if (conn.dead) return;
  try { conn.sock.write(frame(8, '')); } catch (e) {}
  setTimeout(() => { try { conn.sock.destroy(); } catch (e) {} }, 100);
}
function kill(conn) {
  if (conn.dead) return;
  conn.dead = true;
  try { conn.sock.destroy(); } catch (e) {}
  const room = rooms.get(conn.room);
  if (room) {
    room.delete(conn.id);
    if (room.size === 0) rooms.delete(conn.room);
    for (const other of room.values()) wsSend(other, { t: 'bye', f: conn.id });
  }
  console.log(`- conn ${conn.id} room=${conn.room}`);
}
function broadcast(conn, obj) {
  const room = rooms.get(conn.room);
  if (!room) return;
  const raw = JSON.stringify(obj);
  for (const other of room.values()) {
    if (other === conn || other.dead) continue;
    try { other.sock.write(frame(1, raw)); } catch (e) { kill(other); }
  }
}

/* --- lectura de frames WS (cliente: siempre con máscara) --- */
function feed(conn, chunk) {
  conn.buf = Buffer.concat([conn.buf, chunk]);
  while (true) {
    const b = conn.buf;
    if (b.length < 2) return;
    const fin = (b[0] & 0x80) !== 0;
    const op = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (b.length < 4) return;
      len = b.readUInt16BE(2); off = 4;
    } else if (len === 127) {
      if (b.length < 10) return;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(MAX_MSG)) { kill(conn); return; }
      len = Number(big); off = 10;
    }
    if (len > MAX_MSG) { kill(conn); return; }
    let mask = null;
    if (masked) {
      if (b.length < off + 4) return;
      mask = b.subarray(off, off + 4); off += 4;
    }
    if (b.length < off + len) return;
    let payload = b.subarray(off, off + len);
    if (mask) {
      payload = Buffer.from(payload);           // copia para des-enmascarar
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }
    conn.buf = b.subarray(off + len);
    if (!fin) { kill(conn); return; }           // no soportamos fragmentación (no se usa)

    if (op === 0x8) { wsClose(conn); kill(conn); return; }       // close
    if (op === 0x9) {                                             // ping → pong
      try { conn.sock.write(frame(10, payload)); } catch (e) { kill(conn); }
      continue;
    }
    if (op === 0xA) { conn.alive = true; continue; }              // pong
    if (op === 0x1) {                                             // texto JSON
      let msg = null;
      try { msg = JSON.parse(payload.toString('utf8')); } catch (e) {}
      if (msg && typeof msg === 'object' && typeof msg.t === 'string') {
        msg.f = conn.id;
        broadcast(conn, msg);
      }
      continue;
    }
    // binarios u otros: ignorar
  }
}

export function acceptPoolUpgrade(req, sock) {
  ensureKeepalive();  // arranca perezoso con la primera conexión
  const key = req.headers['sec-websocket-key'];
  if (!key) { sock.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  sock.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n` +
    '\r\n'
  );
  const url = new URL(req.url, 'http://x');
  const room = (url.searchParams.get('room') || 'cyberpool').slice(0, 32);
  const r = roomOf(room);
  if (r.size >= MAX_CLIENTS_PER_ROOM) {
    sock.write(frame(1, JSON.stringify({ t: 'sys', err: 'full' })));
    setTimeout(() => sock.destroy(), 200);
    return;
  }
  const conn = {
    id: ++nextId, room, sock, buf: Buffer.alloc(0), dead: false, alive: true
  };
  r.set(conn.id, conn);
  sock.on('data', d => feed(conn, d));
  sock.on('error', () => kill(conn));
  sock.on('close', () => kill(conn));
  console.log(`+ conn ${conn.id} room=${room} (${r.size} en sala)`);
  /* el recién llegado conoce su id y quiénes ya estaban */
  wsSend(conn, { t: 'sys', id: conn.id, peers: [...r.keys()].filter(i => i !== conn.id) });
}

/* keepalive: ping cada 10s, mata si no hay pong (limpia zombis rápido) */
let keepaliveOn = false;
function ensureKeepalive() {
  if (keepaliveOn) return;
  keepaliveOn = true;
  const t = setInterval(() => {
  for (const r of rooms.values())
    for (const c of r.values()) {
      if (c.dead) continue;
      if (!c.alive) { kill(c); continue; }
      c.alive = false;
      try { c.sock.write(frame(9, '')); } catch (e) { kill(c); }
    }
}, 10000);
  if (t.unref) t.unref();
}
