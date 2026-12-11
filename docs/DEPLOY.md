# Ciberdelia — Guía de despliegue (etapa 10)

> Estado: **lista para desplegar, a la espera de un proveedor y credenciales.**
> El alcance acordado para la etapa 10 fue preparar un deploy **abstracto y ejecutable de un comando**
> (Docker / cualquier host Node + disco persistente), sin integrar un proveedor concreto ni correr
> `deploy` contra producción. Cuando elijan proveedor, solo faltan: dominio + TLS, secretos y este
> checklist aplicado contra el destino real.

Arquitectura en una línea: **un (1) proceso Node** sirve estáticos + API HTTP + WebSocket (`/ws`),
con Storage en disco (`STORAGE_DIR`). No hay base de datos externa ni dependencias de runtime más
allá de `ws` y `lamejs`.

---

## 1) Requisitos

| Requisito | Detalle |
|---|---|
| Runtime | Node.js **20+** (o Docker) |
| Disco | **persistente** para `STORAGE_DIR` (sesiones, códigos, config, pool, salas, uploads). En Docker: volumen `/data` |
| Instancias | **1 sola**. El estado en memoria (sesiones, presencia, rate limits, reconexiones) y el file-storage asumen un proceso único. Escalar horizontalmente requiere rediseño (sticky sessions + storage compartido) — ver Limitaciones. |
| TLS | Recomendado terminarlo en un reverse proxy (nginx/Caddy/Traefik) con `Upgrade`/`Connection` para `/ws` (ver §6) |
| Proceso | `SIGTERM`/`SIGINT` manejados: avisa a los clientes (`server.restarting`), espera `RESTART_NOTICE_MS`, cierra sockets con código **1012**. Los clientes muestran una luz naranja titilando (sin texto) y reconectan solos. |

---

## 2) Variables de entorno

Ver `.env.example` (copiado abajo por conveniencia):

| Variable | Default | Qué hace |
|---|---|---|
| `PORT` | `3000` | Puerto HTTP/WS |
| `HOST` | `0.0.0.0` | Interfaz de escucha |
| `STORAGE_DIR` | `./data` | Carpeta de Storage. **Persistir entre deploys/rollbacks** |
| `UPLOAD_DIR` | `<CLIENT_DIR>/assets/uploads` | Destino de los MP3 que suben los DJs (`POST /upload`). **En Fly: `/data/uploads`** (volumen) — si no, los archivos y el manifiesto se pierden en cada deploy |
| `UPLOADS_MANIFEST` | `$UPLOAD_DIR/uploads.json` | Ubicación del manifiesto de pistas subidas (raramente hace falta cambiarlo) |
| `STORAGE` | `file` | Backend de Storage (único soportado) |
| `CLIENT_DIR` | `<repo>/client` | Override de la raíz estática (poco común) |
| `ADMIN_TOKEN` | — | Token de `/admin/*`. **Sin token → 503**, la app pública funciona igual |
| `CORS_ORIGINS` | — (nada) | CSV de orígenes con permiso cross-origin (API + WS). Sin la variable no se emite `Access-Control-*`. `*` = todos (no recomendado) |
| `RESTART_NOTICE_MS` | `5000` | Aviso previo al cierre (1000–30000 ms) |
| `HARD_MAX_VENUE` / `HARD_MAX_STREET` | `150` / `300` | Topes server-side de capacidad |

`client/env.js` (del lado del cliente, no del servidor) define `window.VPP_ENV` y `window.vppApi()`:

```html
<script>
  window.VPP_ENV = {
    API_BASE: 'https://api.midominio.com',   // origen del servidor (sin barra final)
    WS_URL:   'wss://api.midominio.com/ws',  // WebSocket
  };
</script>
<script src="/env.js"></script>   <!-- o este archivo como /env.js del CDN -->
```

Sin `window.VPP_ENV`, el cliente usa **misma origen** (`/api/...`, `ws(s)://<host>/ws`) — funciona
sin tocar nada cuando servidor y cliente salen del mismo proceso.

---

## 3) Despliegue local (desarrollo)

```bash
cd server
npm ci
cp ../.env.example ../.env    # opcional; exportar ADMIN_TOKEN al menos para probar /admin
npm start                     # o: npm run dev  (node --watch)
```

Abrir `http://localhost:3000`. La primera vez hace **seed automático** de Storage (salas + pool
desde `client/assets/rooms/*.json`). El seed **nunca pisa** Storage existente.

---

## 4) Despliegue con Docker

Build y run:

