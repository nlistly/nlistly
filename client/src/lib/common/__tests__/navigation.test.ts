import { describe, expect, it } from "vitest";
import {
  defaultMenuSettings,
  menuSettingsError,
  visibleMenu,
  MENU_GROUP_ICONS,
  MENU_PAGES,
} from "@nlistly/shared";

describe("shared menu configuration", () => {
  it("groups the default menu destinations in the configured drawer order", () => {
    const settings = defaultMenuSettings();
    expect(menuSettingsError(settings)).toBeNull();
    expect(
      visibleMenu(settings, () => true).map(({ id, title, icon, expanded, children }) =>
        children.length ? [title, icon, expanded, children.map((child) => child.id)] : id
      )
    ).toEqual([
      "home",
      "induction",
      "graduates",
      ["People", "mdi-account-group-outline", false, ["employees", "teams", "org"]],
      [
        "Recruitment",
        "mdi-briefcase-variant-outline",
        false,
        ["recruitment", "applicants", "interviews", "reports"],
      ],
      [
        "Capability",
        "mdi-star-outline",
        false,
        ["capability", "capability-team", "capability-discipline"],
      ],
      [
        "Settings",
        "mdi-cog-outline",
        false,
        [
          "admin",
          "questions",
          "capability-settings",
          "induction-settings",
          "graduate-settings",
          "roles",
          "menu",
          "feedback",
        ],
      ],
      [
        "Import/Export",
        "mdi-database-export-outline",
        false,
        ["workday-import", "historical-import", "employee-import", "export"],
      ],
    ]);
  });

  it("offers each icon value only once even when multiple pages share it", () => {
    const options = MENU_GROUP_ICONS.map(({ value }) => value);
    const repeated = options.filter((value, index) => options.indexOf(value) !== index);
    expect(repeated).toEqual([]);
    expect(options).toEqual(expect.arrayContaining(MENU_PAGES.map(({ icon }) => icon)));
  });

  it("registers the feedback inbox as administrator-only navigation", () => {
    expect(MENU_PAGES.find((page) => page.id === "feedback")).toMatchObject({
      to: "/admin/feedback",
      permission: "manage:settings",
    });
  });
  it("accepts group icons and expansion defaults while preserving legacy groups", () => {
    const settings = defaultMenuSettings();
    const group = settings.nodes.find((n) => n.kind === "group")!;
    Object.assign(group, { icon: "mdi-cog-outline", expanded: true });
    expect(menuSettingsError(settings)).toBeNull();
    expect(visibleMenu(settings, () => true).find((n) => n.id === group.id)).toMatchObject({
      icon: "mdi-cog-outline",
      expanded: true,
    });
    delete (group as { icon?: string }).icon;
    delete (group as { expanded?: boolean }).expanded;
    expect(menuSettingsError(settings)).toBeNull();
    expect(visibleMenu(settings, () => true).find((n) => n.id === group.id)).toMatchObject({
      icon: "mdi-folder-outline",
      expanded: false,
    });
  });
  it.each([
    { icon: "javascript:alert(1)" },
    { icon: "mdi-not-an-installed-icon" },
    { icon: null },
    { expanded: "true" },
    { expanded: null },
  ])("rejects invalid group presentation %j", (invalid) => {
    const settings = defaultMenuSettings();
    Object.assign(
      settings.nodes.find((n) => n.kind === "group")!,
      invalid
    );
    expect(menuSettingsError(settings)).not.toBeNull();
  });
  it("does not allow group presentation fields to override page icons or behaviour", () => {
    const settings = defaultMenuSettings();
    Object.assign(settings.nodes[0]!, { icon: "mdi-cog-outline", expanded: true });
    expect(menuSettingsError(settings)).not.toBeNull();
  });
  it("preserves ordered named groups, enabled state and per-page authority", () => {
    const settings = defaultMenuSettings();
    const home = settings.nodes.find((n) => n.id === "home")!;
    const interviews = settings.nodes.find((n) => n.id === "interviews")!;
    settings.nodes = [
      { id: "group-work", kind: "group", title: "Work", parentId: null, enabled: true },
      { ...interviews, parentId: "group-work" },
      { ...home, enabled: false },
      ...settings.nodes.filter((n) => !["home", "interviews"].includes(n.id)),
    ];
    expect(menuSettingsError(settings)).toBeNull();
    const visible = visibleMenu(settings, (page) => !page.permission);
    expect(visible[0]).toMatchObject({ title: "Work", children: [{ id: "interviews" }] });
    expect(JSON.stringify(visible)).not.toContain('"id":"home"');
    expect(JSON.stringify(visible)).not.toContain('"id":"employees"');
    expect(MENU_PAGES.some((p) => p.to === "/user" || p.to.includes("logout"))).toBe(false);
  });
  it.each([
    "duplicate",
    "missing",
    "unknown",
    "cycle",
    "orphan",
    "page-parent",
    "blank-group",
    "too-deep",
    "url",
    "version",
  ])("rejects %s layouts", (kind) => {
    const settings = defaultMenuSettings();
    if (kind === "duplicate") settings.nodes.push({ ...settings.nodes[0]! });
    if (kind === "missing") settings.nodes.shift();
    if (kind === "unknown")
      settings.nodes.push({ id: "user", kind: "page", parentId: null, enabled: true });
    if (kind === "cycle")
      settings.nodes.find((n) => n.id === "group-settings")!.parentId = "group-settings";
    if (kind === "orphan") settings.nodes[0]!.parentId = "absent";
    if (kind === "page-parent") settings.nodes[0]!.parentId = "interviews";
    if (kind === "blank-group") settings.nodes.find((n) => n.kind === "group")!.title = "  ";
    if (kind === "too-deep") {
      for (let i = 0; i < 5; ++i)
        settings.nodes.push({
          id: `group-${i}`,
          kind: "group",
          title: "Deep",
          parentId: i ? `group-${i - 1}` : null,
          enabled: true,
        });
      settings.nodes[0]!.parentId = "group-4";
    }
    if (kind === "url") Object.assign(settings.nodes[0]!, { to: "https://example.test" });
    if (kind === "version") settings.version = 0;
    expect(menuSettingsError(settings)).not.toBeNull();
  });
  it("prunes empty and disabled groups without promoting their children", () => {
    const settings = defaultMenuSettings();
    settings.nodes.find((n) => n.id === "group-settings")!.enabled = false;
    expect(JSON.stringify(visibleMenu(settings, () => true))).not.toContain("Administration");
    expect(visibleMenu(defaultMenuSettings(), (page) => page.id === "home")).toHaveLength(1);
  });
});
