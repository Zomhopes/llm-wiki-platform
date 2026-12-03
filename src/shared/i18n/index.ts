import { enMessages } from './locales/en'
import { zhCNMessages, type TranslationKey } from './locales/zh-CN'
import { SUPPORTED_LANGUAGES, type AppLanguage, type TranslateParams } from './types'

export { SUPPORTED_LANGUAGES }
export type { AppLanguage, LanguageOption, TranslateParams } from './types'
export type { TranslationKey } from './locales/zh-CN'
export { zhCNMessages, enMessages }

export const DEFAULT_LANGUAGE: AppLanguage = 'zh-CN'

const DICTIONARIES: Record<AppLanguage, Record<TranslationKey, string>> = {
  'zh-CN': zhCNMessages,
  en: enMessages
}

export function normalizeLanguage(value: unknown): AppLanguage {
  return value === 'en' ? 'en' : 'zh-CN'
}

export function getIntlLocale(lang: AppLanguage): string {
  return lang === 'en' ? 'en-US' : 'zh-CN'
}

export function translate(
  lang: AppLanguage,
  key: TranslationKey,
  params?: TranslateParams
): string {
  const dict = DICTIONARIES[lang] ?? DICTIONARIES[DEFAULT_LANGUAGE]
  const template = dict[key] ?? DICTIONARIES[DEFAULT_LANGUAGE][key] ?? key
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (full, paramKey: string) => {
    if (Object.prototype.hasOwnProperty.call(params, paramKey)) {
      return String(params[paramKey])
    }
    return full
  })
}

const CATEGORY_KEY_MAP: Record<string, TranslationKey> = {
  sources: 'category.sources',
  concepts: 'category.concepts',
  entities: 'category.entities',
  maps: 'category.maps',
  archived: 'category.archived',
  comparisons: 'category.comparisons',
  queries: 'category.queries',
  synthesis: 'category.synthesis',
  other: 'category.other'
}

export function getCategoryLabel(
  lang: AppLanguage,
  key: string,
  fallback?: string
): string {
  const i18nKey = CATEGORY_KEY_MAP[key]
  if (i18nKey) return translate(lang, i18nKey)
  return fallback ?? key
}

export interface BuiltinTaskMeta {
  name: string
  badge: string
  description: string
}

export function getBuiltinTaskMeta(
  lang: AppLanguage,
  templateId: string
): BuiltinTaskMeta | null {
  switch (templateId) {
    case 'semantic-audit':
      return {
        name: translate(lang, 'builtinTask.semantic-audit.name'),
        badge: translate(lang, 'builtinTask.semantic-audit.badge'),
        description: translate(lang, 'builtinTask.semantic-audit.desc')
      }
    case 'structure-cleanup':
      return {
        name: translate(lang, 'builtinTask.structure-cleanup.name'),
        badge: translate(lang, 'builtinTask.structure-cleanup.badge'),
        description: translate(lang, 'builtinTask.structure-cleanup.desc')
      }
    case 'source-fusion':
      return {
        name: translate(lang, 'builtinTask.source-fusion.name'),
        badge: translate(lang, 'builtinTask.source-fusion.badge'),
        description: translate(lang, 'builtinTask.source-fusion.desc')
      }
    case 'gap-synthesis':
      return {
        name: translate(lang, 'builtinTask.gap-synthesis.name'),
        badge: translate(lang, 'builtinTask.gap-synthesis.badge'),
        description: translate(lang, 'builtinTask.gap-synthesis.desc')
      }
    default:
      return null
  }
}
