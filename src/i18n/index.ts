import { useCallback } from 'react';
import { create } from 'zustand';
import { en, type MessageKey } from './en';
import type { Locale } from './types';
import { zh } from './zh';

export type { Locale, MessageKey };

const DICTS: Record<Locale, Record<MessageKey, string>> = { en, zh };

export const LOCALE_STORAGE_KEY = 'loadplanner:v1:locale';

function detectInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  const lang = typeof navigator !== 'undefined' ? navigator.language : '';
  return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

function syncDocumentLocale(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  document.title = DICTS[locale]['app.title'];
}

export const useLocaleStore = create<LocaleState>((set) => ({
  locale: detectInitialLocale(),
  setLocale: (locale) => {
    set({ locale });
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      } catch {
        // Ignore storage write errors.
      }
    }
    syncDocumentLocale(locale);
  },
}));

export const getLocale = (): Locale => useLocaleStore.getState().locale;

export const setLocale = (locale: Locale): void => {
  useLocaleStore.getState().setLocale(locale);
};

/** Syncs `<html lang>` and `<title>` with the initial locale at startup. */
export function initLocale(): Locale {
  const locale = getLocale();
  syncDocumentLocale(locale);
  return locale;
}

export const useLocale = (): Locale => useLocaleStore((s) => s.locale);
export const useSetLocale = (): ((locale: Locale) => void) => useLocaleStore((s) => s.setLocale);

/** Translates a message key with `{param}` interpolation. */
export function t(key: MessageKey, params?: Record<string, string | number>, locale: Locale = getLocale()): string {
  const template = DICTS[locale][key] ?? en[key];
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/** React hook returning the active locale, setter, and bound translator. */
export function useI18n() {
  const locale = useLocale();
  const translate = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => t(key, params, locale),
    [locale],
  );
  return { locale, setLocale, t: translate };
}
