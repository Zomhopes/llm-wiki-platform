import { normalizeLanguage, translate, type AppLanguage, type TranslateParams, type TranslationKey } from '@shared/i18n'

let currentMainLanguage: AppLanguage = 'zh-CN'

export function setMainLanguage(lang: AppLanguage): void {
  currentMainLanguage = normalizeLanguage(lang)
}

export function getMainLanguage(): AppLanguage {
  return currentMainLanguage
}

export function tMain(key: TranslationKey, params?: TranslateParams, lang?: AppLanguage): string {
  return translate(lang ?? currentMainLanguage, key, params)
}
