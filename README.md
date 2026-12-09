# 🪩 Ciberdelia

Salón virtual 2D estilo Habbo para conciertos y fiestas en vivo: salón para hasta
**150 personas** (y 300 en la calle), entrada con código de ingreso, movimiento
point-and-click, música sincronizada ("radio en vivo") y todo el arte/layout editable
por JSON — sin recompilar nada.

Canvas 2D isométrico (sin WebGL), JS con módulos ES nativos sin framework,
Node + `ws` para el realtime. Mobile-first: 100 % operable por touch.

**Versión actual: 0.9.12** (colores rápidos + backup en objetos).

---

## ✨ Qué incluye

- 🚪 **Salón + calle**: venue con capacidad configurable (default 150), street (default 300); entrada con códigos de un solo uso generados desde el panel.
- 🎭 **Creador de personaje** + 40 avatares pixel-art (humanoide, animales, variantes de ropa) + editor de avatares.
- 🎵 **DJ con música sincronizada**: subí módulos tracker (`.mod` / `.xm`) y todos los presentes escuchan lo mismo, con "radio en vivo".
- 🛠️ **Editores web**: layout de sala, pool de objetos (con **brillo por objeto**: color + 4 sliders de intensidad), códigos de ingreso y avatares. Todo persiste en JSON.
- 🎨 **Objetos pro**: orden Z + capa frontal, PNG chico con alfa, columna de 32 colores rápidos estilo paint y botón ⬇ **Backup** (todos los `.json` en un `.zip` fechado); tap-to-sit desde cualquier lado.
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

## ⚙️ Variables de entorno

Ver `.env.example` (copialo a `.env` o exportá en el proceso).

| Variable | Default | Para qué |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Escucha HTTP + WebSocket (`/ws`). |
| `STORAGE_DIR` | `./data` | Todo el estado (salas, pool, config, códigos, sesiones, muro). En Docker: `/data`. |
| `UPLOAD_DIR` | `client/assets/uploads` | Audios del DJ. En producción conviene apuntarlo dentro del volumen (ej. `/data/uploads`). |
| `ADMIN_TOKEN` | *(vacío)* | **Obligatorio para administrar.** Sin token, `/admin/*` responde 401 (la fiesta pública sigue andando). Generar con `openssl rand -hex 32`. |
| `HARD_MAX_VENUE` / `HARD_MAX_STREET` | `150` / `300` | Techo duro de cada sala (el panel no puede superarlo). |
| `CORS_ORIGINS` | *(no emitir CORS)* | Solo si el cliente vive en otro dominio (CSV de orígenes exactos). `*` no se recomienda en público. |
| `RESTART_NOTICE_MS` | `5000` | Aviso con cuenta regresiva antes de cerrar sockets (código 1012); los clientes reconectan solos. |

## 🛠️ Paneles

Todos los `/admin/*` (y lo que muta estado) piden `Authorization: Bearer $ADMIN_TOKEN`.

| Ruta | Qué es |
|---|---|
| `/` | La fiesta: creador de personaje, calle, salón, DJ, chat. |
| `/config.html` | Config general + **códigos de ingreso** (crear lotes, exportar `.txt`). |
| `/editor.html` | Editor de layout de salas (tiles, decoración, spawns). |
| `/objetos.html` | Pool de objetos (sprites, interacciones, **brillo**, pared LED). |
| `/avatar-editor.html` | Editor de avatares/personajes. |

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

## 🧪 Tests

```sh
cd server && npm test        # humo base (smoke-stage1)
node tools/smoke-stage9.js   # humos por sistema (sin navegador)
node tools/e2e-stage11.mjs   # e2e con navegador (requiere playwright + browsers)
```

Los e2e usan `playwright-core` (devDependency raíz) y levantan su propio servidor
en un `STORAGE_DIR` temporal: no tocan tus datos. Si algún e2e falla por el
navegador headless, instalá chromium (`npx playwright install chromium`) o
apuntá `CHROME_EXE` a un Chrome completo. `tools/loadtest-stage10.mjs` levanta
150 bots contra localhost para medir p95 (solo desarrollo).

---

## ☁️ Deploy

Cualquier host con Node 20 + disco persistente sirve: el único requisito es montar
un volumen en `STORAGE_DIR` (y, recomendado, `UPLOAD_DIR` adentro del mismo volumen).
Delante conviene un proxy con TLS (Caddy, nginx, o el del proveedor) que reenvíe
HTTP + WebSocket al puerto 3000. El `Dockerfile` es abstracto a propósito: no lleva
credenciales ni integración con ningún proveedor.

### Split cliente (CDN + API/WS separados)

Si servís `client/` desde otro dominio (Vercel, Netlify, CDN), definí
`window.VPP_ENV = { API_BASE, WS_URL }` en el cliente **antes** de que cargue el
resto, y seteá `CORS_ORIGINS` en el servidor con los orígenes exactos.
Los paneles `/admin` conviene usarlos sobre el host realtime directo.

---

## 🔐 Seguridad

- **Sin credenciales por defecto**: sin `ADMIN_TOKEN` no hay administración posible (401).
- **Rate limits** por conexión y por acción (movimiento, burbujas, chat, pared, canjes).
- **Códigos de un solo uso**, sesiones con gracia de reconexión (30 s) y TTL (12 h).
- **Nunca** publiques tu `STORAGE_DIR` ni tu `.env`: contienen códigos, sesiones y muro.
- Serví siempre detrás de TLS en producción (el WS lleva tokens de sesión).

## 📝 Notas de este export público

- Los **juegos HTML de ejemplo** fueron removidos: la funcionalidad arcade está intacta
  (cualquier objeto con interacción `arcade` abre la URL que configures en el editor),
  pero no trae contenido de muestra.
- Este README reemplaza la documentación interna de desarrollo del repo original.

## 📄 Licencia

El `package.json` declara licencia **MIT**. Antes de publicar, agregá un archivo
`LICENSE` con el texto MIT y tu nombre como titular.
