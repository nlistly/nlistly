import { afterEach, describe, expect, it, vi } from "vitest";
import CapabilityAppointments from "@/components/capability/CapabilityAppointments.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import {
  catalogue,
  context,
  mountPage,
  press,
  response,
  writes,
} from "@/pages/capability/__tests__/helpers";
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Capability configuration", () => {
  it("remembers successful scale publication when canonical discovery fails and cannot replay it", async () => {
    let published = false;
    const scale = {
      id: 20,
      revision: 1,
      state: "draft",
      version: 2,
      publishedAt: null,
      levels: [
        { rank: 1, label: "Supported" },
        { rank: 2, label: "Independent" },
      ],
    };
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      actor: { ...context, canManageSettings: true },
      fetch: (url) => {
        if (url.endsWith("/publish")) {
          published = true;
          return response({ ...scale, state: "published", version: 3 });
        }
        if (url.endsWith("/scales"))
          return published
            ? response({ error: "Canonical scale read unavailable" }, 500)
            : response([scale]);
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/appointments")
              ? {
                  disciplineLeads: [],
                  teamLeads: [],
                  mobilityCoordinatorIds: [],
                  mobilityCoordinators: [],
                }
              : []
        );
      },
    });
    await press(wrapper, "Edit scale");
    await press(wrapper, "Publish scale revision 1");
    await press(wrapper, "Confirm scale publication");
    expect(wrapper.text()).toContain("Canonical scale read unavailable");
    expect(wrapper.findAll("button").some((b) => b.text() === "Confirm scale publication")).toBe(
      false
    );
    expect(wrapper.findComponent(CapabilityAppointments).emitted("changed")).toHaveLength(1);
    expect(writes(fetchMock)).toHaveLength(1);
    wrapper.unmount();
  });
  it("shows coordinator names and status read-only even if the discipline summary fails", async () => {
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      actor: { ...context, canManageSettings: true },
      fetch: (url) => {
        if (url === "/api/employees/discipline-lead-options")
          return response({ error: "Unavailable" }, 503);
        if (url === "/api/capability/appointments")
          return response({
            disciplineLeads: [],
            teamLeads: [],
            mobilityCoordinatorIds: [2, 9],
            mobilityCoordinators: [
              {
                employeeId: 2,
                name: "Current Coordinator",
                appEnabled: true,
                departmentIds: [4, 5],
              },
              { employeeId: 9, name: "Former App User", appEnabled: false, departmentIds: [5] },
            ],
          });
        if (url === "/api/capability/scales") return response([]);
        if (url === "/api/capability/context")
          return response({ ...context, canManageSettings: true });
        throw new Error(`Unexpected request: ${url}`);
      },
    });
    expect(wrapper.text()).toContain("Unable to load current discipline leads.");
    const summary = wrapper.get('[data-test="mobility-coordinator-summary"]');
    expect(summary.findAll("li").map((row) => row.text())).toEqual([
      "Current Coordinator - Active · 2 departments",
      "Former App User - App access unavailable · 1 department",
    ]);
    expect(summary.get('a[href="/admin/roles"]').text()).toContain("Roles & permissions");
    expect(summary.find("button,input,select").exists()).toBe(false);
    expect(wrapper.findAllComponents({ name: "AutocompleteStub" })).toHaveLength(0);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("compares stale scale versions while retaining the administrator labels", async () => {
    let changed = false;
    const scale = {
      id: 20,
      revision: 3,
      state: "draft",
      levels: [
        { rank: 1, label: "Stored one" },
        { rank: 2, label: "Stored two" },
      ],
      version: 4,
      publishedAt: null,
    };
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      actor: { ...context, canManageSettings: true },
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          changed = true;
          return response({ error: "Scale changed", code: "stale_version" }, 409);
        }
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url === "/api/admin"
              ? { teams: [] }
              : url.endsWith("/appointments")
                ? {
                    disciplineLeads: [],
                    teamLeads: [],
                    mobilityCoordinatorIds: [],
                    mobilityCoordinators: [],
                  }
                : url.endsWith("/scales")
                  ? [{ ...scale, version: changed ? 5 : 4 }]
                  : []
        );
      },
    });
    await press(wrapper, "Edit scale");
    await wrapper.find('input[aria-label="Level 1 label"]').setValue("Unsaved one");
    await press(wrapper, "Save scale draft");
    await press(wrapper, "Compare latest scale");
    expect(wrapper.find('input[aria-label="Level 1 label"]').element).toHaveProperty(
      "value",
      "Unsaved one"
    );
    await press(wrapper, "Keep labels using refreshed version");
    await press(wrapper, "Save scale draft");
    expect(writes(fetchMock).at(-1)?.body.version).toBe(5);
    wrapper.unmount();
  });
  it("keeps administrative discovery closed to an unappointed ordinary user", async () => {
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("administration");
    wrapper.unmount();
  });
  it("creates blank configurable scale levels and confirms immutable publication with its version", async () => {
    const scale = {
      id: 20,
      revision: 3,
      state: "draft",
      levels: [
        { rank: 1, label: "Supported" },
        { rank: 2, label: "Independent" },
      ],
      version: 4,
      publishedAt: null,
    };
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      actor: { ...context, canManageSettings: true },
      fetch: (url, init) =>
        response(
          url.endsWith("/catalogue")
            ? catalogue
            : url === "/api/admin"
              ? { teams: [] }
              : url.endsWith("/appointments")
                ? {
                    disciplineLeads: [],
                    teamLeads: [],
                    mobilityCoordinatorIds: [],
                    mobilityCoordinators: [],
                  }
                : url.endsWith("/scales")
                  ? init?.method === "POST"
                    ? scale
                    : [scale]
                  : url.endsWith("/publish")
                    ? { ...scale, state: "published", version: 5 }
                    : []
        ),
    });
    await press(wrapper, "New proficiency scale");
    expect(wrapper.find('input[aria-label="Level 1 label"]').element).toHaveProperty("value", "");
    await press(wrapper, "Save scale draft");
    expect(writes(fetchMock)).toEqual([]);
    await wrapper.find('input[aria-label="Level 1 label"]').setValue("Supported");
    await wrapper.find('input[aria-label="Level 2 label"]').setValue("Independent");
    await press(wrapper, "Save scale draft");
    expect(writes(fetchMock)[0]).toEqual({
      url: "/api/capability/scales",
      method: "POST",
      body: { levels: scale.levels },
    });
    await press(wrapper, "Publish scale revision 3");
    expect(writes(fetchMock)).toHaveLength(1);
    await press(wrapper, "Confirm scale publication");
    expect(writes(fetchMock)[1]).toEqual({
      url: "/api/capability/scales/20/publish",
      method: "POST",
      body: { version: 4 },
    });
    wrapper.unmount();
  });
});
