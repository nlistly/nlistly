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
  it("uses the dedicated eligible ID/name projection for both pickers, never the roleless workforce directory", async () => {
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      actor: { ...context, canManageSettings: true },
      fetch: (url) =>
        response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/candidates")
              ? [{ id: 2, name: "Eligible User" }]
              : url.endsWith("/directory")
                ? [{ id: 7, firstName: "Roleless", lastName: "Workforce", awards: [] }]
                : url.endsWith("/appointments")
                  ? { disciplineLeads: [], teamLeads: [], mobilityCoordinatorIds: [] }
                  : []
        ),
    });
    const pickers = wrapper.findAllComponents({ name: "AutocompleteStub" });
    expect(pickers[0]!.props("items")).toEqual([
      { id: null, title: "No appointed lead" },
      { id: 2, title: "Eligible User" },
    ]);
    expect(pickers[1]!.props("items")).toEqual([{ id: 2, title: "Eligible User" }]);
    expect(
      fetchMock.mock.calls.some((c) => c[0] === "/api/capability/appointments/candidates")
    ).toBe(true);
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/capability/directory")).toBe(false);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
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
              ? { disciplineLeads: [], teamLeads: [], mobilityCoordinatorIds: [] }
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
  it("derives full-team access from reporting lines and saves searchable appointments without losing another draft", async () => {
    let leadId: number | null = null,
      mobilityIds: number[] = [];
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      actor: { ...context, canManageSettings: true },
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as {
            employeeId: number;
            employeeIds: number[];
          };
          if (url.includes("/disciplines/")) leadId = body.employeeId;
          else mobilityIds = body.employeeIds;
          return response(null, 204);
        }
        if (url.endsWith("/candidates")) return response([{ id: 2, name: "Current Lead" }]);
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/directory")
              ? [
                  {
                    id: 2,
                    firstName: "Current",
                    lastName: "Lead",
                    team: null,
                    role: null,
                    awards: [],
                  },
                ]
              : url === "/api/admin"
                ? { teams: [{ id: 8, name: "Platform" }] }
                : url.endsWith("/appointments")
                  ? {
                      disciplineLeads: leadId ? [{ disciplineId: 5, employeeId: leadId }] : [],
                      teamLeads: [{ teamId: 8, employeeId: 2 }],
                      mobilityCoordinatorIds: mobilityIds,
                    }
                  : url.endsWith("/context")
                    ? { ...context, canManageSettings: true }
                    : []
        );
      },
    });
    expect(wrapper.findAll("select").map((picker) => picker.attributes("aria-label"))).toEqual([
      "Lead · Software",
      "Central mobility coordinators",
    ]);
    expect(wrapper.text()).not.toContain("Save team leads");
    expect(wrapper.findAllComponents({ name: "AutocompleteStub" })).toHaveLength(2);
    const picker = wrapper.findAllComponents({ name: "AutocompleteStub" })[0]!;
    expect(picker.props()).toMatchObject({
      itemTitle: "title",
      itemValue: "id",
      filterKeys: ["title"],
      clearable: true,
    });
    expect(picker.props("items")).toContainEqual({ id: 2, title: "Current Lead" });
    await wrapper.find('select[aria-label="Lead · Software"]').setValue("1");
    await wrapper.find('select[aria-label="Central mobility coordinators"]').setValue(["0"]);
    await press(wrapper, "Save lead · Software");
    expect(
      (
        wrapper.find('select[aria-label="Central mobility coordinators"]')
          .element as HTMLSelectElement
      ).selectedOptions.length
    ).toBe(1);
    await press(wrapper, "Save mobility coordinators");
    expect(writes(fetchMock)).toEqual([
      { url: "/api/capability/appointments/disciplines/5", method: "PUT", body: { employeeId: 2 } },
      { url: "/api/capability/appointments/mobility", method: "PUT", body: { employeeIds: [2] } },
    ]);
    expect(
      fetchMock.mock.calls.some(
        (call: unknown[]) =>
          call[0] === "/api/admin" || String(call[0]).includes("/appointments/teams")
      )
    ).toBe(false);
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
                ? { disciplineLeads: [], teamLeads: [], mobilityCoordinatorIds: [] }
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
  it("configures explicit appointments without showing private assessment content", async () => {
    let appointed = false;
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      actor: { ...context, canManageSettings: true },
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          appointed = true;
          return response(null, 204);
        }
        if (url.endsWith("/candidates")) return response([{ id: 2, name: "Current Lead" }]);
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/directory")
              ? [
                  {
                    id: 2,
                    firstName: "Current",
                    lastName: "Lead",
                    team: null,
                    role: null,
                    awards: [],
                  },
                ]
              : url === "/api/admin"
                ? { teams: [{ id: 8, name: "Platform" }] }
                : url.endsWith("/appointments")
                  ? {
                      disciplineLeads: [{ disciplineId: 5, employeeId: appointed ? null : 2 }],
                      teamLeads: [],
                      mobilityCoordinatorIds: [],
                    }
                  : url.endsWith("/context")
                    ? { ...context, canManageSettings: true }
                    : []
        );
      },
    });
    expect(wrapper.get('select[aria-label="Lead · Software"]').element).toHaveProperty(
      "value",
      "1"
    );
    await wrapper.find('select[aria-label="Lead · Software"]').setValue("0");
    await press(wrapper, "Save lead · Software");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/appointments/disciplines/5",
        method: "PUT",
        body: { employeeId: null },
      },
    ]);
    expect(fetchMock.mock.calls.some((c) => c[0] === "/api/capability/context")).toBe(true);
    expect(fetchMock.mock.calls.some((c) => /review|assessment|\/me$/.test(String(c[0])))).toBe(
      false
    );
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
                ? { disciplineLeads: [], teamLeads: [], mobilityCoordinatorIds: [] }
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