```bash
docker build -t ciberdelia .
docker run -d --name vpp -p 3000:3000 \
  -e ADMIN_TOKEN="$(openssl rand -hex 32)" \
  -v vpp-data:/data \
  --restart unless-stopped \
  ciberdelia
curl -fsS http://127.0.0.1:3000/healthz
```

- Imagen `node:20-alpine`, sin paso de build del cliente (ES modules nativos + CSS propio).
- Usuario no-root (`vpp`), `HEALTHCHECK` contra `/healthz`, datos fuera de la imagen (`/data`).
- Dependencias pinneadas por `server/package-lock.json` (`npm ci --omit=dev`).
- `.dockerignore` excluye `data/`, `tools/`, `docs/`, `node_modules/`, `.env*`.
- Primera vez: `/data` vacío → seed automático. Para migrar datos: copiar el contenido de un
  `STORAGE_DIR` viejo al volumen antes del primer arranque.

(Si el entorno usa registry, etiquetar `ciberdelia:<sha>` y mantener `:latest` solo apuntando
a la versión **verificada** — ver §7 rollback.)

---

## 5) Split cliente CDN/Vercel + API/WS (opcional)

Cuando el cliente estático viva en otro dominio (p. ej. `fiesta.vercel.app`) y la API/WS en otro
host (p. ej. un VPS o `ciberdelia.midominio.com`):

1. **Servidor** con `CORS_ORIGINS=https://fiesta.vercel.app,https://www.fiesta.com`
   (los `OPTIONS` de preflight también pasan sin auth).
2. **Cliente**: antes del bundle, definir
   `window.VPP_ENV = { API_BASE: 'https://api.midominio.com', WS_URL: 'wss://api.midominio.com/ws' }`.
   Todas las llamadas usan `vppApi()`; el WebSocket usa `WS_URL`.
3. Servir `client/` desde el CDN/Vercel como sitio estático (la app maneja HTTPS/WSS del lado
   del proxy/plataforma; el HTML no asume protocolos).
4. Verificar en la consola del browser que no hay errores de CORS y que el WS queda `101 (Switching Protocols)`.

Sin el paso 1, el navegador bloquea `fetch`/WS desde ese origen aunque el servidor responda 200.

---

## 6) Reverse proxy con TLS (ejemplo nginx)

```nginx
server {
  listen 443 ssl;
  server_name ciberdelia.midominio.com;
  # ssl_certificate / ssl_certificate_key  ← según tu proveedor (Let's Encrypt/etc.)

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;   # WebSocket
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 3600s;                 # WS de larga vida
  }
}
```

(Con Caddy: `reverse_proxy 127.0.0.1:3000` — maneja Upgrade solo.)

Health endpoints: `/healthz` → `{ ok, uptimeSec, connections, rssMb }` — usarlo como
**liveness/readiness** del orquestador y como chequeo mínimo post-deploy.

---

## 7) Runbook de rollback

El sitio es **un solo artefacto** (la imagen/árbol de código) + **un volumen de estado**
(`STORAGE_DIR`). No hay migraciones destructivas: revertir es volver al artefacto anterior, no tocar datos.

**Antes de desplegar (pre-flight)**
1. Copia/backup: `cp -a /ruta/STORAGE_DIR backup-$(date +%Y%m%d-%H%M)/` (o snapshot del volumen).
2. Etiquetar la versión saliente: `docker tag ciberdelia:a1b2c3 ciberdelia:last-good`.

**Rollback**
1. `docker stop vpp` — el servidor avisa a los clientes (`server.restarting`), espera
   `RESTART_NOTICE_MS`, cierra sockets con **1012**. Los clientes muestran la regresiva y
   **reconectan solos**; no hace falta "drain" manual. (`docker stop` manda SIGTERM; con timeout
   largo — p. ej. `--stop-timeout 30` — el aviso completo ocurre sin cortes.)
2. Levantar la versión anterior **con el mismo `/data`**:
   `docker run -d --name vpp -p 3000:3000 -e ADMIN_TOKEN=… -v vpp-data:/data ciberdelia:last-good`
3. Verificar (ver §8). Storage no se migra en rollbacks "de rutina": el layout de archivos es
   compatible dentro del mismo formato de Storage; el seed nunca pisa datos existentes.
4. Si el problema fue del **estado** (config corrupta, etc.), restaurar el backup paso 1 con el
   servidor parado y volver a levantar.
5. Comunicación: el aviso de reinicio ya avisa a los usuarios conectados; para mantenimiento mayor,
   comunicá el horario como con un evento real.

**Cuándo NO alcanza con cambiar la versión**: si el release nuevo escribió un formato de Storage
incompatible (no lo hubo hasta hoy). En ese caso: parar, restaurar backup, recién después levantar
la versión anterior.

