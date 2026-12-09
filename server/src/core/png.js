/* PNG mínimo para sprites de objetos (0.9.10): firma + IHDR (dimensiones) +
   transparencia (canal alfa o chunk tRNS). Sin dependencias: parseo directo.
   Usado por el endpoint de subida y por el validador del pool. */
'use strict';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Parsea un PNG y devuelve { width, height, hasAlpha }. Lanza Error('bad_png') si no es PNG. */
export function parsePng(buf) {
  const bad = () => Object.assign(new Error('no es un PNG válido'), { code: 'bad_png' });
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) throw bad();
  const ihdrLen = buf.readUInt32BE(8);
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrLen !== 13 || ihdrType !== 'IHDR') throw bad();
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  if (![0, 2, 3, 4, 6].includes(colorType)) throw bad();
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw bad();
  // gris+alfa y RGBA siempre tienen transparencia; el resto solo con chunk tRNS
  // (que por spec va antes del primer IDAT: al llegar a IDAT se deja de buscar).
  let hasAlpha = colorType === 4 || colorType === 6;
  if (!hasAlpha) {
    let off = 8;
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.subarray(off + 4, off + 8).toString('ascii');
      if (type === 'tRNS') { hasAlpha = true; break; }
      if (type === 'IDAT' || type === 'IEND') break;
      if (!Number.isInteger(len) || len < 0 || off + 12 + len > buf.length) break;
      off += 12 + len;
    }
  }
  return { width, height, hasAlpha };
}
