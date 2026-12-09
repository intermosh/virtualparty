# chiptune3 vendorizado (sin build, sin CDN)

Reproductor de tracker modules vía AudioWorklet + WebAssembly (libopenmpt).
El cliente no tiene paso de build: se importa como ES module local.

- **Paquete:** `chiptune3` **0.8.10** (autor: drsnuggles, repo: https://github.com/DrSnuggles/chiptune)
- **Origen:** https://registry.npmjs.org/chiptune3/-/chiptune3-0.8.10.tgz
- **Motor:** libopenmpt 0.8.9 + Emscripten 6.0.12 (WASM embebido en `libopenmpt.worklet.js`)
- **Licencia:** MIT (X11) para el código chiptune3; las partes compiladas de
  libopenmpt conservan la licencia BSD del proyecto OpenMPT. Ver `LICENSE`.
- **Formatos:** `.mod .xm .s3m .it .mptm` (y demás formatos libopenmpt; el servidor
  solo acepta esas 5 extensiones).

## Integridad (sha256)

Tarball npm `chiptune3-0.8.10.tgz` (542914 bytes):
`dd17dfc4294c5292d565a2b8dd8b263a47704207939291e4520fb787b965dcf2`

- `chiptune3.js` (4731 B): `0a8d3466115d63fa47bdc332546b2dd291a3b43556da666549aba48c44772bf6`
- `chiptune3.worklet.js` (13044 B): `22467ff7afe4e2b99fc59d46c032639a80c99c92612f16fe70e621b6483c143b`
- `libopenmpt.worklet.js` (1538505 B): `a4dc170ba5f5904d2c22af57b002287bee77c4f0cf29bdeab2846f2f7c7eadf2`

## Peso agregado

1556280 bytes (~1.48 MiB) de JS/WASM + 1267 bytes de LICENSE.
El WASM va embebido como bytes dentro de `libopenmpt.worklet.js` (probado:
contiene el magic `\0asm`, usa `WebAssembly.instantiate`, sin `eval`/
`new Function`); por eso el CSP necesita `wasm-unsafe-eval` en `script-src`.

## Uso

`client/src/trackerPlayer.js` importa `../vendor/chiptune3/chiptune3.js` y le pasa
el `AudioContext` compartido; conecta `player.gain` al grafo existente
(lowpass→gain). Los 3 `.js` deben convivir en este directorio (rutas relativas).
