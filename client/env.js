/* Entorno del cliente.
   Local: mismo origen (WS en /ws, API en /api/*).
   Deploy split (cliente en CDN/Vercel + realtime aparte): redefinir window.VPP_ENV
   ANTES de que cargue el resto del bundle:
     <script>window.VPP_ENV = { API_BASE: 'https://api.example.com', WS_URL: 'wss://api.example.com/ws' }</script>
   · API_BASE: base para /api/* y /assets/* (público, lectura). CORS lo habilita el servidor
     por allowlist (env CORS_ORIGINS en el host realtime).
   · WS_URL: endpoint WS absoluto. Si queda vacío se deriva del mismo host.
   · Las páginas /admin (config/editor/objetos) se usan mejor sobre el host realtime directo. */
window.VPP_ENV = window.VPP_ENV || { API_BASE: '', WS_URL: '' };
/* vppApi('/api/config') → 'https://api.example.com/api/config' | '/api/config' (local) */
window.vppApi = function vppApi(path) {
  const base = (window.VPP_ENV && window.VPP_ENV.API_BASE) || '';
  return base + path;
};
