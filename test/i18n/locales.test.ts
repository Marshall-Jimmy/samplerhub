import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..', '..')
const localeDir = path.join(root, 'src/i18n/locales')

/**
 * 翻译完整度守护：
 * - 以 zh-CN 为源；除 PARTIAL_LOCALES 外，所有语言的键集合必须与 zh-CN 完全一致
 *   （既不允许缺键、也不允许残留已改名的旧键——旧实现正是因旧键残留、新键缺失导致
 *    非中文界面回退显示中文或裸露 key）。
 * - ug（维吾尔语）允许部分缺译，但不得含 zh-CN 之外的键；缺译由 i18n/index.ts 的
 *   fallbackLng 回退到 en（再回退 zh-CN）。
 * - 所有语言里 {{占位符}} 必须与 zh-CN 一致，避免翻译时漏写或写错变量。
 * - 源码中不带默认文案的 t('x.y') 字面量键必须存在于 zh-CN（防止新增文案忘记登记）。
 */
const PARTIAL_LOCALES = new Set(['ug'])
const SOURCE_LOCALE = 'zh-CN'

type FlatLocale = Record<string, string>

function flatten(value: unknown, prefix = '', out: FlatLocale = {}): FlatLocale {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out)
    }
  } else {
    out[prefix] = String(value)
  }
  return out
}

function loadLocale(name: string): FlatLocale {
  const raw = JSON.parse(fs.readFileSync(path.join(localeDir, `${name}.json`), 'utf8'))
  return flatten(raw)
}

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      listSourceFiles(full, out)
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

const localeNames = fs
  .readdirSync(localeDir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''))
const locales = Object.fromEntries(localeNames.map((n) => [n, loadLocale(n)])) as Record<string, FlatLocale>
const sourceKeys = new Set(Object.keys(locales[SOURCE_LOCALE]))

describe('i18n locale integrity', () => {
  it('zh-CN 是源语言且包含全部完整语言', () => {
    expect(localeNames).toContain(SOURCE_LOCALE)
    for (const full of ['en', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'ru']) {
      expect(localeNames, `缺少语言文件: ${full}`).toContain(full)
    }
  })

  it('任何语言都不得残留 zh-CN 之外的旧键', () => {
    for (const name of localeNames) {
      const stale = Object.keys(locales[name]).filter((k) => !sourceKeys.has(k))
      expect(stale, `${name}.json 存在已废弃键`).toEqual([])
    }
  })

  it('完整语言（除 ug）的键集合与 zh-CN 完全一致', () => {
    for (const name of localeNames) {
      if (name === SOURCE_LOCALE || PARTIAL_LOCALES.has(name)) continue
      const keys = new Set(Object.keys(locales[name]))
      const missing = [...sourceKeys].filter((k) => !keys.has(k))
      expect(missing, `${name}.json 缺少键`).toEqual([])
    }
  })

  it('部分翻译语言（ug）只允许缺译，不得超出 zh-CN 键集', () => {
    for (const name of PARTIAL_LOCALES) {
      const extra = Object.keys(locales[name]).filter((k) => !sourceKeys.has(k))
      expect(extra, `${name}.json 存在 zh-CN 之外的键`).toEqual([])
      const missing = [...sourceKeys].filter((k) => !(k in locales[name]))
      // 缺译数量不增长即可（新增文案优先补 en 等完整语言；ug 由 en 兜底）
      expect(missing.length, 'ug 缺译数量异常增长，请补译或确认回退策略').toBeLessThanOrEqual(332)
    }
  })

  it('各语言 {{占位符}} 与 zh-CN 一致', () => {
    const placeholder = /\{\{\s*([\w-]+)\s*\}\}/g
    const names = (s: string) => [...s.matchAll(placeholder)].map((m) => m[1]).sort()
    for (const name of localeNames) {
      if (name === SOURCE_LOCALE) continue
      for (const [key, value] of Object.entries(locales[name])) {
        if (!(key in locales[SOURCE_LOCALE])) continue
        expect(names(value), `${name}.json 的 ${key} 占位符与 zh-CN 不一致`).toEqual(names(locales[SOURCE_LOCALE][key]))
      }
    }
  })

  it('源码中不带默认文案的 t(key) 必须登记在 zh-CN', () => {
    // 匹配 t('a.b') / t("a.b", { count }) / t(`...` 动态键不计；第二参数为字符串/模板字面量时视为自带默认文案
    const callPattern = /\bt\(\s*(['"])([A-Za-z0-9_]+(?:\.[A-Za-z0-9_-]+)+)\1\s*(?:,\s*(['"`]))?/g
    const offenders: string[] = []
    for (const file of listSourceFiles(path.join(root, 'src'))) {
      if (file.includes(`${path.sep}i18n${path.sep}`)) continue
      const text = fs.readFileSync(file, 'utf8')
      for (const match of text.matchAll(callPattern)) {
        const key = match[2]
        const hasInlineDefault = Boolean(match[3])
        if (!hasInlineDefault && !sourceKeys.has(key)) {
          offenders.push(`${path.relative(root, file)} → ${key}`)
        }
      }
    }
    expect(offenders, '这些 t(key) 调用没有中文文案兜底，界面会直接显示 key').toEqual([])
  })
})
