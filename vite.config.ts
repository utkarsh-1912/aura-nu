import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv, type PluginOption, type UserConfig } from 'vite';

/**
 * Vendor groups. Each becomes its own long-cacheable chunk, so an app deploy does not invalidate them and
 * lazy-only libraries (editor, canvas, collab) stay out of the initial download.
 * Order matters: first match wins. Small single-purpose libraries (marked, turndown, prismjs, fflate) are
 * deliberately NOT grouped: grouping them forced import-only code (turndown, fflate) into the workspace's
 * initial download (measured: a combined chunk was 45 kB gzip on the workspace critical path).
 */
const VENDOR_GROUPS: Array<[name: string, test: RegExp]> = [
  ['vendor-react', /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|@remix-run)[\\/]/],
  ['vendor-firebase', /[\\/]node_modules[\\/](@firebase|firebase|idb)[\\/]/],
  ['vendor-editor', /[\\/]node_modules[\\/](@tiptap|prosemirror-[^\\/]+|orderedmap|rope-sequence|w3c-keyname|linkifyjs|markdown-it|mdurl|uc\.micro|punycode\.js|entities|crelt)[\\/]/],
  ['vendor-collab', /[\\/]node_modules[\\/](yjs|y-protocols|y-websocket|y-indexeddb|y-prosemirror|lib0)[\\/]/],
  ['vendor-flow', /[\\/]node_modules[\\/](@xyflow|d3-[^\\/]+|zustand|classcat)[\\/]/],
  ['vendor-motion', /[\\/]node_modules[\\/](motion|framer-motion|motion-dom|motion-utils)[\\/]/],
  ['vendor-icons', /[\\/]node_modules[\\/]lucide-react[\\/]/],
  ['vendor-sentry', /[\\/]node_modules[\\/](@sentry|@sentry-internal)[\\/]/],
];

/** Server-only packages that must never be bundled into the browser build. */
const SERVER_ONLY = ['@google/genai', 'pg', '@electric-sql/pglite', 'express', '@sentry/node', 'ws', 'jose', 'helmet', 'compression'];

function forbidServerOnly(): PluginOption {
  return {
    name: 'aura:forbid-server-only',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer && SERVER_ONLY.some((p) => source === p || source.startsWith(p + '/'))) {
        this.error(`server-only package "${source}" imported into the client bundle from ${importer}`);
      }
      return null;
    },
  };
}

export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const analyze = mode === 'analyze' || process.env.ANALYZE === '1'; // npm run analyze (cross-platform)
  const plugins: PluginOption[] = [react(), tailwindcss(), forbidServerOnly()];
  if (analyze) {
    const { visualizer } = await import('rollup-plugin-visualizer');
    plugins.push(visualizer({ filename: 'dist/stats.html', gzipSize: true, brotliSize: true, template: 'treemap' }) as PluginOption);
    plugins.push(visualizer({ filename: 'dist/stats.json', gzipSize: true, template: 'raw-data' }) as PluginOption);
  }

  const config: UserConfig = {
    plugins,
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    build: {
      // Evergreen browsers only: no down-levelling of async/await, class fields, optional chaining, etc.
      target: 'es2022',
      cssCodeSplit: true,
      cssMinify: true,
      sourcemap: false,
      reportCompressedSize: true,
      // Every evergreen browser supports <link rel="modulepreload">, so skip Vite's polyfill.
      modulePreload: { polyfill: false },
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            for (const [name, test] of VENDOR_GROUPS) if (test.test(id)) return name;
            return undefined; // everything else follows Rollup's default (shared/lazy) chunking
          },
        },
      },
    },
    esbuild: {
      legalComments: 'none',
    },
    server: {
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: env.DISABLE_HMR === 'true' ? null : {
        ignored: ['**/notes-db*.json', '**/folders-db*.json', '**/.aura-data/**', '**/.collab-data/**'],
      },
    },
  };
  return config;
});
