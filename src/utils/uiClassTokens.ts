/**
 * 将 CSS Modules 的哈希类名映射回稳定的本地语义名（供 `data-ui` 契约属性使用）。
 *
 * 跨层样式（glass adapter / primitives / 最终精修层）只允许通过 `[data-ui~="name"]`
 * 或 `.ui-*` 等稳定钩子选中组件内部元素，不再匹配 CSS Modules 生成的哈希类名。
 * 在 JSX 中由构建期 codemod 注入：
 *   <div className={s.row} data-ui={uiClassTokens([s], s.row)} />
 * 运行时按实际 className 计算，因此条件类（active / selected 等）只会标记真实出现的类名。
 */
type CssModuleMap = Record<string, string | undefined> | undefined | null

const reverseCache = new WeakMap<object, Map<string, string>>()

function getReverseMap(mod: object): Map<string, string> {
  let map = reverseCache.get(mod)
  if (!map) {
    map = new Map()
    for (const [localName, scoped] of Object.entries(mod)) {
      if (typeof scoped === 'string' && scoped) map.set(scoped, localName)
    }
    reverseCache.set(mod, map)
  }
  return map
}

export function uiClassTokens(
  modules: Array<CssModuleMap>,
  className: unknown,
): string {
  if (!className) return ''
  const raw = Array.isArray(className) ? className.filter(Boolean).join(' ') : String(className)
  if (!raw) return ''
  const tokens = raw.split(/\s+/)
  const result: string[] = []
  const seen = new Set<string>()
  for (const mod of modules) {
    if (!mod || typeof mod !== 'object') continue
    const rev = getReverseMap(mod)
    for (const token of tokens) {
      const local = rev.get(token)
      if (local && !seen.has(local)) {
        seen.add(local)
        result.push(local)
      }
    }
  }
  return result.join(' ')
}
