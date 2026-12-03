import type { AppLanguage } from '../types'

export type { AppLanguage }

export type TranslateParams = Record<string, string | number>

export interface LanguageOption {
  id: AppLanguage
  nativeLabel: string
  htmlLang: string
  intlLocale: string
}

export const SUPPORTED_LANGUAGES: readonly LanguageOption[] = [
  { id: 'zh-CN', nativeLabel: '简体中文', htmlLang: 'zh-CN', intlLocale: 'zh-CN' },
  { id: 'en', nativeLabel: 'English', htmlLang: 'en', intlLocale: 'en-US' }
] as const
