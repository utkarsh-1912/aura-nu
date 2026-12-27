import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv, type PluginOption, type UserConfig } from 'vite';

/*
 * Chunking: Vite 8 (Rolldown) default code splitting. The old manualChunks vendor groups made Rolldown pull
 * shared helpers into vendor chunks, which dragged the editor and collaboration code into the marketing
 * home (310 kB instead of 120 kB gzip). Budgets are enforced by tests/perf/bundleBudget.mjs.
 */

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
