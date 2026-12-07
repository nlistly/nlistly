import type { Permission } from "../index.js";

/** Destinations are code-owned: configuration cannot introduce URLs or change permissions. */
export const MENU_PAGES: ReadonlyArray<{
  id: string;
  title: string;
  to: string;
  icon: string;
  permission?: Permission;
}> = [
  { id: "home", title: "Home", to: "/", icon: "mdi-home" },
  {
    id: "recruitment",
    title: "RAR's",
    to: "/recruitment",
    icon: "mdi-briefcase-variant-outline",
    permission: "manage:rar",
  },
  {
    id: "applicants",
    title: "Applicants",
    to: "/applicants",
    icon: "mdi-account-search-outline",
    permission: "manage:applicants",
  },
  { id: "interviews", title: "Interviews", to: "/interviews", icon: "mdi-calendar-clock-outline" },
  {
    id: "induction",
    title: "Induction management",
    to: "/induction",
    icon: "mdi-clipboard-check-outline",
    permission: "manage:induction",
  },
  {
    id: "graduates",
    title: "Graduates",
    to: "/graduates",
    icon: "mdi-school-outline",
    permission: "manage:graduates",
  },
  {
    id: "employees",
    title: "Employees",
    to: "/employees",
    icon: "mdi-account-group-outline",
    permission: "manage:people",
  },
  {
    id: "teams",
    title: "Teams",
    to: "/teams",
    icon: "mdi-account-multiple-outline",
    permission: "view:teams",
  },
  {
    id: "org",
    title: "Organisation",
    to: "/org",
    icon: "mdi-sitemap-outline",
    permission: "view:org",
  },
  {
    id: "capability",
    title: "My Capability",
    to: "/capability/me",
    icon: "mdi-school-outline",
    permission: "view:capability",
  },
  {
    id: "capability-team",
    title: "My Team",
    to: "/capability/team",
    icon: "mdi-account-group-outline",
    permission: "view:capability",
  },
  {
    id: "capability-discipline",
    title: "My Discipline",
    to: "/capability/discipline",
    icon: "mdi-school-outline",
    permission: "view:capability",
  },
  {
    id: "reports",
    title: "Recruitment Reporting",
    to: "/reports",
    icon: "mdi-chart-box-outline",
    permission: "view:reports",
  },
  {
    id: "workday-import",
    title: "Workday import",
    to: "/data-transfer/workday-import",
    icon: "mdi-database-import-outline",
    permission: "import:workday",
  },
  {
    id: "historical-import",
    title: "Competency assessment import",
    to: "/data-transfer/historical-import",
    icon: "mdi-file-upload-outline",
    permission: "import:historical-assessments",
  },
  {
    id: "employee-import",
    title: "Employee import",
    to: "/data-transfer/employee-import",
    icon: "mdi-account-multiple-plus-outline",
    permission: "import:employees",
  },
  {
    id: "export",
    title: "Data export",
    to: "/data-transfer/export",
    icon: "mdi-database-export-outline",
    permission: "export:data",
  },
  {
    id: "questions",
    title: "Questions",
    to: "/admin/questions",
    icon: "mdi-text-box-search-outline",
    permission: "manage:question-bank",
  },
  {
    id: "admin",
    title: "Administration",
    to: "/admin",
    icon: "mdi-cog-outline",
    permission: "view:settings",
  },
  {
    id: "capability-settings",
    title: "Capability settings",
    to: "/admin/capability",
    icon: "mdi-school-outline",
    permission: "manage:settings",
  },
  {
    id: "induction-settings",
    title: "Induction settings",
    to: "/admin/induction",
    icon: "mdi-clipboard-list-outline",
    permission: "manage:settings",
  },
  {
    id: "roles",
    title: "Roles & permissions",
    to: "/admin/roles",
    icon: "mdi-shield-account-outline",
    permission: "view:settings",
  },
  {
    id: "menu",
    title: "Menu configuration",
    to: "/admin/menu",
    icon: "mdi-menu-open",
    permission: "manage:settings",
  },
  {
    id: "feedback",
    title: "Feedback & suggestions",
    to: "/admin/feedback",
    icon: "mdi-message-text-outline",
    permission: "manage:settings",
  },
];
export const MENU_GROUP_ICONS: ReadonlyArray<{ title: string; value: string }> = [
  { title: "Folder", value: "mdi-folder-outline" },
  { title: "Open folder", value: "mdi-folder-open-outline" },
  ...MENU_PAGES.map((page) => ({ title: page.title, value: page.icon })),
  { title: "Star", value: "mdi-star-outline" },
  { title: "Tools", value: "mdi-tools" },
  { title: "Clipboard", value: "mdi-clipboard-outline" },
];
export type MenuNode = {
  id: string;
  kind: "page" | "group";
  parentId: string | null;
  enabled: boolean;
  title?: string;
  icon?: string;
  expanded?: boolean;
};
export type MenuSettings = { version: number; nodes: MenuNode[] };
export type VisibleMenuNode = {
  id: string;
  title: string;
  to?: string;
  icon: string;
  expanded?: boolean;
  children: VisibleMenuNode[];
};
const SETTINGS_PAGE_IDS = new Set([
  "questions",
  "admin",
  "capability-settings",
  "induction-settings",
  "roles",
  "menu",
  "feedback",
]);
export function defaultMenuSettings(): MenuSettings {
  return {
    version: 1,
    nodes: [
      ...MENU_PAGES.filter((page) => !SETTINGS_PAGE_IDS.has(page.id)).flatMap<MenuNode>((page) => {
        if (page.id === "capability")
          return [
            {
              id: "group-capability",
              kind: "group",
              title: "Capability",
              icon: "mdi-school-outline",
              parentId: null,
              enabled: true,
            },
            { id: page.id, kind: "page", parentId: "group-capability", enabled: true },
          ];
        return [
          {
            id: page.id,
            kind: "page",
            parentId: ["capability-team", "capability-discipline"].includes(page.id)
              ? "group-capability"
              : null,
            enabled: true,
          },
        ];
      }),
      { id: "group-settings", kind: "group", title: "Settings", parentId: null, enabled: true },
      ...MENU_PAGES.filter((page) => SETTINGS_PAGE_IDS.has(page.id)).map((page) => ({
        id: page.id,
        kind: "page" as const,
        parentId: "group-settings",
        enabled: true,
      })),
    ],
  };
}
export function menuSettingsError(input: unknown): string | null {
  const invalid =
    "Provide a complete menu with unique pages, valid named groups and no circular nesting (maximum five levels).";
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid;
  const body = input as Record<string, unknown>;
  if (
    Object.keys(body).some((k) => !["nodes", "version"].includes(k)) ||
    !Number.isSafeInteger(body.version) ||
    (body.version as number) < 1 ||
    !Array.isArray(body.nodes) ||
    body.nodes.length > 80
  )
    return invalid;
  const ids = new Map<string, MenuNode>();
  for (const raw of body.nodes) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid;
    const n = raw as MenuNode;
    if (
      Object.keys(n).some(
        (k) => !["id", "kind", "title", "enabled", "parentId", "icon", "expanded"].includes(k)
      ) ||
      typeof n.id !== "string" ||
      ids.has(n.id) ||
      typeof n.enabled !== "boolean" ||
      (n.parentId !== null && typeof n.parentId !== "string")
    )
      return invalid;
    if (n.kind === "page") {
      if (
        !MENU_PAGES.some((p) => p.id === n.id) ||
        n.title !== undefined ||
        n.icon !== undefined ||
        n.expanded !== undefined
      )
        return invalid;
    } else if (n.kind === "group") {
      if (
        !/^group-[a-zA-Z0-9-]{1,64}$/.test(n.id) ||
        typeof n.title !== "string" ||
        !n.title.trim() ||
        n.title.length > 80
      )
        return invalid;
      if (n.icon !== undefined && !MENU_GROUP_ICONS.some((icon) => icon.value === n.icon))
        return "Choose an available menu group icon.";
      if (n.expanded !== undefined && typeof n.expanded !== "boolean")
        return "Expanded by default must be a boolean.";
    } else return invalid;
    ids.set(n.id, n);
  }
  if (MENU_PAGES.some((p) => !ids.has(p.id))) return invalid;
  for (const node of ids.values()) {
    const seen = new Set([node.id]);
    let parent = node.parentId;
    while (parent !== null) {
      const group = ids.get(parent);
      if (!group || group.kind !== "group" || seen.has(parent) || seen.size >= 5) return invalid;
      seen.add(parent);
      parent = group.parentId;
    }
  }
  return null;
}
export function visibleMenu(
  settings: MenuSettings,
  allowed: (page: (typeof MENU_PAGES)[number]) => boolean
): VisibleMenuNode[] {
  function children(parentId: string | null): VisibleMenuNode[] {
    return settings.nodes
      .filter((n) => n.parentId === parentId && n.enabled)
      .flatMap<VisibleMenuNode>((n) => {
        if (n.kind === "group") {
          const nested = children(n.id);
          return nested.length
            ? [
                {
                  id: n.id,
                  title: n.title!,
                  icon: n.icon ?? "mdi-folder-outline",
                  expanded: n.expanded ?? false,
                  children: nested,
                },
              ]
            : [];
        }
        const page = MENU_PAGES.find((p) => p.id === n.id);
        return page && allowed(page) ? [{ ...page, children: [] }] : [];
      });
  }
  return children(null);
}
