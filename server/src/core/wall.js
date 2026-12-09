/* La Pared (etapa 11, update): pizarra de mensajes del venue.
   - Cualquier sesión puede dejar un mensaje (rate-limited por limits.wall).
   - Se persiste en storage (key 'wall.messages') como ring buffer (máx. 40)
     para que sobreviva reinicios y llegue a quienes entran después.
   - Broadcast `wall.message` a la sala completa; `wall.state` al conectar. */
'use strict';

const MAX_MESSAGES = 40;
const MAX_LEN = 60;

export function createWallManager({ storage, sanitizeText } = {}) {
  const clean = sanitizeText || (t => String(t ?? '').replace(/\s+/g, ' ').trim());
  let messages = []; // [{ id, text, by, role, serverNow }] — más viejo primero
  let nextId = 1;
  let loaded = false;

  const load = async () => {
    if (loaded) return;
    loaded = true;
    try {
      const doc = await storage?.get('wall.messages');
      if (Array.isArray(doc?.messages)) {
        messages = doc.messages
          .filter(m => m && typeof m.text === 'string' && m.text.trim())
          .slice(-MAX_MESSAGES)
          .map(m => ({ id: Number(m.id) || 0, text: String(m.text), by: String(m.by || 'Anónimo'), role: String(m.role || 'guest'), serverNow: Number(m.serverNow) || Date.now() }));
        nextId = messages.reduce((acc, m) => Math.max(acc, m.id), 0) + 1;
      }
    } catch { /* sin historial: arrancamos vacíos */ }
  };

  const persist = () => {
    storage?.set('wall.messages', { messages }).catch(() => {});
  };

  /** Agrega un mensaje ya sanitizado; devuelve el mensaje creado. */
  const post = ({ text, by, role }) => {
    const cleanText = clean(text).slice(0, MAX_LEN);
    if (!cleanText) return null;
    const msg = { id: nextId++, text: cleanText, by: String(by || 'Anónimo').slice(0, 40), role: String(role || 'guest'), serverNow: Date.now() };
    messages.push(msg);
    if (messages.length > MAX_MESSAGES) messages = messages.slice(-MAX_MESSAGES);
    persist();
    return msg;
  };

  /** Estado para `wall.state` (últimos `n`, más viejo primero). */
  const state = (n = 12) => ({ messages: messages.slice(-Math.max(1, n)) });

  /** Resetea el historial completo («textos a cero»). Devuelve cuántos se borraron. */
  const clear = () => {
    const n = messages.length;
    messages = [];
    nextId = 1;
    persist();
    return n;
  };

  return { load, post, state, clear, MAX_LEN };
}
