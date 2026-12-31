import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const FRONTEND_DATA_DIR = path.resolve(__dirname, '../frontend/data');

function serveStaticDataPlugin(): Plugin {
  return {
    name: 'cuadria-serve-static-data',
    configureServer(server) {
      server.middlewares.use('/data', (req, res, next) => {
        if (!req.url) {
          next();
          return;
        }
        const cleanUrl = req.url.split('?')[0];
        const decoded = decodeURIComponent(cleanUrl).replace(/^\/+/, '');
        const resolved = path.resolve(FRONTEND_DATA_DIR, decoded);

        if (
          !resolved.startsWith(FRONTEND_DATA_DIR + path.sep) &&
          resolved !== FRONTEND_DATA_DIR
        ) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }

        if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
          next();
          return;
        }

        if (resolved.endsWith('.enc') || resolved.endsWith('.json')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
        }
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(resolved).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    serveStaticDataPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'robots.txt', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
      manifest: {
        id: '/',
        name: 'Cuadria',
        short_name: 'Cuadria',
        description:
          'El referente absoluto para generar tu horario UNAM. Cuadra tu semestre con los mejores profesores, rankeados para ti.',
        lang: 'es-MX',
        theme_color: '#18181b',
        background_color: '#18181b',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui'],
        orientation: 'portrait-primary',
        scope: '/',
        start_url: '/',
        categories: ['education', 'utilities'],
        prefer_related_applications: false,
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: '/favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
        ],
        file_handlers: [
          {
            action: '/',
            accept: {
              'application/x-cuadria': ['.cuadria'],
            },
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['**/data/**'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/data\//],
        runtimeCaching: [
          {
            urlPattern: /^\/data\/.*\.enc$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'cuadria-encrypted-data',
              expiration: { maxEntries: 300, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: /^\/data\/schools\.json$/,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'cuadria-manifest',
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 5, maxAgeSeconds: 60 * 60 * 24 * 7 },
            },
          },
          {
            urlPattern: /^\/data\/.*\/official\.json$/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'cuadria-official-data',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
          {
            urlPattern: /^\/data\/.*quota\.json$/,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'cuadria-live-quota',
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api/dev/unlock': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/api/session/unlock': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/api/profile': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/api/restricted/sem4': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/api/rag/chat': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/api/rag/quota': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/api/rag/feedback': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('react-dom') || id.includes('react-router') || id.includes('/react/')) {
            return 'vendor-react';
          }
          if (id.includes('motion') || id.includes('framer-motion')) {
            return 'vendor-motion';
          }
          if (id.includes('@dnd-kit')) {
            return 'vendor-dnd';
          }
          if (id.includes('lucide-react')) {
            return 'vendor-icons';
          }
          if (id.includes('jspdf') || id.includes('html2canvas') || id.includes('canvg')) {
            return 'vendor-pdf';
          }
          return undefined;
        },
      },
    },
  },
});
