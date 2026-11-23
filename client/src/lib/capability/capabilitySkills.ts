import { computed } from "vue";
import { CapabilityRequestError, useCapability } from "@/composables/capability/useCapability";
import { useCurrentUser } from "@/composables/platform/useCurrentUser";
import {
  capabilitySkillRelationshipLabels,
  type CapabilitySkillRelationship,
  type CapabilitySkillCategory,
  type CapabilitySkillRequest,
  type CapabilitySkillsCatalogue,
  type CapabilitySkillsPerson,
  type CapabilityEmployeeSkillEntry,
} from "@nlistly/shared";

export function useSkillsAccess(administration = false) {
  const capability = useCapability();
  const { user, can, sessionState, employeeId } = useCurrentUser();
  const actorKey = computed(() =>
    JSON.stringify([user.value?.username, employeeId.value, user.value?.role])
  );
  const current = computed(
    () =>
      capability?.contextCurrent.value === true &&
      sessionState.value === "signed-in" &&
      capability.context.value?.employeeId === employeeId.value &&
      can("view:capability") &&
      (!administration || can("manage:settings"))
  );
  return { actorKey, current, employeeId };
}

export const skillRelationshipOptions = Object.entries(capabilitySkillRelationshipLabels).map(
  ([value, title]) => ({
    value: value as CapabilitySkillRelationship,
    title,
  })
);

/** Skills reads must not survive a change in reporting-line authority. */
export async function skillsRequest<T>(path: string, method = "GET", body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/capability/skills${path}`, {
      method,
      ...(method === "GET" ? { cache: "no-store" as const } : {}),
      ...(body !== undefined
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : {}),
    });
  } catch {
    throw new CapabilityRequestError(
      0,
      "network_error",
      "Unable to reach the skills catalogue. Please retry."
    );
  }
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const error =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    throw new CapabilityRequestError(
      response.status,
      typeof error.code === "string" ? error.code : "request_failed",
      response.status === 404
        ? "Record not found or no longer available to you."
        : typeof error.error === "string"
          ? error.error
          : "Skills request failed."
    );
  }
  return (await response.json()) as T;
}

export type SkillFilters = {
  search?: string | null;
  relationship?: CapabilitySkillRelationship | "all";
  categoryId?: number | null;
  itemId?: number | null;
  active?: "all" | "active" | "archived";
};

export const skillRequestStateLabels = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  superseded: "Merged",
};
export const skillRequestStates = [
  { title: "All statuses", value: "all" },
  ...Object.entries(skillRequestStateLabels).map(([value, title]) => ({ value, title })),
];

export function filterSkillRequests(
  requests: CapabilitySkillRequest[],
  filter: Pick<SkillFilters, "search" | "categoryId"> & { state?: string }
) {
  const search = (filter.search ?? "").trim().toLocaleLowerCase();
  return requests.filter(
    (request) =>
      (!filter.state || filter.state === "all" || request.state === filter.state) &&
      (!filter.categoryId ||
        request.categoryId === (filter.categoryId === -1 ? null : filter.categoryId)) &&
      `${request.name} ${request.employeeName} ${request.reason} ${request.decisionReason ?? ""}`
        .toLocaleLowerCase()
        .includes(search)
  );
}

export function filterSkillCategories(
  categories: CapabilitySkillCategory[],
  filter: Pick<SkillFilters, "search" | "active">
) {
  const search = (filter.search ?? "").trim().toLocaleLowerCase();
  return categories.filter(
    (category) =>
      category.name.toLocaleLowerCase().includes(search) &&
      (!filter.active ||
        filter.active === "all" ||
        category.active === (filter.active === "active"))
  );
}

export function skillRows(catalogue: CapabilitySkillsCatalogue) {
  const categories = new Map(catalogue.categories.map((category) => [category.id, category]));
  return catalogue.items.map((item) => ({
    ...item,
    categoryName: categories.get(item.categoryId)?.name ?? "Category unavailable",
    available: item.active && categories.get(item.categoryId)?.active === true,
  }));
}

export function filterSkillItems(catalogue: CapabilitySkillsCatalogue, filter: SkillFilters) {
  const search = (filter.search ?? "").trim().toLocaleLowerCase();
  return skillRows(catalogue).filter(
    (item) =>
      (!filter.categoryId || item.categoryId === filter.categoryId) &&
      (!filter.itemId || item.id === filter.itemId) &&
      (!filter.active ||
        filter.active === "all" ||
        item.available === (filter.active === "active")) &&
      `${item.name} ${item.description} ${item.categoryName}`.toLocaleLowerCase().includes(search)
  );
}

/** Catalogue identity is shared; categories disambiguate picker choices. */
export function skillPickerItems(items: ReturnType<typeof skillRows>) {
  return items.map((item) => ({
    ...item,
    name: `${item.name} · ${item.categoryName}`,
  }));
}

export function filterSkillProfileEntries(
  entries: CapabilityEmployeeSkillEntry[],
  catalogue: CapabilitySkillsCatalogue,
  filter: Pick<SkillFilters, "search" | "relationship" | "categoryId">
) {
  const items = new Map(skillRows(catalogue).map((item) => [item.id, item]));
  const matches = new Set(filterSkillItems(catalogue, filter).map((item) => item.id));
  const filtered = !!filter.search?.trim() || !!filter.categoryId;
  return entries
    .filter(
      (entry) =>
        (!filter.relationship ||
          filter.relationship === "all" ||
          entry.relationship === filter.relationship) &&
        (!filtered || matches.has(entry.itemId))
    )
    .map((entry) => ({
      ...items.get(entry.itemId),
      ...entry,
      name: items.get(entry.itemId)?.name ?? "Entry unavailable",
    }));
}

export function filterSkillPeople(
  people: CapabilitySkillsPerson[],
  catalogue: CapabilitySkillsCatalogue,
  filter: SkillFilters
) {
  const matchingItems = new Set(
    filterSkillItems(catalogue, { ...filter, search: "" }).map((item) => item.id)
  );
  const hasItemFilter =
    !!filter.itemId ||
    !!filter.categoryId ||
    (!!filter.relationship && filter.relationship !== "all");
  const search = (filter.search ?? "").trim().toLocaleLowerCase();
  return people.filter(
    (person) =>
      person.name.toLocaleLowerCase().includes(search) &&
      (!hasItemFilter ||
        person.entries.some(
          (entry) =>
            matchingItems.has(entry.itemId) &&
            (!filter.relationship ||
              filter.relationship === "all" ||
              entry.relationship === filter.relationship)
        ))
  );
}
