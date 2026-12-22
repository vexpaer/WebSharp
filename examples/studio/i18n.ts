import { useEffect, useState } from "react";

export type Lang = "zh" | "en";
export type LangPref = "auto" | Lang;

const STORAGE_KEY = "websharp.lang";
const listeners = new Set<() => void>();

export function detectSystemLang(): Lang {
  if (typeof navigator === "undefined") return "en";
  const list =
    Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : [navigator.language || "en"];
  for (const tag of list) {
    if (!tag) continue;
    if (/^zh\b/i.test(tag)) return "zh";
    if (/^en\b/i.test(tag)) return "en";
  }
  return /^zh\b/i.test(navigator.language || "") ? "zh" : "en";
}

export function getLangPref(): LangPref {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "zh" || raw === "en" || raw === "auto") return raw;
  } catch {
    /* ignore */
  }
  return "auto";
}

export function resolveLang(pref: LangPref = getLangPref()): Lang {
  return pref === "auto" ? detectSystemLang() : pref;
}

let currentPref: LangPref = getLangPref();
let currentLang: Lang = resolveLang(currentPref);

function syncDocumentLang(lang: Lang) {
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  }
}

syncDocumentLang(currentLang);

function notifyAll() {
  const next = resolveLang(currentPref);
  currentLang = next;
  syncDocumentLang(next);
  for (const fn of Array.from(listeners)) fn();
}

if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    if (currentPref === "auto") notifyAll();
  });
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY) {
      currentPref = getLangPref();
      notifyAll();
    }
  });
}

export function getLang(): Lang {
  return currentLang;
}

export function setLangPref(pref: LangPref): void {
  currentPref = pref;
  try {
    if (pref === "auto") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* ignore */
  }
  notifyAll();
}

/** Non-reactive translation helper for utilities, errors, and labels outside React render. */
export function L(zh: string, en: string): string {
  return currentLang === "zh" ? zh : en;
}

export function useLang(): {
  lang: Lang;
  pref: LangPref;
  setPref: (p: LangPref) => void;
  t: (zh: string, en: string) => string;
} {
  const [, bump] = useState(0);
  useEffect(() => {
    const fn = () => bump((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  const lang = currentLang;
  const pref = currentPref;
  return {
    lang,
    pref,
    setPref: setLangPref,
    t: (zh: string, en: string) => (lang === "zh" ? zh : en),
  };
}
