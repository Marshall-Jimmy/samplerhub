import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import electron from 'vite-plugin-electron/simple'
import react from '@vitejs/plugin-react'

const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string }

// https://vitejs.dev/config/
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  worker: {
    format: 'iife',
  },
  plugins: [
    {
      // 开发模式 Vite/React Refresh 需要内联脚本；生产构建移除 'unsafe-inline'，
      // 与 index.html 的 CSP 配合让模组原生 ESM（blob:）可用但禁止内联脚本注入。
      name: 'strict-prod-csp',
      transformIndexHtml(html, ctx) {
        if (ctx.server) return html;
        return html.replace("script-src 'self' blob: 'unsafe-inline';", "script-src 'self' blob:;");
      },
    },
    react(),
    electron({
      main: {
        // Shortcut of `build.lib.entry`
        entry: 'electron/main/index.ts',
        vite: {
          build: {
            emptyOutDir: true,
            rollupOptions: {
              // Keep Node/Electron-only packages out of the main bundle:
              // bundling electron-log resolves its `browser` (renderer) entry
              // and crashes startup (`log.transports.file` is undefined).
              // chokidar is only lazily imported as the Linux watcher fallback;
              // keep it external so Rollup never follows its optional `fsevents`
              // dependency (native .node present only on macOS, which broke the
              // macOS release build).
              // @huggingface/transformers is loaded from node_modules at runtime
              // (externalizing it avoids emitting a 61 MB bundled chunk into dist-electron/).
              external: [
                'better-sqlite3',
                /^essentia\.js($|\/)/,
                'electron-log',
                'electron-updater',
                'chokidar',
                /^@huggingface\/transformers($|\/)/,
              ],
            },
          },
        },
      },
      preload: {
        input: path.join(__dirname, 'electron/preload/index.ts'),
        vite: {
          build: {
            emptyOutDir: false,
          },
        },
      },
      // Polyfill Electron and Node.js API for Renderer process
      renderer: process.env.NODE_ENV === 'test'
        ? undefined
        : {},
    }),
  ],
  // Pre-bundle barrel-heavy packages in dev so Vite does NOT transform thousands
  // of individual @ant-design/icons / antd ESM files on first load.
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react-dom/client',
      'antd',
      '@ant-design/icons',
      'framer-motion',
      'gsap',
      'zustand',
      '@tanstack/react-query',
      'howler',
      'sonner',
      'i18next',
      'react-i18next',
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, './shared'),
      '@main': path.resolve(__dirname, './electron/main'),
      '@preload': path.resolve(__dirname, './electron/preload'),
    },
  },
  build: {
    rollupOptions: {
      // Keep Node/Electron-only packages out of the bundle.
      external: ['better-sqlite3', /^essentia\.js($|\/)/, 'electron-log', 'electron-updater'],
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) return 'react-vendor'
          if (id.includes('framer-motion') || id.includes('gsap') || id.includes('popmotion') || id.includes('motion-dom')) return 'motion-vendor'
          return undefined
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
})
