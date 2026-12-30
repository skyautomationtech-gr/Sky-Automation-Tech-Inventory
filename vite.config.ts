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

function createLucideDirectImportPlugin() {
  const iconExportMap = new Map<string, string>();
  let initialized = false;

  const ensureLoaded = () => {
    if (initialized) return;
    initialized = true;
    try {
      const esmDir = path.resolve(__dirname, 'node_modules', 'lucide-react', 'dist', 'esm');
      const barrelFile = path.join(esmDir, 'lucide-react.js');
      if (!fs.existsSync(barrelFile)) return;
      const barrel = fs.readFileSync(barrelFile, 'utf8');
      for (const m of barrel.matchAll(/export\s+\{([^}]+)\}\s+from\s+['"](\.\/icons\/[^'"]+)['"]/g)) {
        const target = path.resolve(esmDir, m[2]);
        for (const part of m[1].split(',')) {
          const [orig, alias] = part.trim().split(/\s+as\s+/).map((s) => s.trim());
          if (orig === 'default' && alias) {
            iconExportMap.set(alias, target);
          }
        }
      }
    } catch {
      // Safe fallback: leave barrel imports untouched if lucide-react layout changes
    }
  };

  return {
    name: 'lucide-direct-import',
    apply: 'build' as const,
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      if (id.includes('node_modules') || !code.includes('lucide-react') || !/\.[jt]sx?$/.test(id)) {
        return null;
      }
      ensureLoaded();
      if (iconExportMap.size === 0) return null;

      let changed = false;
      const transformed = code.replace(
        /import\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"];?/g,
        (fullMatch, specifiers: string) => {
          const items = specifiers.split(',').map((s) => s.trim()).filter(Boolean);
          const directImports: string[] = [];
          const leftover: string[] = [];

          for (const rawItem of items) {
            const cleanItem = rawItem.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').trim();
            if (!cleanItem) continue;
            if (cleanItem.startsWith('type ')) {
              leftover.push(cleanItem);
              continue;
            }
            const [orig, alias] = cleanItem.split(/\s+as\s+/).map((s) => s.trim());
            const localName = alias || orig;
            const target = iconExportMap.get(orig);
            if (target) {
              directImports.push(`import ${localName} from ${JSON.stringify(target)};`);
            } else {
              leftover.push(cleanItem);
            }
          }

          if (directImports.length === 0) return fullMatch;
          changed = true;
          if (leftover.length > 0) {
            directImports.push(`import { ${leftover.join(', ')} } from 'lucide-react';`);
          }
          return directImports.join('\n');
        }
      );

      return changed ? { code: transformed, map: null } : null;
    },
  };
}

export default defineConfig(() => {
  const buildVersionInfo = readBuildVersionInfo();
  return {
    define: {
      __APP_VERSION_INFO__: JSON.stringify(buildVersionInfo),
    },
    plugins: [
      createLucideDirectImportPlugin(),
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
      sourcemap: false,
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
