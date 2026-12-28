import { app, ipcMain } from 'electron'
import type {
  ProgressInfo,
  UpdateDownloadedEvent,
  UpdateInfo,
} from 'electron-updater'
import log from 'electron-log'

var cancellationToken: any = null
var CancellationTokenCtor: any = null
var updaterInitialized = false
var isDownloading = false
var checkTimer: ReturnType<typeof setInterval> | null = null
var updaterManualFlag: { get: () => boolean; set: (v: boolean) => void } | null = null

function safeSend(win: Electron.BrowserWindow | null, channel: string, ...args: unknown[]): void {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, ...args)
  }
}

/** 初始化自动更新服务 */
export async function initAutoUpdater(win: Electron.BrowserWindow): Promise<void> {
  if (updaterInitialized) {
    return
  }

  // 仅在打包环境中启用
  if (!app.isPackaged) {
    log.info('[Updater] Auto-update disabled in development mode')
    return
  }

  // 动态导入 electron-updater（兼容 Rollup ESM 包装 CJS 时的 default 嵌套）
  const imported: any = await import('electron-updater')
  const mod = imported?.default && (imported.default.autoUpdater || imported.default.default) ? imported.default : imported
  const autoUpdater = mod?.autoUpdater || imported?.default?.autoUpdater
  const CancellationToken = mod?.CancellationToken || imported?.CancellationToken || imported?.default?.CancellationToken

  if (!autoUpdater) {
    log.warn('[Updater] electron-updater autoUpdater unavailable in this build; auto-update disabled.')
    registerUpdaterIpcHandlers(win, null)
    updaterInitialized = true
    return
  }
  CancellationTokenCtor = CancellationToken || null

  // 只有存在有效更新源配置（app-update.yml）时才启用后台自动检查，避免安装包未内置更新配置时 30 秒后报错
  const fs = await import('node:fs')
  const path = await import('node:path')
  const updateConfigPath = path.join(process.resourcesPath || '', 'app-update.yml')
  const hasUpdateConfig = fs.existsSync(updateConfigPath)
  if (!hasUpdateConfig) {
    log.info('[Updater] app-update.yml not found in resources; online auto-update checks are disabled.')
    registerUpdaterIpcHandlers(win, null)
    updaterInitialized = true
    return
  }

  updaterInitialized = true

  // 配置 autoUpdater
  autoUpdater.autoDownload = false
  autoUpdater.disableWebInstaller = false
  autoUpdater.allowDowngrade = false
  autoUpdater.autoInstallOnAppQuit = true

  let manualCheckInProgress = false

  // 事件监听（全局单次注册，避免与 start-download 重复派发）
  autoUpdater.on('checking-for-update', () => {
    log.info('[Updater] Checking for updates...')
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    manualCheckInProgress = false
    log.info(`[Updater] Update available: v${info.version}`)
    safeSend(win, 'update-can-available', {
      update: true,
      version: app.getVersion(),
      newVersion: info?.version,
    })
  })

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    manualCheckInProgress = false
    log.info('[Updater] No update available')
    safeSend(win, 'update-can-available', {
      update: false,
      version: app.getVersion(),
      newVersion: info?.version,
    })
  })

  autoUpdater.on('download-progress', (info: ProgressInfo) => {
    safeSend(win, 'download-progress', info)
  })

  autoUpdater.on('update-downloaded', (_info: UpdateDownloadedEvent) => {
    isDownloading = false
    cancellationToken = null
    log.info('[Updater] Update downloaded, ready to install')
    safeSend(win, 'update-downloaded')
  })

  autoUpdater.on('error', (err: Error) => {
    const wasDownloading = isDownloading
    isDownloading = false
    cancellationToken = null
    // 后台定时检查失败只记录日志，不打扰用户；仅用户手动检查或下载失败时才推送错误到界面
    log.warn('[Updater] Error:', err.message)
    if (manualCheckInProgress || wasDownloading) {
      manualCheckInProgress = false
      safeSend(win, 'update-error', { message: err.message, error: err.message })
    }
  })

  updaterManualFlag = {
    get: () => manualCheckInProgress,
    set: (v: boolean) => { manualCheckInProgress = v },
  }

  // 注册 IPC 处理程序
  registerUpdaterIpcHandlers(win, autoUpdater)

  // 首次启动延迟 30 秒后检查更新（避免影响启动性能）
  setTimeout(() => {
    checkForUpdates(autoUpdater).catch(err => {
      log.warn('[Updater] Initial check failed:', err)
    })
  }, 30 * 1000)

  // 每小时检查一次更新
  checkTimer = setInterval(() => {
    checkForUpdates(autoUpdater).catch(err => {
      log.warn('[Updater] Scheduled check failed:', err)
    })
  }, 60 * 60 * 1000)
}

/** 停止自动更新定时器 */
export function stopAutoUpdater(): void {
  if (checkTimer) {
    clearInterval(checkTimer)
    checkTimer = null
  }
}

/** 检查更新 */
async function checkForUpdates(autoUpdater: any): Promise<void> {
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    log.error('[Updater] Check failed:', err)
  }
}

/** 注册更新相关的 IPC 处理程序（先移除旧监听防重复注册） */
function registerUpdaterIpcHandlers(win: Electron.BrowserWindow, autoUpdater: any): void {
  for (const ch of ['check-update', 'start-download', 'cancel-download', 'quit-and-install']) {
    ipcMain.removeHandler(ch)
  }
  const friendlyUnavailable = () => {
    const message = app.isPackaged
      ? '当前安装包未配置在线更新源，请前往 GitHub Releases (Marshall-Jimmy/samplerhub) 获取最新版本。'
      : '开发模式下不支持在线更新。'
    return { message, error: message }
  }

  // 手动检查更新
  ipcMain.handle('check-update', async () => {
    if (!app.isPackaged || !autoUpdater) {
      return friendlyUnavailable()
    }
    try {
      updaterManualFlag?.set(true)
      return await autoUpdater.checkForUpdates()
    } catch (error) {
      updaterManualFlag?.set(false)
      const resolvedError = error instanceof Error ? error : new Error('Network error')
      return { message: resolvedError.message, error: resolvedError.message }
    }
  })

  // 开始下载
  ipcMain.handle('start-download', () => {
    if (!autoUpdater) {
      safeSend(win, 'update-error', friendlyUnavailable())
      return
    }
    if (isDownloading) return

    isDownloading = true
    cancellationToken = CancellationTokenCtor ? new CancellationTokenCtor() : undefined
    Promise.resolve(autoUpdater.downloadUpdate(cancellationToken)).catch((err: unknown) => {
      if (!isDownloading) return
      isDownloading = false
      cancellationToken = null
      const message = err instanceof Error ? err.message : String(err)
      log.warn('[Updater] Download failed:', message)
      safeSend(win, 'update-error', { message, error: message })
    })
  })

  // 取消下载
  ipcMain.handle('cancel-download', () => {
    if (cancellationToken) {
      cancellationToken.cancel()
      cancellationToken = null
    }
    isDownloading = false
  })

  // 立即安装并重启
  ipcMain.handle('quit-and-install', () => {
    if (autoUpdater) autoUpdater.quitAndInstall(false, true)
  })
}