---

## 8) Checklist post-deploy (5 minutos)

```bash
BASE=https://ciberdelia.midominio.com           # o http://127.0.0.1:3000
curl -fsS $BASE/healthz                            # 200 { ok:true, rssMb, connections }
curl -s -o /dev/null -w '%{http_code}\n' $BASE/    # 200 (HTML del cliente)
wscat -c "wss://ciberdelia.midominio.com/ws"     # o usar el smoke
node tools/smoke-stage10.js                        # suite de endurecimiento (aislada, no toca prod)
node tools/loadtest-stage10.mjs --bots=150 --duration=60 \
  --url=wss://ciberdelia.midominio.com/ws --http=https://ciberdelia.midominio.com \
  --admin-token="$ADMIN_TOKEN"                     # reusar códigos de prueba y borrarlos después
```

- [ ] `/healthz` 200 y `rssMb` razonable
- [ ] Sin errores en consola del navegador (CSP/CORS limpios)
- [ ] `/admin/*` responde 401/403 sin token y 503 si `ADMIN_TOKEN` está vacío (esperado)
- [ ] Reinicio controlado: `docker restart vpp` → en el navegador aparece la regresiva y al volver
      el cliente reconecta solo (verificado end-to-end por `tools/e2e-stage10.mjs`)

---

## 9) SRI (Subresource Integrity)

Fuentes externas del cliente: **una sola**, `https://www.youtube.com/iframe_api` (cargada
dinámicamente por `screen.js`). YouTube no publica un hash estable para ese archivo — **SRI no es
aplicable**; la mitigación es el permiso acotado por CSP: `script-src 'self' 'unsafe-inline'
https://www.youtube.com` (nada más). El resto de la app no usa CDNs, fuentes ni estilos externos
(`default-src 'self'`). Si más adelante se agrega cualquier `<script src=https://cdn…>`, debe ir
con `integrity` + pin por versión o eliminarse de producción.

---

## 10) CSP en una línea

`default-src 'self'` · `script-src 'self' 'unsafe-inline' https://www.youtube.com` ·
`style-src 'self' 'unsafe-inline'` · `img-src 'self' data: https:` · `connect-src 'self' ws: wss:` ·
`frame-src https://www.youtube.com https://www.youtube-nocookie.com` · `object-src 'none'` ·
`base-uri 'self'` · `form-action 'self'`.

(CSP **básica** por decisión de alcance de la etapa; endurecer a remover `'unsafe-inline'` exige
mover los handlers/estilos inline a archivos — no lo hace este release.)

---

## 11) Limitaciones conocidas

- **Un proceso** (sin HA): el WS, la presencia, los rate limits y la sesión viven en memoria del
  proceso. Caída = todos reconectan (manejado por la regresiva + retry) y se re-hidratan desde
  Storage.
- **Storage file-based**: sin transacciones multi-writer; ok para un nodo, no para réplicas.
- **`/admin`** no tiene 2FA: proteger el token como una contraseña root; rotarlo si se filtra.
- **CSP básica** (§10): falta quitar `'unsafe-inline'`.
- **Decodificación de audio**: la transcodificación a mp3 (lamejs) corre en el proceso mismo;
  picos de subida concurrentes compiten con el WS (aceptable para la escala del evento).

## 11·bis) Fly.io (todo en uno) — lo elegido tras la etapa 10

Ver **[FLY.md](FLY.md)**: `fly.toml` ya está en el repo (gru, `min_machines_running=1`,
`/healthz` check, volumen `/data`). Vercel queda sin usar por decisión explícita.
El despliegue en sí lo ejecuta quien tenga el token de Fly (el agente no tiene
`flyctl`/credenciales en el sandbox); los pasos son los de FLY.md y duran ~5 minutos.

## 12) Pendiente real (fuera de la etapa 10)

- [x] ~~Elegir proveedor~~ → **Fly.io** (todo en uno, 2026-11-28 — ver FLY.md). Dominio en uso:
      `ciberdelia.fly.dev` (TLS gestionado por Fly). Dominio propio: opcional
      (`fly certs add fiesta.midominio.com` + DNS).
- [x] ~~Secrets management~~ → secret `ADMIN_TOKEN` en Fly (no en el repo ni en la imagen).
- [ ] (Opcional) Dominio propio + Redis/DB externa y sharding de salas para multi-nodo.
- [ ] CSP estricta sin `'unsafe-inline'`.
- [ ] Correr el loadtest contra producción si el evento lo pide (`FLY.md` §Verificación; crea 150 códigos de prueba).
