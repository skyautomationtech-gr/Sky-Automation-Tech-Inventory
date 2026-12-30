import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

function readBuildVersionInfo(): { buildId?: string; version?: string; builtAt?: string } {
  try {
    const versionFile = path.resolve(__dirname, 'public', 'version.json');
    if (fs.existsSync(versionFile)) {
      return JSON.parse(fs.readFileSync(versionFile, 'utf8'));
    }
  } catch {
    // Safe fallback if version.json is missing or unreadable in local dev
  }
  return {};
}

export default defineConfig(() => {
  const buildVersionInfo = readBuildVersionInfo();
  return {
    define: {
      __APP_VERSION_INFO__: JSON.stringify(buildVersionInfo),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon.png',
          'assets/aistudio/f7655215-ebc5-41e0-bb3e-58d6744158a3_02df8a9e.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'Stock Mate',
          short_name: 'Stock Mate',
          description: 'Stock Mate — Smart inventory, order, pre-order & financial management platform.',
          theme_color: '#0f172b',
          background_color: '#0f172b',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          categories: ['business', 'productivity', 'utilities'],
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
          ],
        },
        workbox: {
          cacheId: 'sat-erp-shell-v2',
          skipWaiting: false,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api(?:\/|$)/, /^\/__/, /^\/assets\//],
          maximumFileSizeToCacheInBytes: 2 * 1024 * 1024, // 2 MB app-shell cap
          // Precache ONLY the app shell + locally bundled offline Bengali fonts; includeAssets & manifest are added automatically by VitePWA
          globPatterns: [
            'index.html',
            'assets/index-*.{js,css}',
            'assets/vendor-react-*.js',
            'assets/vendor-icons-*.js',
            'assets/bengaliFont-*.js',
            'assets/bengali-*.css',
            'assets/latin-*.css',
            'assets/noto-sans-bengali-*.woff2',
          ],
          globIgnores: [
            '**/vendor-charts-*.js',
            '**/vendor-pdf-*.js',
            '**/vendor-excel-*.js',
            '**/vendor-codes-*.js',
            '**/vendor-motion-*.js',
            '**/vendor-firebase-storage-*.js',
            '**/purify*.js',
            '**/*.map',
          ],
          // Never register runtimeCaching routes for googleapis.com, identitytoolkit, securetoken,
          // firestore, firebasestorage, cloudinary, or imagekit — let the browser hit them directly with zero SW interception.
          runtimeCaching: [
            {
              urlPattern: ({ sameOrigin, url }) =>
                sameOrigin && /^\/assets\/.*\.(?:js|css)$/i.test(url.pathname),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'sat-erp-shell-v2-assets',
                networkTimeoutSeconds: 4,
                expiration: {
                  maxEntries: 80,
                  maxAgeSeconds: 60 * 60 * 24 * 14,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: ({ sameOrigin, url }) =>
                sameOrigin && /\.(?:png|jpg|jpeg|svg|webp|ico|woff2?)$/i.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'sat-erp-shell-v2-static',
                expiration: {
                  maxEntries: 80,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    esbuild: {
      keepNames: true,
    },
    build: {
      chunkSizeWarningLimit: 700,
      reportCompressedSize: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('vite/preload-helper') || id.includes('commonjsHelpers')) {
              return 'vendor-react';
            }
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
              return 'vendor-react';
            }
            if (id.includes('firebase/storage') || id.includes('@firebase/storage')) {
              return 'vendor-firebase-storage';
            }
            if (id.includes('firebase') || id.includes('@firebase')) {
              return 'vendor-firebase';
            }
            if (id.includes('recharts') || id.includes('d3-')) {
              return 'vendor-charts';
            }
            if (id.includes('jspdf') || id.includes('html2canvas') || id.includes('dompurify') || id.includes('canvg')) {
              return 'vendor-pdf';
            }
            if (id.includes('xlsx')) {
              return 'vendor-excel';
            }
            if (id.includes('jsbarcode') || id.includes('qrcode.react')) {
              return 'vendor-codes';
            }
            if (id.includes('motion') || id.includes('framer-motion')) {
              return 'vendor-motion';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
