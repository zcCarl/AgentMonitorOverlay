// AMO's stand-in for Orca's i18n/use-translate (2026-12-08, plans/orca-ui.md): AMO's interface is Chinese only, so the
// ported components get Orca's own wording from its zh.json (the keys they use, extracted into ./zh.json), and the
// English fallback for a key without one. AMO's own code passes Chinese as the fallback and no key Orca knows.
import ZH from "./zh.json";

const table: Record<string, string> = ZH;

export type Translate = (key: string, fallback?: string, options?: Record<string, unknown>) => string;

export const translate: Translate = (key, fallback, options) => {
  const text = table[key] ?? fallback ?? key;
  return options ? text.replace(/\{\{(\w+)\}\}/g, (all, name: string) => (name in options ? String(options[name]) : all)) : text;
};

export function useTranslate(): Translate {
  return translate;
}

export function useIntlLocale(): string {
  return "zh-CN";
}
