import { CLOSED_RAR_STAGE, type Rar } from "@nlistly/shared";

/** Case-insensitive substring text filters and exact multi-selects. */
export type RarFilters = {
  link: string;
  req: string;
  why: string;
  roleName: string[];
  quantity: string;
  locationName: string[];
  statusName: string[];
  notes: string;
};

export function emptyRarFilters(): RarFilters {
  return {
    link: "",
    req: "",
    why: "",
    roleName: [],
    quantity: "",
    locationName: [],
    statusName: [],
    notes: "",
  };
}

export function isClosedRar(rar: Rar): boolean {
  return rar.statusStage === CLOSED_RAR_STAGE;
}

function valuesOf(rar: Rar): Record<keyof RarFilters, string> {
  return {
    link: rar.link,
    req: rar.req ?? "",
    why: rar.why ?? "",
    roleName: rar.roleName ?? "",
    quantity: String(rar.quantity),
    locationName: rar.locationName ?? "",
    statusName: rar.statusName ?? "",
    notes: rar.notes ?? "",
  };
}

export function matchesRarFilters(rar: Rar, filters: RarFilters): boolean {
  const values = valuesOf(rar);
  return Object.entries(filters).every(([key, filter]) => {
    const value = values[key as keyof RarFilters];
    if (Array.isArray(filter)) {
      return (
        !filter.length || filter.some((selected) => value.toLowerCase() === selected.toLowerCase())
      );
    }
    const normalizedFilter = filter.trim().toLowerCase();
    return !normalizedFilter || value.toLowerCase().includes(normalizedFilter);
  });
}

export function filterRars(rars: Rar[], filters: RarFilters): Rar[] {
  const statusChosen = filters.statusName.length > 0;
  return rars.filter(
    (rar) => matchesRarFilters(rar, filters) && (statusChosen || !isClosedRar(rar))
  );
}

export function closedRarsHiddenByDefault(rars: Rar[], filters: RarFilters): number {
  if (filters.statusName.length > 0) return 0;
  return rars.filter((rar) => matchesRarFilters(rar, filters) && isClosedRar(rar)).length;
}
