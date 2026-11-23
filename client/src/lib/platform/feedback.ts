import { themeOptions } from "@/composables/platform/useTheme";
import type { ThemeMode } from "@nlistly/shared";
export type FeedbackContext = {
  name: string;
  pagePath: string;
  themeName: string;
  themeMode: ThemeMode;
};
export function feedbackThemeLabel(name: string, mode: ThemeMode): string {
  if (name !== "light" && name !== "dark")
    return themeOptions.find((option) => option.value === name)?.title ?? name;
  return `Default (Vuetify) · ${name === "dark" ? "Dark" : "Light"} · ${mode === "system" ? "Follow device" : mode}`;
}
export function feedbackDateLabel(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" });
}
