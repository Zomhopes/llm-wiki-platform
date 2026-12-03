import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react'
import {
  DEFAULT_LANGUAGE,
  getIntlLocale,
  translate,
  type AppLanguage,
  type TranslateParams,
  type TranslationKey
} from '@shared/i18n'

interface I18nContextValue {
  language: AppLanguage
  t: (key: TranslationKey, params?: TranslateParams) => string
  formatDateTime: (isoOrMs: string | number | Date) => string
  formatTime: (isoOrMs: string | number | Date) => string
}

const I18nContext = createContext<I18nContextValue>({
  language: DEFAULT_LANGUAGE,
  t: (key, params) => translate(DEFAULT_LANGUAGE, key, params),
  formatDateTime: (v) => new Date(v).toLocaleString(getIntlLocale(DEFAULT_LANGUAGE)),
  formatTime: (v) => new Date(v).toLocaleTimeString(getIntlLocale(DEFAULT_LANGUAGE))
})

interface I18nProviderProps {
  language: AppLanguage
  children: React.ReactNode
}

export const I18nProvider: React.FC<I18nProviderProps> = ({ language, children }) => {
  useEffect(() => {
    document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'
  }, [language])

  const t = useCallback(
    (key: TranslationKey, params?: TranslateParams) => translate(language, key, params),
    [language]
  )

  const intlLocale = getIntlLocale(language)

  const formatDateTime = useCallback(
    (v: string | number | Date) => new Date(v).toLocaleString(intlLocale),
    [intlLocale]
  )

  const formatTime = useCallback(
    (v: string | number | Date) => new Date(v).toLocaleTimeString(intlLocale),
    [intlLocale]
  )

  const value = useMemo<I18nContextValue>(
    () => ({ language, t, formatDateTime, formatTime }),
    [language, t, formatDateTime, formatTime]
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext)
}
