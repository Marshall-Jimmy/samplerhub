/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

interface Window {
  // expose in the `electron/preload/index.ts`
  electronAPI: {
    invoke: (channel: string, ...args: any[]) => Promise<any>
    on: (channel: string, listener: (...args: any[]) => void) => () => void
    off: (channel: string, listener?: (...args: any[]) => void) => void
    send: (channel: string, ...args: any[]) => void
    getPathForFile: (file: File) => string
    minimize: () => void
    maximize: () => void
    close: () => void
    createPadWindow: () => Promise<{ success: boolean; data?: boolean; error?: string }>
    createSequencerWindow: () => Promise<{ success: boolean; data?: boolean; error?: string }>
    setAlwaysOnTop: (flag: boolean) => Promise<{ success: boolean; data?: boolean; error?: string }>
    setZoomFactor: (factor: number) => Promise<number>
    onMaximizeChange: (callback: (isMaximized: boolean) => void) => () => void
    removeMaximizeListener: () => void
  }
}
