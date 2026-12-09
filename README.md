# 🪩 Ciberdelia

Salón virtual 2D estilo isometrico para conciertos y fiestas en vivo: salón para hasta
**150 personas** (y 300 en la calle), entrada con código de ingreso, movimiento
point-and-click, música sincronizada ("radio en vivo") y todo el arte/layout editable
por JSON — sin recompilar nada.

Canvas 2D isométrico (sin WebGL), JS con módulos ES nativos sin framework,
Node + `ws` para el realtime. Mobile-first: 100 % operable por touch.

**Versión actual: 0.9.9** 

---

## ✨ Qué incluye

- 🚪 **Salón + calle**: venue con capacidad configurable (default 150), street (default 300); entrada con códigos de un solo uso generados desde el panel.
- 🎭 **Creador de personaje** + 40 avatares pixel-art (humanoide, animales, variantes de ropa) + editor de avatares.
- 🎵 **DJ con música sincronizada**: subí módulos tracker (`.mod` / `.xm`) y todos los presentes escuchan lo mismo, con "radio en vivo".
- 🛠️ **Editores web**: layout de sala, pool de objetos (con **brillo por objeto**: color + 4 sliders de intensidad), códigos de ingreso y avatares. Todo persiste en JSON.
- 💬 **Chat por proximidad** (radio Chebyshev) + @menciones que atraviesan el radio, burbujas de gestos, La Pared (LED gigante configurable).
- 🕹️ **Objetos arcade con URL configurable**: incrustan cualquier juego/página web en un iframe dentro del salón.
- 📱 **Mobile-first**: tap = interactuar, swipe = mover la cámara; paneo del salón con mouse o un dedo.
- ⚡ **Sin build**: estáticos tal cual + un solo proceso Node (HTTP + API + WebSocket).

---

## 🚀 Quickstart

Requisitos: **Node.js ≥ 20**. Sin paso de build.

```sh
# 1) dependencias del servidor (solo `ws`)
cd server && npm ci && cd ..

# 2) estado + token admin (imprescindible para los paneles)
export STORAGE_DIR="$(pwd)/data"               # se crea solo; ahí vive todo el estado
export ADMIN_TOKEN="$(openssl rand -hex 32)"   # largo y aleatorio

# 3) arrancar
node server/src/server.js
```

Abrí http://localhost:3000 — `/healthz` debe responder `{"ok":true,...}`.
El primer arranque siembra salas, pool de objetos, personajes y config de fábrica
(desde `client/assets/`). Borrar `STORAGE_DIR` equivale a volver a fábrica.

## 🐳 Docker

```sh
docker build -t ciberdelia .
docker run -p 3000:3000 -e ADMIN_TOKEN=<token-largo> -v ciberdelia-data:/data ciberdelia
```

El estado vive en el volumen `/data` (`STORAGE_DIR=/data` ya viene en la imagen).

---


## 🗂️ Estructura

```
├── client/            UI (estáticos, sin build)
│   ├── index.html     fiesta (creador + calle + salón)
│   ├── config.html editor.html objetos.html avatar-editor.html
│   ├── env.js         base API/WS (mismo origen por default; ver «Split cliente»)
│   ├── src/           juego (game, audio, sprites, mundo iso, net, cámara…)
│   └── assets/        seeds de fábrica (salas, pool, personajes) + uploads del DJ
├── server/            Node + ws (API + WebSocket + estáticos)
│   ├── src/server.js  HTTP/WS, rutas, heartbeat, shutdown elegante
│   ├── src/core/      rooms, sessions, codes, chat, wall, audio, moderation…
│   └── config.defaults.json + config.schema.json
├── tools/             humo (smoke-*) y e2e (e2e-*, playwright) + generadores
├── Dockerfile         imagen única (estáticos + API + WS)
└── .env.example       variables documentadas
```
