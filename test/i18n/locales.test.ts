import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..', '..')
const localeDir = path.join(root, 'src/i18n/locales')

/**
 * 翻译完整度守护：
 * - 以 zh-CN 为源；所有语言（含 ug 维吾尔语）的键集合必须与 zh-CN 完全一致
 *   （既不允许缺键、也不允许残留已改名的旧键——旧实现正是因旧键残留、新键缺失导致
 *    非中文界面回退显示中文或裸露 key）。
 * - 所有语言里 {{占位符}} 必须与 zh-CN 一致，避免翻译时漏写或写错变量。
 * - 源码中不带默认文案的 t('x.y') 字面量键必须存在于 zh-CN（防止新增文案忘记登记）。
 */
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

  it('所有语言的键集合与 zh-CN 完全一致（含 ug）', () => {
    for (const name of localeNames) {
      if (name === SOURCE_LOCALE) continue
      const keys = new Set(Object.keys(locales[name]))
      const missing = [...sourceKeys].filter((k) => !keys.has(k))
      expect(missing, `${name}.json 缺少键`).toEqual([])
    }
  })

  it('引导页（Onboarding）使用的文案键全部登记在语言包中（避免 t(key, 默认值) 永久落到硬编码默认文案）', () => {
    const onboarding = fs.readFileSync(path.join(root, 'src/components/onboarding/Onboarding.tsx'), 'utf8');
    const required = new Set<string>();
    for (const m of onboarding.matchAll(/['"`](onboarding\.[a-zA-Z0-9_.-]+)['"`]/g)) {
      if (!m[1].includes('${')) required.add(m[1]);
    }
    // 动态键 onboarding.mode.${mode.id}.label / .desc
    for (const mode of ['music', 'game', 'post']) {
      required.add(`onboarding.mode.${mode}.label`);
      required.add(`onboarding.mode.${mode}.desc`);
    }
    expect(required.size).toBeGreaterThanOrEqual(21);
    const missing = [...required].filter((k) => !sourceKeys.has(k));
    expect(missing, 'Onboarding 文案键未登记到 zh-CN.json').toEqual([]);
  });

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
