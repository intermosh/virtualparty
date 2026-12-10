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
