import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import {
  type ElectronApplication,
  type Page,
  type JSHandle,
  expect,
  test,
  _electron as electron,
} from '@playwright/test'
import type { BrowserWindow } from 'electron'

const root = path.resolve(import.meta.dirname, '..', '..')
let electronApp: ElectronApplication
let page: Page
let xvfbProcess: ChildProcess | undefined
let userDataDir: string | undefined
let sampleDir: string | undefined

/** 启动前清理会干扰 Electron 的环境变量（例如终端里继承的 ELECTRON_RUN_AS_NODE） */
function buildLaunchEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env, NODE_ENV: 'development' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  delete env.VITE_DEV_SERVER_URL
  return env
}

function startXvfbOnLinux(): Promise<void> {
  if (process.platform !== 'linux' || process.env.DISPLAY) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    xvfbProcess = spawn('Xvfb', [':99', '-screen', '0', '1280x720x24', '-ac'], {
      stdio: 'ignore',
      detached: true,
    })

    xvfbProcess.once('error', reject)

    setTimeout(() => {
      process.env.DISPLAY = ':99'
      resolve()
    }, 500)
  })
}

/** 生成最小 16-bit 单声道静音 WAV，供键盘交互 E2E 建立真实采样列表 */
function makeSilentWav(filePath: string, durationSec = 0.2): void {
  const sampleRate = 22050
  const numSamples = Math.floor(sampleRate * durationSec)
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  fs.writeFileSync(filePath, buf)
}

/** 主窗口异步加载完成；启动画面（data: URL）先出现，必须等到真正的 index.html 窗口 */
async function waitForMainWindow(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const main = app.windows().find((p) => {
      try {
        return p.url().includes('index.html')
      } catch {
        return false
      }
    })
    if (main) return main
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  const urls = app.windows().map((p) => p.url())
  throw new Error(`Main window did not appear within 30s. Open windows: ${JSON.stringify(urls)}`)
}

test.beforeAll(async () => {
  test.setTimeout(90000)
  if (!fs.existsSync(path.join(root, 'dist', 'index.html')) || !fs.existsSync(path.join(root, 'dist-electron', 'index.js'))) {
    throw new Error('Built app output not found (dist/ and dist-electron/). Run `pnpm exec vite build` before `pnpm test:e2e`.')
  }
  await startXvfbOnLinux()

  // 隔离用户数据目录：不读写真实曲库、不触发数据库迁移，且可与正在运行的安装版并存
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-e2e-'))

  electronApp = await electron.launch({
    args: ['.', '--no-sandbox', '--lang=zh-CN', `--user-data-dir=${userDataDir}`],
    cwd: root,
    env: buildLaunchEnv(),
  })
  page = await waitForMainWindow(electronApp)

  await page.waitForLoadState('domcontentloaded')
  await expect(page).toHaveTitle("Jima's SamplerHub", { timeout: 20000 })
  await page.waitForFunction(
    () => (document.getElementById('root')?.childElementCount ?? 0) > 0,
    undefined,
    { timeout: 20000 },
  )
  await page.waitForTimeout(1200)

  // 跳过首次引导，避免向导遮罩拦截键盘交互
  await page.evaluate(() => {
    let raw: { state?: Record<string, unknown>; version?: number } | null = null
    try { raw = JSON.parse(localStorage.getItem('samplerhub-settings') || 'null') } catch { raw = null }
    if (raw && raw.state) raw.state.hasCompletedOnboarding = true
    else raw = { state: { hasCompletedOnboarding: true }, version: 1 }
    localStorage.setItem('samplerhub-settings', JSON.stringify(raw))
  })

  // 建立两个真实采样，供列表方向键 + Enter 用例验证播放状态变化
  sampleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplerhub-e2e-samples-'))
  makeSilentWav(path.join(sampleDir, 'e2e-kick.wav'))
  makeSilentWav(path.join(sampleDir, 'e2e-snare.wav'), 0.15)
  const scanRes = await page.evaluate(async (folderPath) => {
    const invoke = (window as unknown as { electronAPI?: { invoke?: (ch: string, data?: unknown) => Promise<unknown> } }).electronAPI?.invoke
    if (!invoke) return { added: false, scanned: false }
    const added = await invoke('folders:add', { path: folderPath })
    const scanned = await invoke('folders:scan', { folderPath })
    return { added, scanned }
  }, sampleDir)
  expect(scanRes).toBeTruthy()
  await page.reload()
  await page.waitForFunction(
    () => (document.getElementById('root')?.childElementCount ?? 0) > 0,
    undefined,
    { timeout: 20000 },
  )
  await expect(page.locator('button[aria-label="播放采样 e2e-kick"]')).toBeVisible({ timeout: 10000 })
})

