/**
 * 轻量界面语言读取器：让纯服务层（aiMusicAdvisor 等）无需引入 i18next 实例即可获知当前语言。
 * i18n 初始化与语言切换时会调用 setUiLang 同步；测试或未初始化场景默认 zh-CN。
 */
let currentLang = 'zh-CN';

export function setUiLang(lang: string | undefined | null): void {
  if (lang && typeof lang === 'string') currentLang = lang;
}

export function getUiLang(): string {
  return currentLang;
}

/** 是否非中文界面（英文及其他语言的静态内容兜底统一走英文，中文界面保持原文） */
export function isNonZhUi(lang: string = currentLang): boolean {
  return !/^zh/i.test(lang);
}

/** 服务层/边缘组件的轻量双语：中文界面用中文，其他语言统一回退英文 */
export function tr(zh: string, en: string, lang: string = currentLang): string {
  return isNonZhUi(lang) ? en : zh;
}
