import { useEffect, useState } from "react";

export type ThemeMode = "light" | "dark" | "system";

const STORAGE_KEY = "gsf-theme";

function getSystemPrefersDark() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function getStoredThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // ignore
  }
  return "system";
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  return mode === "system" ? (getSystemPrefersDark() ? "dark" : "light") : mode;
}

export function applyTheme(mode: ThemeMode) {
  if (typeof document === "undefined") return;
  const resolved = resolveTheme(mode);
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.dataset["themeMode"] = mode;
  document.documentElement.style.colorScheme = resolved;
}

export function setThemeMode(mode: ThemeMode) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // ignore
  }
  applyTheme(mode);
  window.dispatchEvent(new CustomEvent("gsf-theme-change", { detail: { mode } }));
}

export function useThemeMode() {
  const [mode, setModeState] = useState<ThemeMode>(() => getStoredThemeMode());

  useEffect(() => {
    const sync = () => setModeState(getStoredThemeMode());
    sync();
    const onCustom = () => sync();
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) sync();
    };
    window.addEventListener("gsf-theme-change", onCustom as EventListener);
    window.addEventListener("storage", onStorage);

    const mql = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onMql = () => {
      if (getStoredThemeMode() === "system") {
        applyTheme("system");
      }
    };
    if (mql?.addEventListener) mql.addEventListener("change", onMql);
    else mql?.addListener?.(onMql);

    return () => {
      window.removeEventListener("gsf-theme-change", onCustom as EventListener);
      window.removeEventListener("storage", onStorage);
      if (mql?.removeEventListener) mql.removeEventListener("change", onMql);
      else mql?.removeListener?.(onMql);
    };
  }, []);

  const setMode = (next: ThemeMode) => {
    setThemeMode(next);
    setModeState(next);
  };

  return { mode, resolved: resolveTheme(mode), setMode };
}
