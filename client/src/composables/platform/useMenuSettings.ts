import { ref } from "vue";
import { defaultMenuSettings, menuSettingsError, type MenuSettings } from "@nlistly/shared";
const settings = ref<MenuSettings>(defaultMenuSettings());
let generation = 0;
export function useMenuSettings() {
  function reset() {
    ++generation;
    settings.value = defaultMenuSettings();
  }
  async function load() {
    const current = ++generation;
    const response = await fetch("/api/navigation");
    if (!response.ok) throw new Error("Unable to load menu configuration.");
    const value: unknown = await response.json();
    if (menuSettingsError(value)) throw new Error("Invalid menu configuration received.");
    if (current === generation) settings.value = value as MenuSettings;
    return value as MenuSettings;
  }
  function adopt(value: MenuSettings) {
    ++generation;
    settings.value = structuredClone(value);
  }
  return { settings, load, reset, adopt };
}
