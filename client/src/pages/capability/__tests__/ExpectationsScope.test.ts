import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Frameworks from "@/pages/capability/Frameworks.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { catalogue, context, mountPage, press, response, writes } from "./helpers";

const all = {
  ...catalogue,
  disciplines: [...catalogue.disciplines, { id: 6, name: "Design" }, { id: 7, name: "Commercial" }],
  competencies: [
    ...catalogue.competencies,
    { id: 12, name: "Designer", disciplineId: 6, framework: null },
    { id: 13, name: "Buyer", disciplineId: 7, framework: null },
  ],
};
const fetchFixture = (url: string) => response(url.endsWith("/catalogue") ? all : []);
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Discipline expectations scope", () => {
  it("reconciles selected filters when appointments change and hides stale scope", async () => {
    const { wrapper, capability } = await mountPage(Frameworks, {
      path: "/capability/discipline/expectations",
      actor: { ...context, disciplineIds: [5] },
      fetch: fetchFixture,
    });
    await wrapper.get('select[aria-label="Discipline"]').setValue("0");
    await wrapper.get('select[aria-label="Qualification"]').setValue("0");
    capability.context.value = { ...context, disciplineIds: [6] };
    await flushPromises();
    expect(
      wrapper
        .get("table")
        .findAll("tbody tr")
        .map((row) => row.findAll("td")[0]!.text())
    ).toEqual(["Designer"]);
    capability.error.value = "Appointment check failed";
    await flushPromises();
    expect(wrapper.get("table").findAll("tbody tr")).toHaveLength(0);
    capability.error.value = "";
    await flushPromises();
    expect(wrapper.get("table").text()).toContain("Designer");
    wrapper.unmount();
  });

  it("retains the complete read-only public catalogue", async () => {
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      path: "/capability/frameworks",
      actor: { ...context, disciplineIds: [5] },
      fetch: fetchFixture,
      routes: [
        { path: "/capability/frameworks", component: Frameworks, props: { readOnly: true } },
      ],
    });
    expect(wrapper.get("table").findAll("tbody tr")).toHaveLength(all.competencies.length);
    expect(wrapper.get('select[aria-label="Discipline"]').findAll("option")).toHaveLength(
      all.disciplines.length
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/catalogue"]);
    wrapper.unmount();
  });

  it("does not use administrator status as a discipline appointment", async () => {
    const { wrapper } = await mountPage(Frameworks, {
      path: "/capability/discipline/expectations",
      actor: { ...context, canManageSettings: true },
      sessionRole: "admin",
      fetch: fetchFixture,
    });
    expect(wrapper.get("table").findAll("tbody tr")).toHaveLength(0);
    expect(wrapper.get('select[aria-label="Qualification"]').findAll("option")).toHaveLength(0);
    wrapper.unmount();
  });
  it.each([
    { disciplineIds: [5], names: ["Engineer", "Architect"], disciplines: ["Software"] },
    {
      disciplineIds: [5, 6],
      names: ["Engineer", "Architect", "Designer"],
      disciplines: ["Software", "Design"],
    },
  ])(
    "limits the table, count and filters to appointments $disciplineIds",
    async ({ disciplineIds, names, disciplines }) => {
      const { wrapper, fetchMock } = await mountPage(Frameworks, {
        path: "/capability/discipline/expectations",
        actor: { ...context, disciplineIds },
        fetch: fetchFixture,
      });
      const rowNames = () =>
        wrapper
          .get("table")
          .findAll("tbody tr")
          .map((row) => row.findAll("td")[0]!.text());
      expect(rowNames()).toEqual(names);
      expect(wrapper.text()).toContain(`Showing ${names.length} of ${names.length} qualifications`);
      expect(
        wrapper
          .get('select[aria-label="Discipline"]')
          .findAll("option")
          .map((option) => option.text())
      ).toEqual(disciplines);
      expect(
        wrapper
          .get('select[aria-label="Qualification"]')
          .findAll("option")
          .map((option) => option.text())
      ).toEqual(names);
      await wrapper.get('input[aria-label="Search qualifications"]').setValue("Buyer");
      expect(rowNames()).toEqual([]);
      await press(wrapper, "Clear filters");
      expect(rowNames()).toEqual(names);
      expect(
        fetchMock.mock.calls.some(([url]) => url.includes("/competencies/13/frameworks"))
      ).toBe(false);
      expect(writes(fetchMock)).toEqual([]);
      wrapper.unmount();
    }
  );
});
