import { DOMWrapper, flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { h, resolveComponent } from "vue";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import type { TeamManagementRow } from "@nlistly/shared";
import { adoptSession, clearSession } from "@/composables/platform/useCurrentUser";
import Teams from "../Teams.vue";

const first = { id: 3, name: "Design", orgUnitId: 1, orgUnitName: "Engineering", canManage: true };
const second = { ...first, id: 8, name: "Support" };
const member = { id: 42, firstName: "Jo", lastName: "Rowan", title: "Team lead" };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const roster = (team: TeamManagementRow) => `/api/teams/${team.id}/members`;

afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

async function mountTeams(
  readMembers: (path: string) => Promise<Response>,
  role: "user" | "manager" = "user",
  teams = [first, second]
) {
  adoptSession({
    username: "fixture",
    displayName: null,
    employeeId: 1,
    firstName: "Fixture",
    lastName: "Operator",
    preferredScheme: null,
    preferredMode: null,
    role,
  });
  vi.stubGlobal("visualViewport", null);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media.startsWith("(min-width:") && window.innerWidth >= parseInt(media.split(":")[1]!),
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (options?.method && options.method !== "GET")
      throw new Error(`Unexpected ${options.method}`);
    if (path === "/api/teams")
      return response({
        teams: teams.map((team) => ({ ...team, canManage: role === "manager" && team.canManage })),
        departments: role === "manager" ? [{ id: 1, name: "Engineering" }] : [],
      });
    return readMembers(path);
  });
  vi.stubGlobal("fetch", fetcher);
  const wrapper = mount(
    { render: () => h(resolveComponent("VApp"), null, () => h(Teams)) },
    { attachTo: document.body, global: { plugins: [createVuetify({ components })] } }
  );
  await flushPromises();
  function toggle(team: TeamManagementRow) {
    const control = wrapper
      .findAll<HTMLButtonElement>("button[aria-expanded]")
      .find((button) => button.text().includes(team.name));
    expect(control, `Disclosure for ${team.name}`).toBeDefined();
    return control!;
  }
  function expanded(team: TeamManagementRow) {
    const button = toggle(team);
    const controlled = button.attributes("aria-controls");
    expect(controlled).toBeTruthy();
    const region = wrapper.get(`[id="${controlled}"]`);
    const row = button.element.closest("tr")!;
    expect(row.nextElementSibling).toBe(region.element.closest("tr"));
    return region;
  }
  return { wrapper, toggle, expanded, calls: () => fetcher.mock.calls.map(([path]) => path) };
}

it("opens the selected team's roster inline and ignores late reads from a collapsed team", async () => {
  let resolveFirst!: (value: Response) => void;
  const delayed = new Promise<Response>((resolve) => (resolveFirst = resolve));
  const { wrapper, toggle, expanded, calls } = await mountTeams(async (path) => {
    if (path === roster(first)) return delayed;
    if (path === roster(second)) return response([member]);
    throw new Error(`Unexpected request ${path}`);
  });

  expect(calls()).toEqual(["/api/teams"]);
  expect(toggle(first).attributes("aria-expanded")).toBe("false");
  expect(wrapper.findAll("button").some((button) => button.text() === "Edit")).toBe(false);
  const firstRow = toggle(first).element.closest("tr")!;
  await new DOMWrapper(firstRow.cells[1]!).trigger("click");
  await flushPromises();
  expect(toggle(first).attributes("aria-expanded")).toBe("true");

  toggle(second).element.focus();
  expect(document.activeElement).toBe(toggle(second).element);
  await toggle(second).trigger("click");
  await flushPromises();
  expect(toggle(first).attributes("aria-expanded")).toBe("false");
  expect(toggle(second).attributes("aria-expanded")).toBe("true");
  const memberRow = expanded(second).get("tbody > tr");
  expect(memberRow.text()).toContain("Jo Rowan");
  expect(memberRow.text()).toContain("Team lead");

  resolveFirst(response([{ ...member, firstName: "Obsolete" }]));
  await flushPromises();
  expect(expanded(second).text()).toContain("Jo Rowan");
  expect(wrapper.text()).not.toContain("Obsolete");
  await toggle(second).trigger("click");
  expect(toggle(second).attributes("aria-expanded")).toBe("false");
  expect(wrapper.text()).not.toContain("Jo Rowan");
  expect(calls()).toEqual(["/api/teams", roster(first), roster(second)]);
});

