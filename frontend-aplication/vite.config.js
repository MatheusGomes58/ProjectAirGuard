import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SLIDES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'src/data/strings/slides');
const SLIDE_LOCALES = new Set(['pt', 'en', 'es']);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// Só em `vite dev`: POST /__slides/save/:locale grava src/data/strings/slides/:locale.json.
// Aceita apenas pt|en|es, apenas um array de objetos com "layout", e apenas pedidos locais.
function slidesSavePlugin() {
  return {
    name: 'slides-save',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__slides/save', (req, res) => {
        const reply = (code, body) => {
          res.statusCode = code;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(body));
        };
        if (req.method !== 'POST') return reply(405, { error: 'Método não permitido' });
        if (!LOOPBACK.has(req.socket.remoteAddress)) return reply(403, { error: 'Apenas localhost' });

        const locale = req.url.replace(/^\//, '').split('?')[0];
        if (!SLIDE_LOCALES.has(locale)) return reply(400, { error: 'Idioma inválido' });

        let raw = '';
        let size = 0;
        req.on('data', (chunk) => {
          size += chunk.length;
          if (size > 2 * 1024 * 1024) { reply(413, { error: 'Arquivo grande demais' }); req.destroy(); return; }
          raw += chunk;
        });
        req.on('end', () => {
          try {
            const data = JSON.parse(raw);
            const valid = Array.isArray(data) && data.length > 0
              && data.every((s) => s && typeof s === 'object' && !Array.isArray(s) && typeof s.layout === 'string');
            if (!valid) return reply(400, { error: 'Esperado array de slides com "layout"' });
            fs.writeFileSync(path.join(SLIDES_DIR, `${locale}.json`), JSON.stringify(data, null, 2) + '\n', 'utf8');
            reply(200, { ok: true, count: data.length });
          } catch (err) {
            reply(400, { error: `JSON inválido: ${err.message}` });
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    slidesSavePlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['logo.png', 'logo192.png', 'logo512.png'],
      manifest: {
        name: 'AirGuard',
        short_name: 'AirGuard',
        description: 'Monitoramento inteligente de ambientes',
        theme_color: '#00C853',
        background_color: '#0a0f0d',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          {
            src: 'logo.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        // Increase maximum file size to cache to allow large image assets to be precached
        // (default 2 MiB). Set to 10 MiB here; adjust as needed for production.
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }
            }
          },
          {
            urlPattern: /^https:\/\/firestore\.googleapis\.com\/.*/i,
            handler: 'NetworkFirst',
            options: { cacheName: 'firebase-cache' }
          }
        ]
      }
    })
  ],
  resolve: {
    alias: { '@': '/src' }
  },
  server: {
    port: 5173,
    host: true
  }
});
