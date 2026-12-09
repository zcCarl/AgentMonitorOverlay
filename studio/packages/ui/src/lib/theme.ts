import { readStored, writeStored } from "./stored.js";

// UI theme: light (the default: direction A, 纸感编辑部), dark, or following the system. Stored per install (this window profile's localStorage, which the
// workbench and Focus windows share); applied as data-theme on <html>, which app.css reads.

export type ThemePref = "system" | "light" | "dark";

const KEY = "amo.theme";

export function themePref(): ThemePref {
  const v = readStored(KEY);
  return v === "light" || v === "dark" || v === "system" ? v : "light";
}

const systemDark = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
let current: ThemePref = "light";

/** Orca's styles (orca/styles, 2026-12-08 plans/orca-ui.md) read the scheme from a .dark / .light class on <html>. */
function applySchemeClass(): void {
  const dark = current === "dark" || (current === "system" && !!systemDark?.matches);
  const root = document.documentElement.classList;
  root.toggle("dark", dark);
  root.toggle("light", !dark);
}
systemDark?.addEventListener("change", () => {
  if (current === "system") applySchemeClass();
});

export function applyTheme(pref: ThemePref = themePref()): void {
  current = pref;
  if (pref === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = pref;
  applySchemeClass();
}

export function setThemePref(pref: ThemePref): void {
  writeStored(KEY, pref);
  applyTheme(pref);
}

/** Keeps a window in step when another window (workbench ↔ Focus) changes the theme. */
export function followThemeChanges(): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) applyTheme();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export const THEME_LABELS: Record<ThemePref, string> = { system: "跟随系统", light: "浅色", dark: "深色" };