it("distinguishes a failed roster read from an empty team and lets the viewer retry", async () => {
  const read = vi.fn().mockResolvedValueOnce(response({}, 500)).mockResolvedValueOnce(response([]));
  const { toggle, expanded, calls } = await mountTeams(read);
  await toggle(first).trigger("click");
  await flushPromises();
  const region = expanded(first);
  expect(region.text()).toMatch(/(unable|could not|failed) to load/i);
  const retry = region.findAll("button").find((button) => /retry/i.test(button.text()));
  expect(retry).toBeDefined();
  await retry!.trigger("click");
  await flushPromises();
  expect(expanded(first).text()).toMatch(/no (current )?(team )?members/i);
  expect(expanded(first).text()).not.toMatch(/retry/i);
  expect(calls()).toEqual(["/api/teams", roster(first), roster(first)]);
});

it("keeps the edit action independent and closes the roster when its team is filtered out", async () => {
  const { wrapper, toggle, calls } = await mountTeams(async (path) => {
    if (path === roster(first)) return response([member]);
    throw new Error(`Unexpected request ${path}`);
  }, "manager");
  const edit = new DOMWrapper(toggle(first).element.closest("tr")!)
    .findAll("button")
    .find((button) => button.text() === "Edit")!;
  await edit.trigger("click");
  await flushPromises();
  const dialog = new DOMWrapper(document.body).get('[role="dialog"].v-overlay--active');
  expect(dialog.text()).toContain("Edit Team");
  expect(toggle(first).attributes("aria-expanded")).toBe("false");
  expect(calls()).toEqual(["/api/teams"]);
  await dialog
    .findAll("button")
    .find((button) => button.text() === "Cancel")!
    .trigger("click");

  await toggle(first).trigger("click");
  await flushPromises();
  expect(wrapper.text()).toContain("Jo Rowan");
  const search = wrapper.getComponent({ name: "VTextField" }).get("input");
  await search.setValue("Support");
  expect(wrapper.text()).not.toContain("Jo Rowan");
  await search.setValue("");
  expect(toggle(first).attributes("aria-expanded")).toBe("false");
  await toggle(first).trigger("click");
  await flushPromises();
  expect(calls()).toEqual(["/api/teams", roster(first), roster(first)]);
});

it("pages large rosters separately and clears selection when the team leaves the outer page", async () => {
  const teams = [
    first,
    ...Array.from({ length: 10 }, (_, i) => ({
      ...first,
      id: 100 + i,
      name: `Team ${i + 1}`,
    })),
  ];
  const members = Array.from({ length: 11 }, (_, i) => ({
    ...member,
    id: 200 + i,
    lastName: `Rowan ${i + 1}`,
  }));
  const { wrapper, toggle, expanded, calls } = await mountTeams(
    async (path) => {
      if (path === roster(first)) return response(members);
      throw new Error(`Unexpected request ${path}`);
    },
    "user",
    teams
  );
  await toggle(first).trigger("click");
  await flushPromises();
  const region = expanded(first);
  expect(region.text()).not.toContain("Jo Rowan 11");
  await region.get('button[aria-label="Next page"]').trigger("click");
  expect(region.text()).toContain("Jo Rowan 11");
  expect(region.text()).not.toContain("Jo Rowan 10");
  const outerNext = wrapper
    .findAll('button[aria-label="Next page"]')
    .find((button) => !region.element.contains(button.element))!;
  await outerNext.trigger("click");
  expect(wrapper.text()).not.toContain("Jo Rowan");
  await wrapper.get('button[aria-label="Previous page"]').trigger("click");
  expect(toggle(first).attributes("aria-expanded")).toBe("false");
  expect(calls()).toEqual(["/api/teams", roster(first)]);
});
