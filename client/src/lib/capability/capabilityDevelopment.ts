import {
  type CapabilityDevelopmentAction,
  type CapabilitySkillsCatalogue,
  type DevelopmentActionState,
} from "@nlistly/shared";
export type DevelopmentActionFilter = DevelopmentActionState | "working" | "all";
export function developmentSkillLabel(catalogue: CapabilitySkillsCatalogue | null, id: number) {
  const item = catalogue?.items.find((item) => item.id === id);
  const category = catalogue?.categories.find((category) => category.id === item?.categoryId);
  return item
    ? `${item.name} · ${category?.name ?? "Category unavailable"}${!item.active || category?.active === false ? " (archived)" : ""}`
    : "Catalogue item unavailable";
}
export function developmentSkillOptions(
  catalogue: CapabilitySkillsCatalogue | null,
  categoryId: number | null = null
) {
  return (catalogue?.items ?? [])
    .filter(
      (item) =>
        item.active &&
        (categoryId === null || item.categoryId === categoryId) &&
        catalogue?.categories.some((category) => category.id === item.categoryId && category.active)
    )
    .map((item) => ({ id: item.id, name: developmentSkillLabel(catalogue, item.id) }));
}
/** Closed records are recoverable with the ordinary status filter, never silently discarded. */
export function filterDevelopmentActions(
  actions: CapabilityDevelopmentAction[],
  status: DevelopmentActionFilter
) {
  return actions.filter(
    (action) =>
      status === "all" ||
      (status === "working"
        ? ["proposed", "planned", "in_progress"].includes(action.state)
        : action.state === status)
  );
}
