import { computed, getCurrentScope, onScopeDispose, ref, watch } from "vue";

import { useTheme as useVuetifyTheme } from "vuetify";
import type { ThemeMode, ThemeScheme, VuetiwatchThemeName } from "@nlistly/shared";
import { themeList } from "vuetiwatch";

const MODE_KEY = "nlistly-theme";
const SCHEME_KEY = "nlistly-theme-scheme";
type Scheme = "corporate" | VuetiwatchThemeName;
const packagedThemes = new Map(themeList.map((theme) => [theme.name, theme]));
export const themeOptions = [
  { title: "Default (Vuetify)", value: "corporate" as Scheme },
  ...themeList.map((theme) => ({ title: theme.meta.title, value: theme.name as Scheme })),
];

function normalizeScheme(value: unknown): Scheme {
  return typeof value === "string" && packagedThemes.has(value as VuetiwatchThemeName)
    ? (value as VuetiwatchThemeName)
    : "corporate";
}

function readStoredScheme(): Scheme {
  try {
    return normalizeScheme(localStorage.getItem(SCHEME_KEY));
  } catch {
    return "corporate";
  }
}

type Mode = ThemeMode;
const knownModes: readonly Mode[] = ["system", "light", "dark"];
function readStoredMode(): Mode {
  try {
    const raw = localStorage.getItem(MODE_KEY);
    return raw && (knownModes as readonly string[]).includes(raw) ? (raw as Mode) : "system";
  } catch {
    return "system"; // storage unavailable (private mode etc.) - follow the OS
  }
}

function osPrefersDarkNow(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

const mode = ref<Mode>(readStoredMode());
const scheme = ref<Scheme>(readStoredScheme());
const osDark = ref(osPrefersDarkNow());
// Serialize captured preference writes across remounts so older requests cannot overwrite newer picks.
let saveQueue = Promise.resolve(true);

// Track the current media query; dispose scoped listeners with their consumer.
function trackOsPreference() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  osDark.value = mql.matches;
  const onChange = (event: MediaQueryListEvent) => (osDark.value = event.matches);
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
    if (getCurrentScope()) onScopeDispose(() => mql.removeEventListener("change", onChange));
  } else {
    mql.addListener(onChange);
    if (getCurrentScope()) onScopeDispose(() => mql.removeListener(onChange));
  }
}

function refreshFromStorage() {
  scheme.value = readStoredScheme();
  const storedMode = readStoredMode();
  if (storedMode !== mode.value) mode.value = storedMode;
}

// Resolve storage before mount to avoid flashing the default palette.
export function resolveInitialThemeName(): string {
  const storedScheme = readStoredScheme();
  if (storedScheme !== "corporate") return storedScheme;
  const stored = readStoredMode();
  const dark = stored === "dark" || (stored === "system" && osPrefersDarkNow());
  return dark ? "dark" : "light";
}

export function useTheme() {
  refreshFromStorage();
  trackOsPreference();
  // Tests may omit the Vuetify plugin. Use change(name): the injected name ref is read-only.
  let vuetifyTheme: { change: (themeName: string) => void } | null = null;
  try {
    vuetifyTheme = useVuetifyTheme() as unknown as {
      change: (themeName: string) => void;
    };
  } catch {
    vuetifyTheme = null;
  }

  const selectedTheme = computed(() => packagedThemes.get(scheme.value as VuetiwatchThemeName));
  const isDark = computed(
    () =>
      selectedTheme.value?.meta.dark ??
      (mode.value === "system" ? osDark.value : mode.value === "dark")
  );
  const themeName = computed(() =>
    scheme.value === "corporate" ? (isDark.value ? "dark" : "light") : scheme.value
  );

  if (vuetifyTheme) {
    watch(themeName, (name) => vuetifyTheme.change(name), { immediate: true });
  }

  function setScheme(next: Scheme) {
    if (next !== "corporate" && !packagedThemes.has(next)) return;
    scheme.value = next;
    try {
      localStorage.setItem(SCHEME_KEY, next);
    } catch {
      // The choice still applies for this session when storage is unavailable.
    }
  }

  function setMode(next: Mode) {
    if (!knownModes.includes(next)) return;
    mode.value = next;
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Storage unavailable: the choice still applies for this session.
    }
  }

  function cycle() {
    const order: readonly Mode[] = ["light", "dark", "system"];

    const next = order[(order.indexOf(mode.value) + 1) % order.length] as Mode;
    setMode(next);
  }

  /** Non-null account preferences override local storage; null preserves the device choice. */
  function applyServerPreference(pref: { mode: Mode | null; scheme?: ThemeScheme | null }) {
    if (pref.scheme != null) setScheme(normalizeScheme(pref.scheme));
    if (pref.mode) setMode(pref.mode);
  }

  /** Persist the already-applied choice; failure must not undo the local appearance. */
  function saveToServer(): Promise<boolean> {
    const body = JSON.stringify({ scheme: scheme.value, mode: mode.value });
    saveQueue = saveQueue.then(async () => {
      try {
        const response = await fetch("/api/me/theme", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body,
        });
        return response.ok;
      } catch {
        return false;
      }
    });
    return saveQueue;
  }

  return {
    scheme,
    selectedTheme,
    setScheme,
    mode,
    isDark,
    themeName,
    setMode,
    cycle,
    osPrefersDark: osDark,
    applyServerPreference,
    saveToServer,
  };
}
