import { logger } from './services/logger';
import { app, BrowserWindow, dialog, nativeImage, Tray, Menu, ipcMain, protocol, net } from 'electron'

// 必须在 app ready 之前注册自定义协议，否则渲染进程无法识别
protocol.registerSchemesAsPrivileged([
  { scheme: 'local-audio', privileges: { secure: true, standard: true, supportFetchAPI: true } },
  { scheme: 'online-preview', privileges: { secure: true, standard: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import log from 'electron-log'

// 进程级异常兜底（全应用仅此一处注册）：
// - 在 app ready 之前也能安全落盘到 userData/startup-error.log；
// - 只记录、不弹窗也不强制退出，避免后台 IPC/定时器里的单次非致命异常直接杀掉应用；
// - 绝不再注册第二个 uncaughtException 处理器（旧实现底部还有一处会弹框并 1s 后 app.quit()，
//   与这里的处理叠加后每个未捕获异常都会走「双写日志 + 弹框 + 退出」）。
let startupLogPath: string | null = null
function getStartupLogPath(): string {
  if (!startupLogPath) {
    startupLogPath = path.join(app.getPath('userData'), 'startup-error.log')
  }
  return startupLogPath
}
function appendStartupError(kind: string, detail: string): void {
  try {
    fs.appendFileSync(getStartupLogPath(), `[${new Date().toISOString()}] ${kind}: ${detail}\n\n`)
  } catch { /* 磁盘不可写时静默降级，绝不在异常处理里再抛异常 */ }
}
process.on('uncaughtException', (err) => {
  try {
    const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
    appendStartupError('UNCAUGHT', detail)
  } catch { /* 异常处理器自身绝不抛出 */ }
})
process.on('unhandledRejection', (reason) => {
  try {
    const detail = reason instanceof Error ? `${reason.message}\n${reason.stack ?? ''}` : String(reason)
    appendStartupError('UNHANDLED', detail)
  } catch { /* 异常处理器自身绝不抛出 */ }
})

// Polyfill __dirname 和 __filename 用于 ESM 环境
// 某些第三方库（如 essentia.js WASM）在 ESM 中引用了这些 CJS 全局变量
import { pathToFileURL } from 'node:url'
const _filename = fileURLToPath(import.meta.url)
const _dirname = path.dirname(_filename)
if (typeof globalThis.__filename === 'undefined') (globalThis as any).__filename = _filename
if (typeof globalThis.__dirname === 'undefined') (globalThis as any).__dirname = _dirname
import { registerIpcHandlers, registerWindowHandlers, setToolWindowsMap, setWindowCreators } from './services/ipcHandlers'
import { startWatchingAllFolders, stopAllWatchers } from './services/fileWatcher'
import { startAutoBackup, stopAutoBackup, getSqlite, closeDatabase } from './services/database'
import { seedUcsTaxonomy } from './services/ucsTaxonomy'
import { initAutoUpdater, stopAutoUpdater } from './services/updater'
import { perfMonitor } from './services/performanceMonitor'
import { initSentry } from './services/sentry'
import { shutdownEssentia } from './services/audioAnalyzer'
import { abortScan, abortMetadataJob, enqueuePendingMetadata } from './services/fileScanner'
import { analysisQueueManager } from './services/analysisQueue'
import { analyzerSidecar } from './services/analyzerSidecar'

// 配置日志
log.transports.file.maxSize = 10 * 1024 * 1024 // 10MB
log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}] [{level}] {text}'
const __dirname = path.dirname(fileURLToPath(import.meta.url))

process.env.APP_ROOT = path.join(__dirname, '..')

// Windows 任务栏分组与图标归属必须与 electron-builder.json 的 appId 一致
app.setAppUserModelId('com.jima.samplerhub')

export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(process.env.APP_ROOT, 'public') : RENDERER_DIST

var win: BrowserWindow | null
var splash: BrowserWindow | null
var tray: Tray | null = null
var isQuitting = false
const windows: BrowserWindow[] = []

// 工具窗口管理
const toolWindows = new Map<string, BrowserWindow>()

function createToolWindow(type: 'pad' | 'sequencer') {
  const windowIcon = loadWindowIcon()
  const title = type === 'pad' ? "Drum Pad - SamplerHub" : "Step Sequencer - SamplerHub"
  const width = type === 'pad' ? 900 : 1240
  const height = type === 'pad' ? 880 : 820

  const toolWin = new BrowserWindow({
    width,
    height,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#F2F2F7',
    icon: windowIcon,
    title,
    webPreferences: {
      preload: path.join(__dirname, 'index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  const url = VITE_DEV_SERVER_URL
    ? `${VITE_DEV_SERVER_URL}?tool=${type}`
    : `file://${path.join(RENDERER_DIST, 'index.html')}?tool=${type}`

  toolWin.loadURL(url)

  toolWin.once('ready-to-show', () => {
    toolWin.show()
    toolWin.focus()
  })

  toolWin.on('maximize', () => { if (!toolWin.isDestroyed()) toolWin.webContents.send('window:maximizeChange', true) })
  toolWin.on('unmaximize', () => { if (!toolWin.isDestroyed()) toolWin.webContents.send('window:maximizeChange', false) })

  toolWin.on('closed', () => {
    toolWindows.delete(type)
  })

  toolWindows.set(type, toolWin)
  return toolWin
}

function createSplash() {
  splash = new BrowserWindow({
    width: 480,
    height: 320,
    transparent: true,
    frame: false,
    resizable: false,
    center: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
  })

  // 读取应用图标为 data URL，嵌入 splash HTML
  let iconDataUrl = ''
  const iconCandidates: string[] = [
    ...getIconCandidates('appIcon_256.png'),
    ...getIconCandidates('icon_256.png'),
    ...getIconCandidates('appIcon.png'),
    ...getIconCandidates('icon.png'),
  ]
  for (const iconPath of iconCandidates) {
    try {
      if (fs.existsSync(iconPath)) {
        const buf = fs.readFileSync(iconPath)
        iconDataUrl = `data:image/png;base64,${buf.toString('base64')}`
        break
      }
    } catch {
      // skip
    }
  }

  splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
          width: 480px;
          height: 320px;
          background: radial-gradient(120% 110% at 50% 12%, #16343D 0%, #0D1F27 52%, #081319 100%);
          border-radius: 18px;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          color: #eef7f8;
          overflow: hidden;
          border: 1px solid rgba(94, 234, 212, 0.16);
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
        }
        .app-icon {
          width: 88px;
          height: 88px;
          border-radius: 20px;
          margin-bottom: 16px;
          object-fit: contain;
          filter: drop-shadow(0 10px 24px rgba(6, 182, 212, 0.28));
        }
        .brand-title {
          font-size: 15px;
          font-weight: 700;
          letter-spacing: -0.01em;
          color: #f0fdfa;
          margin-bottom: 6px;
        }
        .subtitle {
          font-size: 12px;
          color: #8ab4be;
          margin-bottom: 28px;
        }
        .progress-container {
          width: 240px;
          height: 4px;
          background: rgba(255,255,255,0.06);
          border-radius: 2px;
          overflow: hidden;
          margin-bottom: 16px;
        }
        .progress-bar {
          height: 100%;
          width: 0%;
          background: linear-gradient(90deg, #1CC3F2, #5CF5EC);
          border-radius: 2px;
          transition: width 0.3s ease;
        }
        .status {
          font-size: 12px;
          color: #52525b;
        }
      </style>
    </head>
    <body>
      ${iconDataUrl ? `<img class="app-icon" src="${iconDataUrl}" alt="SamplerHub" />` : '<div class="app-icon" style="background:linear-gradient(135deg,#14C8B8,#0A84FF);border-radius:20px;"></div>'}
      <div class="brand-title">Jima's SamplerHub</div>
      <div class="subtitle">Sample Library &amp; MIDI Studio</div>
      <div class="progress-container">
        <div class="progress-bar" id="bar"></div>
      </div>
      <div class="status" id="status">Initializing...</div>
      <script>
        const bar = document.getElementById('bar');
        const status = document.getElementById('status');
        window.electronAPI = { on: () => {} };

        // Simulate progress stages
        const stages = [
          { pct: 15, text: 'Loading database...' },
          { pct: 35, text: 'Scanning libraries...' },
          { pct: 55, text: 'Loading samples...' },
          { pct: 75, text: 'Preparing interface...' },
          { pct: 90, text: 'Almost ready...' },
        ];

        let currentStage = 0;
        function nextStage() {
          if (currentStage < stages.length) {
            bar.style.width = stages[currentStage].pct + '%';
            status.textContent = stages[currentStage].text;
            currentStage++;
            setTimeout(nextStage, 400 + Math.random() * 300);
          }
        }
        nextStage();
      </script>
    </body>
    </html>
  `)}`)

  splash.once('ready-to-show', () => {
    splash?.show()
  })
}

function getIconCandidates(fileName: string): string[] {
  const appRoot = process.env.APP_ROOT || path.join(__dirname, '..')
  if (app.isPackaged) {
    return [
      path.join(process.resourcesPath, fileName),
      path.join(appRoot, 'dist', fileName),
    ]
  }
  return [
    path.join(appRoot, 'build', fileName),
    path.join(appRoot, 'public', fileName),
  ]
}

let cachedWindowIcon: Electron.NativeImage | null = null

function loadWindowIcon(): Electron.NativeImage {
  if (cachedWindowIcon && !cachedWindowIcon.isEmpty()) return cachedWindowIcon
  let windowIcon: Electron.NativeImage = nativeImage.createEmpty()
  try {
    const candidates: string[] = []
    // Windows 原生多尺寸 ICO 在任务栏 / Alt+Tab 下可按 DPI 选取最清晰的帧
    if (process.platform === 'win32') {
      candidates.push(...getIconCandidates('icon.ico'))
    }
    candidates.push(
      ...getIconCandidates('appIcon_256.png'),
      ...getIconCandidates('icon_256.png'),
      ...getIconCandidates('appIcon.png'),
      ...getIconCandidates('icon.png'),
    )

    let loadedPath = ''
    for (const iconPath of candidates) {
      try {
        if (fs.existsSync(iconPath) && fs.statSync(iconPath).size > 500) {
          const icon = nativeImage.createFromPath(iconPath)
          if (!icon.isEmpty()) {
            windowIcon = icon
            loadedPath = iconPath
            break
          }
        }
      } catch {
        // try next candidate
      }
    }

    if (!loadedPath) {
      logger.error('[Icon] No valid icon found. Tried:', candidates)
    } else {
      cachedWindowIcon = windowIcon
      logger.info('[Icon] Loaded from:', loadedPath, 'size:', windowIcon.getSize())
      if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
        try { app.dock.setIcon(windowIcon) } catch {}
      }
    }
  } catch (e) {
    logger.error('[Icon] Failed to load app icon:', e)
  }
  return windowIcon
}

function createWindow() {
  const windowIcon = loadWindowIcon()

  win = new BrowserWindow({
    width: 1400,
    height: 900,
    // Keep the frameless window within the range the responsive layout supports:
    // below ~900px the top chrome and the library column layout start to collide.
    minWidth: 900,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#ECECF1',
    icon: windowIcon,
    title: "Jima's SamplerHub",
    webPreferences: {
      preload: path.join(__dirname, 'index.mjs'),
      // 与工具窗口/新窗口保持一致，显式声明安全边界而不是依赖默认值。
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // 禁用默认的文件拖放行为（防止拖文件时导航到文件路径）
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file://')) {
      e.preventDefault()
    }
  })

  win.webContents.on('did-finish-load', () => {

    // 记录页面加载时间
    perfMonitor.recordMetric('pageLoad', perfMonitor.getStartupTime())

    // 初始化自动更新
    if (app.isPackaged) {
      initAutoUpdater(win!).catch(err => {
        log.error('[Updater] Init failed:', err)
      })
    }

    // 主窗口首屏加载完成立即显示，不等人为延时或 splash 内脚本往返
    if (splash && !splash.isDestroyed()) {
      splash.close()
      splash = null
    }
    if (win && !win.isDestroyed() && !win.isVisible()) win.show()
  })

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'))
  }

  win.on('maximize', () => { if (win && !win.isDestroyed()) win.webContents.send('window:maximizeChange', true) })
  win.on('unmaximize', () => { if (win && !win.isDestroyed()) win.webContents.send('window:maximizeChange', false) })

  // 关闭按钮：发送事件到渲染进程，由前端弹窗处理
  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      if (win && !win.isDestroyed()) {
        win.webContents.send('window:close-requested')
      }
    }
  })
}

export function createNewWindow() {
  const windowIcon = loadWindowIcon()
  const newWin = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#ECECF1',
    icon: windowIcon,
    title: "Jima's SamplerHub",
    webPreferences: {
      preload: path.join(__dirname, 'index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (process.env.VITE_DEV_SERVER_URL) {
    newWin.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    newWin.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  newWin.once('ready-to-show', () => newWin.show())
  windows.push(newWin)

  newWin.on('closed', () => {
    const idx = windows.indexOf(newWin)
    if (idx > -1) windows.splice(idx, 1)
  })

  return newWin
}

function createTray() {
  // 加载托盘专用图标（tray.ico 含 16/20/24/32 原生帧，Windows 下按系统 DPI 自动选帧，不模糊）
  const trayCandidates: string[] = []
  if (process.platform === 'win32') trayCandidates.push(...getIconCandidates('tray.ico'))
  trayCandidates.push(...getIconCandidates('tray-32.png'), ...getIconCandidates('appIcon_256.png'))

  let trayIcon = nativeImage.createEmpty()
  for (const iconPath of trayCandidates) {
    try {
      if (fs.existsSync(iconPath)) {
        let img = nativeImage.createFromPath(iconPath)
        if (!img.isEmpty()) {
          if (iconPath.endsWith('.png') && process.platform === 'win32') {
            img = img.resize({ width: 16, height: 16, quality: 'best' })
          }
          trayIcon = img
          break
        }
      }
    } catch {
      // skip
    }
  }

  if (trayIcon.isEmpty()) {
    log.warn('[Tray] No valid icon found, using empty icon')
  }

  tray = new Tray(trayIcon)
  tray.setToolTip("Jima's SamplerHub")

  // 右键菜单
  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => {
        if (win) {
          win.show()
          win.focus()
        }
      },
    },
    {
      label: '新建窗口',
      click: () => {
        createNewWindow()
      },
    },
    {
      label: '播放/暂停',
      click: () => {
        if (win && !win.isDestroyed()) {
          win.webContents.send('tray:toggle-play')
        }
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true
        stopAllWatchers()
        stopAutoBackup()
        stopAutoUpdater()
        app.quit()
      },
    },
  ])

  tray.setContextMenu(contextMenu)

  // 点击托盘图标恢复主窗口
  tray.on('click', () => {
    if (win) {
      win.show()
      win.focus()
    }
  })
}

