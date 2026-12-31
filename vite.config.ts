import { defineConfig } from 'vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import path, { resolve } from 'path'
import { visualizer } from 'rollup-plugin-visualizer'
import packageJson from './package.json'

const host = process.env.TAURI_DEV_HOST

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  plugins: [
    react(),
    babel({
      presets: [reactCompilerPreset()],
    }),
    tailwindcss(),
    // M6 perf: bundle-size analyser. Gated on `BUNDLE_ANALYZE=1`
    // so a normal `vite build` doesn't pay the cost (the
    // analyser walks the module graph and writes a ~1MB JSON
    // blob to `dist/stats.json` + a treemap HTML). The CI job
    // sets the flag once per release to capture the snapshot
    // and assert no chunk blows the budget documented in the
    // perf card.
    ...(process.env.BUNDLE_ANALYZE === '1'
      ? [
          visualizer({
            filename: 'dist/stats.json',
            gzipSize: true,
            brotliSize: true,
            template: 'raw-data',
          }),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    chunkSizeWarningLimit: 600, // Prevent warnings for template's bundled components
    rolldownOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        'quick-pane': resolve(__dirname, 'quick-pane.html'),
      },
      // tauri-specta always emits `export const tauriEvents = { x:
      // makeEvent("tauri://…"), … }` into src/lib/bindings.ts, with no
      // builder switch to turn it off. The unused object is dropped, but
      // rolldown cannot prove `makeEvent` side-effect free, so the 16
      // calls (and the function) stay in the bundle. `makeEvent` only
      // builds closures, so declaring it pure lets them go.
      treeshake: {
        manualPureFunctions: ['makeEvent'],
      },
    },
  },
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell vite to ignore watching `src-tauri`
      ignored: ['**/src-tauri/**'],
    },
  },
}))
