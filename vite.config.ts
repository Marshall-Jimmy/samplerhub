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
        // Shortcut of `build.rollupOptions.input`
        // Preload scripts may contain Web assets, so use the `build.rollupOptions.input` instead `build.lib.entry`
        input: path.join(__dirname, 'electron/preload/index.ts'),
      },
      // Ployfill the Electron and Node.js API for Renderer process
      // If you want use Node.js in Renderer process, the `nodeIntegration` needs to be enabled in the Main process
      // See 👉 https://github.com/electron-vite/vite-plugin-electron-renderer
      renderer: process.env.NODE_ENV === 'test'
        // https://github.com/electron-vite/vite-plugin-electron-renderer/issues/78#issuecomment-2053600808
        ? undefined
        : {},
    }),
  ],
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
      // Keep Node/Electron-only packages out of the bundle: bundling
      // electron-log resolves its `browser` (renderer) entry and crashes the
      // main process at startup (`log.transports.file` is undefined there).
      external: ['better-sqlite3', 'essentia.js', 'electron-log', 'electron-updater'],
    },
    chunkSizeWarningLimit: 500,
  },
})