test.afterAll(async () => {
  try {
    if (page && !page.isClosed()) {
      fs.mkdirSync(path.join(root, 'test-results'), { recursive: true })
      await page.screenshot({ path: path.join(root, 'test-results', 'e2e.png') })
      // 主窗口的 close 事件被应用自身接管，直接走应用自带的强制退出通道
      await page
        .evaluate(() => {
          ;(window as unknown as { electronAPI?: { send?: (channel: string) => void } }).electronAPI?.send?.(
            'window:force-quit',
          )
        })
        .catch(() => {})
    }
  } catch {
    // 截图失败不影响测试结果
  }

  if (electronApp) {
    await electronApp.close().catch(() => {})
  }

  if (xvfbProcess?.pid) {
    try {
      process.kill(-xvfbProcess.pid)
    } catch {
      // ignore
    }
    xvfbProcess = undefined
  }

  if (userDataDir) {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // best-effort cleanup（部分环境中临时目录可能被文件句柄占用）
    }
    userDataDir = undefined
  }

  if (sampleDir) {
    try {
      fs.rmSync(sampleDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // best-effort cleanup
    }
    sampleDir = undefined
  }
})

test.describe("Jima's SamplerHub E2E", () => {
  test('should display correct window title', async () => {
    expect(await page.title()).toBe("Jima's SamplerHub")
  })

  test('should have loaded the main window', async () => {
    expect(page.url()).toContain('index.html')
    expect(await page.evaluate(() => document.getElementById('root')?.childElementCount ?? 0)).toBeGreaterThan(0)
  })

  test('should have sidebar navigation', async () => {
    const sidebar = page.locator('.ui-sidebar, [role="navigation"]').first()
    await expect(sidebar).toBeVisible({ timeout: 10000 })
    expect(await page.locator('[role="navigation"]').count()).toBeGreaterThanOrEqual(1)
  })

  test('should have search functionality', async () => {
    const search = page.locator('input[placeholder]').first()
    await expect(search).toBeVisible({ timeout: 10000 })
    expect(await page.locator('input[placeholder]').count()).toBeGreaterThanOrEqual(1)
  })

  test('window should have reasonable dimensions', async () => {
    const window: JSHandle<BrowserWindow> = await electronApp.browserWindow(page)
    const bounds = await window.evaluate((win) => ({
      width: win.getBounds().width,
      height: win.getBounds().height,
    }))

    expect(bounds.width).toBeGreaterThan(800)
    expect(bounds.height).toBeGreaterThan(600)
  })

  test('Esc closes settings modal and restores focus to the trigger', async () => {
    const trigger = page.locator('button[aria-label="设置"], button[aria-label="Settings"]').first()
    await expect(trigger).toBeVisible({ timeout: 10000 })
    await trigger.click()
    await expect(page.locator('.ui-settings-modal')).toBeVisible({ timeout: 10000 })

    await page.keyboard.press('Escape')
    await expect(page.locator('.ui-settings-modal')).toBeHidden({ timeout: 10000 })
    const activeLabel = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '')
    expect(activeLabel).toMatch(/设置|Settings/)
  })

  test('sample list ArrowDown + Enter plays the focused sample', async () => {
    const songName = page.locator('[data-player-song-name]')
    await expect(songName).toHaveCount(0)
    const list = page.locator('[class*="contentArea"]').first()
    await list.focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(songName).toContainText('e2e-', { timeout: 10000 })
  })

  test('NiceSelect changes value with ArrowDown + Enter', async () => {
    const stacksNav = page.locator('button[aria-label="Stacks"], button[aria-label*="Stacks"]').first()
    await stacksNav.click()
    const advBtn = page.locator('button', { hasText: /渠道与层数设置|Advanced/ }).first()
    await advBtn.click({ timeout: 10000 })
    const select = page.locator('button[aria-label="生成层数"]').first()
    await expect(select).toBeVisible({ timeout: 10000 })
    expect(await select.getAttribute('data-value')).toBe('6')
    await select.focus()
    await page.keyboard.press('Enter')
    await expect(select).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(select).toHaveAttribute('aria-expanded', 'false')
    expect(await select.getAttribute('data-value')).toBe('8')
  })
})
