/* Chat de proximidad + burbujas (etapa 5).
   - Radio Chebyshev desde `chat.radius` (config), resuelto por el SERVIDOR con
     la posición que él conoce (nunca la reportada por el cliente).
   - cap chat.read_all (moderadores) recibe TODOS los chat.message sin rango.
   - scope 'global': solo roles con cap chat.global; llega a toda la sala.
   - Menciones "@Nombre": longest-match contra los miembros conectados de la sala,
     máximo `chat.maxMentions`; mencionados reciben el mensaje fuera de rango
     (mentionBypassesRange) y responden con badge "@" en el avatar (cliente).
   - Street tiene chat deshabilitado por config (rooms.street.chat=false): solo burbujas.
   - Todo texto pasa por sanitizeText (control chars fuera, espacios colapsados). */
'use strict';

export const BUBBLE_SET = [
  '👍', '❤️', '😂', '😮', '🎉', '🥳', '👏', '🔥', '💃', '🕺',
  '🙌', '😍', '🤝', '🍻', '🎶', '😎', '🤩', '✨', '💜', '🙏',
];

export function createChatManager({ getConfig, sessions, rooms, makeSend }) {
  const cfg = () => (getConfig ? getConfig() : {});

  /** Texto seguro: sin controles, espacios colapsados. NO recorta largo (lo hace el caller). */
  const sanitizeText = raw => String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  /**
   * Menciones: @Nombre longest-match contra miembros conectados de la sala.
   * Devuelve [{ userId, name }] únicos, máximo `chat.maxMentions` (default 2).
   */
  function parseMentions(text, members, max = 2) {
    const found = [];
    const seen = new Set();
    const lower = String(text).toLowerCase();
    const candidates = (members || [])
      .filter(m => m && m.name)
      .map(m => ({ userId: m.userId, name: String(m.name), norm: String(m.name).toLowerCase() }))
      .sort((a, b) => b.norm.length - a.norm.length);
    for (const c of candidates) {
      if (found.length >= max) break;
      if (seen.has(c.userId)) continue;
      if (lower.includes('@' + c.norm)) {
        found.push({ userId: c.userId, name: c.name });
        seen.add(c.userId);
      }
    }
    return found;
  }

  const tileOfLive = s => rooms.positionAt(s) ?? s.pos ?? null;

  /** ¿El rol de la sesión tiene cap chat.read_all? (moderadores leen todo el chat, sin rango) */
  const canReadAll = s => {
    const caps = cfg()?.roles?.[s?.role]?.caps;
    return Array.isArray(caps) && caps.includes('chat.read_all');
  };

  /**
   * Entrega `chat.message`/`bubble.show` a la sala.
   * radius > 0 → Chebyshev; radius 0/null → sala completa.
   * mentionIds (Set) recibe aunque esté fuera de rango.
   * Sesión con cap chat.read_all (moderadores) recibe chat.message siempre, sin rango.
   */
  function deliver(stage, fromTile, type, payload, { radius = 0, mentionIds = null } = {}) {
    let sent = 0;
    for (const s of sessions.listStage(stage)) {
      if (!s.socket) continue;
      const rt = tileOfLive(s);
      const inRange = !radius
        || (rt && fromTile && Math.abs(rt.x - fromTile.x) <= radius && Math.abs(rt.y - fromTile.y) <= radius)
        || (type === 'chat.message' && canReadAll(s));
      const mentioned = mentionIds && mentionIds.has(s.userId);
      if (!inRange && !mentioned) continue;
      try {
        if (makeSend(s.socket)(type, payload)) sent++;
      } catch { /* socket muerto: el próximo close lo limpia */ }
    }
    return sent;
  }

  return { sanitizeText, parseMentions, deliver, BUBBLE_SET, tileOfLive };
}
