// AMO's stand-in for Orca's i18n/i18n (2026-12-08, plans/orca-ui.md): only what the ported components import.
export { translate } from "./use-translate";

export function getIntlLocale(): string {
  return "zh-CN";
}
