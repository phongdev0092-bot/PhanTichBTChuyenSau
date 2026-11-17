import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { vi } from '@/i18n/vi'
import { en } from '@/i18n/en'

export type AppLanguage = 'vi' | 'en'

interface LanguageContextValue {
  lang: AppLanguage
  setLang: (lang: AppLanguage) => void
  toggleLang: () => void
  t: (key: string, vars?: Record<string, string | number>) => string
}

function getNestedValue(obj: Record<string, unknown>, path: string): string | undefined {
  const parts = path.split('.')
  let cur: unknown = obj
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return undefined
    }
  }
  return typeof cur === 'string' && cur.length > 0 ? cur : undefined
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: 'vi',
  setLang: () => {},
  toggleLang: () => {},
  t: (key) => key,
})

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [lang, setLang] = useState<AppLanguage>(() => {
    try {
      return localStorage.getItem('mybae_lang') === 'en' ? 'en' : 'vi'
    } catch {
      return 'vi'
    }
  })

  useEffect(() => {
    document.documentElement.lang = lang
    try {
      localStorage.setItem('mybae_lang', lang)
    } catch {
      // ignore storage errors
    }
  }, [lang])

  const toggleLang = useCallback(
    () => setLang((prev) => (prev === 'vi' ? 'en' : 'vi')),
    []
  )

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      let text: string | undefined
      if (lang === 'en') {
        text = getNestedValue(en as unknown as Record<string, unknown>, key)
        if (!text) {
          if (import.meta.env.DEV) {
            console.warn(`[i18n] Missing English key: "${key}", falling back to vi`)
          }
          text = getNestedValue(vi as unknown as Record<string, unknown>, key)
        }
      } else {
        text = getNestedValue(vi as unknown as Record<string, unknown>, key)
      }
      let out = text || key
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          out = out.split(`{${k}}`).join(String(v))
        }
      }
      return out
    },
    [lang]
  )

  return (
    <LanguageContext.Provider value={{ lang, setLang, toggleLang, t }}>
      {children}
    </LanguageContext.Provider>
  )
}

export function useLanguage() {
  return useContext(LanguageContext)
}
