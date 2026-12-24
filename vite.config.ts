import { defineConfig } from 'vite'
import path from 'node:path'
import electron from 'vite-plugin-electron/simple'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    electron({
      main: {
        // Shortcut of `build.lib.entry`
        entry: 'electron/main/index.ts',
        vite: {
          build: {
            rollupOptions: {
              // Keep Node/Electron-only packages out of the main bundle:
              // bundling electron-log resolves its `browser` (renderer) entry
              // and crashes startup (`log.transports.file` is undefined).
              external: ['better-sqlite3', 'essentia.js', 'electron-log', 'electron-updater'],
            },
          },
        },
      },
      preload: {
        input: path.join(__dirname, 'electron/preload/index.ts'),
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
      external: ['better-sqlite3', 'essentia.js', 'electron-log', 'electron-updater'],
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
