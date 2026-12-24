import { createContext, useContext, useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { en } from './en';
import { he } from './he';
import type { Messages } from './en';

export type Language = 'he' | 'en';
type Locale = { language: Language; direction: 'rtl' | 'ltr'; messages: Messages };
const locales: Record<Language, Locale> = {
  he: { language: 'he', direction: 'rtl', messages: he },
  en: { language: 'en', direction: 'ltr', messages: en },
};
const storageKey = 'supreme:language:v1';
const LocaleContext = createContext<Locale & { other: Locale; toggle: () => void }>({ ...locales.he, other: locales.en, toggle() {} });

function loadLanguage(): Language {
  try { if (localStorage.getItem(storageKey) === 'en') return 'en'; }
  catch { /* The switch still works for this visit if storage is unavailable. */ }
  return 'he';
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(loadLanguage);
  const current = locales[language];
  const other = locales[language === 'he' ? 'en' : 'he'];
  useLayoutEffect(() => {
    document.documentElement.lang = current.language;
    document.documentElement.dir = current.direction;
    document.title = current.messages.pageTitle;
    document.querySelector('meta[name="description"]')?.setAttribute('content', current.messages.description);
  }, [current]);
  function toggle() {
    try { localStorage.setItem(storageKey, other.language); } catch { /* Preference is optional. */ }
    setLanguage(other.language);
  }
  return <LocaleContext.Provider value={{ ...current, other, toggle }}>{children}</LocaleContext.Provider>;
}

export function useLocale() { return useContext(LocaleContext); }