// local-audio 协议白名单根目录缓存（TTL 5s）
let allowedAudioRootsCache: { roots: string[]; expiresAt: number } | null = null
async function getAllowedAudioRoots(): Promise<string[]> {
  const now = Date.now()
  if (allowedAudioRootsCache && allowedAudioRootsCache.expiresAt > now) {
    return allowedAudioRootsCache.roots
  }
  const { getDatabase } = await import('./services/database')
  const db = getDatabase()
  const { watchedFolders } = await import('../../drizzle/schema')
  const folders = db.select().from(watchedFolders).all() as Array<{ path: string }>
  const roots = (await Promise.all(folders.map(async (folder) => {
    try {
      return await fs.promises.realpath(folder.path)
    } catch {
      return null
    }
  }))).filter((root): root is string => root !== null)
  allowedAudioRootsCache = { roots, expiresAt: Date.now() + 5000 }
  return roots
}

app.on('window-all-closed', () => {
  // 不退出应用，保持托盘运行
  // macOS 上默认行为是保持应用活跃
})

// 退出时完整清理资源（无论通过何种方式退出）
app.on('will-quit', () => {
  try { abortScan() } catch {}
  try { abortMetadataJob() } catch {}
  try { analysisQueueManager.shutdown() } catch {}
  try { analyzerSidecar.stopImmediately() } catch {}
  try { stopAllWatchers() } catch {}
  try { stopAutoBackup() } catch {}
  try { stopAutoUpdater() } catch {}
  try { shutdownEssentia() } catch {}
  try { closeDatabase() } catch {}
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

app.whenReady().then(async () => {
  const startTime = Date.now()
  try {
    // 注册自定义协议处理本地音频文件（避免 file:// URL 中 # 等特殊字符的问题）
    // 安全策略：只允许访问用户配置的监控文件夹内的音频文件
    protocol.handle('local-audio', async (request) => {
      // Parse the encoded pathname so Windows drive paths, UNC paths and
      // POSIX absolute paths all retain their platform-specific root.
      let requestedPath: string
      try {
        const parsedUrl = new URL(request.url)
        const decodedPath = decodeURIComponent(parsedUrl.pathname)
        if (process.platform === 'win32') {
          requestedPath = parsedUrl.hostname
            ? `\\\\${parsedUrl.hostname}${decodedPath.replace(/\//g, '\\')}`
            : decodedPath.replace(/^\/([a-zA-Z]:)/, '$1').replace(/\//g, '\\')
        } else {
          requestedPath = decodedPath
        }
      } catch {
        return new Response('Bad request: invalid encoded path', { status: 400 })
      }

      if (!path.isAbsolute(requestedPath)) {
        return new Response('Bad request: an absolute path is required', { status: 400 })
      }

      let realRequestedPath: string
      try {
        realRequestedPath = await fs.promises.realpath(requestedPath)
        if (!(await fs.promises.stat(realRequestedPath)).isFile()) {
          return new Response('Not found', { status: 404 })
        }
      } catch {
        return new Response('Not found', { status: 404 })
      }

      // 白名单目录：每个音频请求都查一次 DB + 对所有监控目录做 realpath 太贵
      // （播放器拖动进度条时会产生大量 Range 请求），缓存 5 秒。
      const realRoots = await getAllowedAudioRoots()
      const isAllowed = realRoots.some((realRoot) => {
        const relative = path.relative(realRoot, realRequestedPath)
        return relative === '' || (
          relative !== '..' &&
          !relative.startsWith(`..${path.sep}`) &&
          !path.isAbsolute(relative)
        )
      })

      if (!isAllowed) {
        logger.warn('[local-audio] Access denied, not in whitelist:', requestedPath)
        return new Response('Forbidden: path not in library whitelist', { status: 403 })
      }

      return net.fetch(pathToFileURL(realRequestedPath).toString())
    })

    // 注册 online-preview 协议（代理在线采样预览音频，绕过 CORS）
    // 必须在 createWindow 之前同步注册，否则渲染进程可能无法识别该协议
    const { registerOnlinePreviewProtocol } = await import('./services/onlineSampleApi')
    registerOnlinePreviewProtocol()

    createSplash()

    // Register every data IPC handler before the renderer is loaded. This
    // removes the intermittent "No handler registered" startup race while the
    // splash remains responsive during a one-time migration.
    const initStart = Date.now()
    await registerIpcHandlers()
    try {
      seedUcsTaxonomy(getSqlite())
    } catch (err) {
      logger.error('[UCS] Seed failed:', err)
    }
    perfMonitor.recordMetric('databaseInit', Date.now() - initStart)

    createWindow()
    createTray()
    // 注册窗口控制 IPC（包括工具窗口创建）
    setToolWindowsMap(toolWindows)
    setWindowCreators(
      () => createToolWindow('pad'),
      () => createToolWindow('sequencer')
    )
    if (win) {
      registerWindowHandlers(win)
    }

    // 注册窗口控制 IPC（最小化到托盘 / 强制退出）
    ipcMain.on('window:minimize-to-tray', () => {
      if (win && !win.isDestroyed()) {
        win.hide()
      }
    })
    ipcMain.on('window:force-quit', () => {
      isQuitting = true
      app.quit()
    })
    startAutoBackup()

    // Native recursive watchers use 1 OS handle per root with zero initial scan,
    // so starting them 3s after launch is cheap and responsive.
    setTimeout(() => {
      startWatchingAllFolders().catch(err => {
        logger.warn('[Watcher] Failed to start file watchers:', err)
      })
    }, 3000)
    // essentia.js WASM is initialized lazily only if the Rust engine is missing.

    // Backfill legacy rows that never received metadata (duration=0/sample_rate=0
    // from the old multi-hour pipeline) via the Rust streaming analyzer, AFTER
    // first paint and watcher init. Runs at BelowNormal priority and leaves 8 CPU
    // threads free for the UI. Disable via SAMPLERHUB_DISABLE_STARTUP_BACKFILL=1.
    if (process.env.SAMPLERHUB_DISABLE_STARTUP_BACKFILL !== '1') {
      const backfillTimer = setTimeout(() => {
        try {
          const queued = enqueuePendingMetadata()
          if (queued > 0) log.info(`[MetadataJob] Startup backfill queued ${queued} unanalyzed samples`)
        } catch (err) {
          log.warn('[MetadataJob] Startup backfill skipped:', err)
        }
      }, 6000)
      backfillTimer.unref?.()
    }

    // Python sidecar is strictly ON-DEMAND (started only when the user invokes
    // CLAP semantic search / PANNs / AI analysis sessions, which already call
    // analyzerSidecar.start()). Previously every boot spawned `python -c "import
    // torch; ..."` and a sidecar 5s in — competing with UI paint and looping on
    // broken interpreters. Only run full setup at boot if explicitly opted in.
    if (process.env.SAMPLERHUB_AUTO_INSTALL_PYTHON === '1') {
      const pyTimer = setTimeout(() => {
        import('./services/pythonSetup').then(({ runPythonSetup }) =>
          runPythonSetup((msg) => log.info(`[PythonSetup] ${msg}`))
        ).then(result => {
          if (!result.dependenciesInstalled) return
          import('./services/analyzerSidecar').then(({ analyzerSidecar }) => analyzerSidecar.start())
        }).catch(err => log.warn('[PythonSetup] Boot opt-in setup failed:', err))
      }, 8000)
      pyTimer.unref?.()
    }

    perfMonitor.recordMetric('dbWatcherBackupInit', Date.now() - initStart)
    perfMonitor.recordMetric('appStartup', Date.now() - startTime)
    log.info(`[Perf] DB + Watcher + Backup init: ${Date.now() - initStart}ms`)
    log.info(`[Perf] App ready to show: ${Date.now() - startTime}ms`)
  } catch (err) {
    log.error('Failed to initialize app:', err)
    dialog.showErrorBox('Startup Error', (err as Error).message)
    app.quit()
  }
})
