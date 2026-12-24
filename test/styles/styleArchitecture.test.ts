import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..', '..')

function listCss(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listCss(full, out)
    else if (entry.name.endsWith('.css')) out.push(full)
  }
  return out
}

const cssFiles = listCss(path.join(root, 'src'))
const rel = (file: string) => path.relative(root, file).replace(/\\/g, '/')
const read = (file: string) => fs.readFileSync(file, 'utf8')
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

describe('style architecture guard', () => {
  it('glass-theme.css 文档与 5 层级联清单保持同步', () => {
    const entry = read(path.join(root, 'src/styles/glass-theme.css'))
    // 注释必须明确写出第 5 层，避免文档停留在旧的 4 步描述
    expect(entry).toContain('5. glass/13-apple-hig.css')
    expect(entry).toContain('glass/00-base → 12-polish')
    expect(entry).toContain('data-ui')
    const imports = [...entry.matchAll(/@import\s+'([^']+)'/g)].map((m) => m[1])
    expect(imports).toEqual([
      './tokens.css',
      './themes/glass.css',
      './glass/00-base.css',
      './glass/01-topbar.css',
      './glass/02-sidebar.css',
      './glass/03-library.css',
      './glass/04-detail.css',
      './glass/05-playerbar.css',
      './glass/06-online.css',
      './glass/07-context-menu.css',
      './glass/08-settings.css',
      './glass/09-antd.css',
      './glass/10-tools.css',
      './glass/11-refinements.css',
      './glass/12-polish.css',
      './ui/primitives.css',
      './glass/13-apple-hig.css',
    ])
  })

  it('全局样式不再匹配 CSS Modules 哈希类名，只使用稳定语义钩子', () => {
    // 合法例外：antd rc-motion 的过渡状态类（[class*="-enter"] 等）不在此正则内
    const hashedModuleSelector = /\[class\*="_[A-Za-z0-9]+_"\]/
    const offenders = cssFiles
      .filter((file) => hashedModuleSelector.test(stripComments(read(file))))
      .map(rel)
    expect(offenders).toEqual([])
  })

  it('!important 预算只允许三类有注释的例外', () => {
    const allowed = new Set([
      'src/styles/modal-motion.css',
      'src/index.css',
      'src/styles/glass/13-apple-hig.css',
    ])
    const counts = new Map<string, number>()
    for (const file of cssFiles) {
      const n = (stripComments(read(file)).match(/!important/g) || []).length
      if (n > 0) counts.set(rel(file), n)
      if (!allowed.has(rel(file))) expect(n, `${rel(file)} 不应包含 !important`).toBe(0)
    }

    // 模态动效层：用于压过 antd/rc-motion 注入的 transition 与 animation
    expect(counts.get('src/styles/modal-motion.css') || 0).toBeLessThanOrEqual(16)

    // index.css：仅 prefers-reduced-motion（4）与模组 SVG 尺寸钳制（2）
    expect(counts.get('src/index.css') || 0).toBe(6)
    const indexCss = read(path.join(root, 'src/index.css'))
    const reducedMotionAt = indexCss.indexOf('/* ── Reduced Motion')
    expect(reducedMotionAt).toBeGreaterThan(0)
    expect(stripComments(indexCss.slice(0, reducedMotionAt))).not.toContain('!important')

    // 13 层：唯一例外为 CollapsibleSection 行内 marginBottom 的历史兼容
    expect(counts.get('src/styles/glass/13-apple-hig.css') || 0).toBe(1)
    const hig = read(path.join(root, 'src/styles/glass/13-apple-hig.css'))
    expect(hig).toContain('margin-bottom: 8px !important')
  })

  it('跨层规则改由 data-ui 语义属性驱动，且组件侧 helper 存在', () => {
    const helper = path.join(root, 'src/utils/uiClassTokens.ts')
    expect(fs.existsSync(helper)).toBe(true)
    const usesHooks = cssFiles.filter((file) => {
      const content = read(file)
      return content.includes('[data-ui~=')
    })
    expect(usesHooks.length).toBeGreaterThan(0)
    // 所有使用 data-ui 的全局样式都必须是属性等值匹配，不再出现 data-class 之类的别名
    for (const file of usesHooks) {
      expect(read(file)).not.toMatch(/\[data-(class|module)[\w-]*\*=/)
    }
  })
})
