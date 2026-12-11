import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Frameworks from "@/pages/capability/Frameworks.vue";
import FrameworkEditor from "@/components/capability/FrameworkEditor.vue";
import CapabilityAppointments from "@/components/capability/CapabilityAppointments.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import type { CapabilityCriterion, CapabilityScale } from "@nlistly/shared";
import { catalogue, context, framework, mountPage, press, response, writes } from "./helpers";
export const scale: CapabilityScale = {
  id: 20,
  revision: 1,
  state: "published",
  levels: framework.levels,
  version: 2,
  publishedAt: "2026-11-01",
};
export const criterion: CapabilityCriterion = {
  id: 30,
  disciplineId: 5,
  code: "DELIVERY",
  name: "Delivery",
  description: "Deliver safely",
  scaleVersionId: 20,
  anchors: framework.criteria[0]!.anchors,
  revision: 1,
  version: 7,
  archivedAt: null,
};
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
describe("Framework governance", () => {
  it("refreshes setup when switching from published expectations to authoring on the same component", async () => {
    const { wrapper, router, fetchMock } = await mountPage(Frameworks, {
      path: "/capability/frameworks",
      actor: { ...context, disciplineIds: [5] },
      routes: [
        { path: "/capability/frameworks", component: Frameworks, props: { readOnly: true } },
        { path: "/capability/discipline/expectations", component: Frameworks },
      ],
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : []),
    });
    await router.push("/capability/discipline/expectations");
    await flushPromises();
    expect(wrapper.text()).toContain("Publish an organisation proficiency scale");
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/scales/published"))).toBe(true);
    await router.push("/capability/frameworks");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Set expectations");
    expect(wrapper.text()).not.toContain("Reusable criteria library");
  });
  it("keeps the public expectations view read-only and does not load setup or authoring", async () => {
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      path: "/capability/frameworks",
      routes: [
        { path: "/capability/frameworks", component: Frameworks, props: { readOnly: true } },
      ],
      actor: { ...context, disciplineIds: [5], canManageSettings: true },
      sessionRole: "admin",
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : []),
    });
    expect(wrapper.text()).toContain("Published revision 1");
    expect(wrapper.text()).not.toContain("Scale and authoring setup");
    expect(wrapper.text()).not.toContain("Edit expectations");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/capability/catalogue"]);
  });
  it("retries failed scale discovery without claiming a scale is missing or mounting settings", async () => {
    let unavailable = true;
    const { wrapper, router, fetchMock } = await mountPage(Frameworks, {
      path: "/capability/discipline/expectations",
      routes: [
        { path: "/capability/discipline/expectations", component: Frameworks },
        { path: "/capability/frameworks", component: Frameworks, props: { readOnly: true } },
      ],
      actor: { ...context, canManageSettings: true },
      fetch: (url) =>
        url.endsWith("/scales/published") && unavailable
          ? response({ error: "Setup lookup unavailable" }, 500)
          : response(
              url.endsWith("/catalogue")
                ? catalogue
                : url.endsWith("/appointments/candidates")
                  ? [{ id: 2, name: "Morgan Lead" }]
                  : url.endsWith("/appointments")
                    ? {
                        disciplineLeads: [],
                        teamLeads: [],
                        mobilityCoordinatorIds: [],
                        mobilityCoordinators: [],
                      }
                    : url.endsWith("/scales/published")
                      ? [scale]
                      : []
            ),
    });
    expect(wrapper.text()).toContain("Setup lookup unavailable");
    expect(wrapper.text()).not.toContain("Publish an organisation proficiency scale before");
    unavailable = false;
    await router.push("/capability/frameworks");
    await flushPromises();
    await router.push("/capability/discipline/expectations");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Setup lookup unavailable");
    expect(wrapper.text()).not.toContain("Publish an organisation proficiency scale");
    expect(wrapper.find('select[aria-label="Lead · Software"]').exists()).toBe(false);
    expect(
      fetchMock.mock.calls.some((call) => String(call[0]).endsWith("/appointments/candidates"))
    ).toBe(false);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith("/directory"))).toBe(false);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("makes expectations setup actionable for an unappointed administrator without granting authoring", async () => {
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, canManageSettings: true },
      fetch: (url) =>
        response(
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
        ),
    });
    expect(wrapper.text()).toContain("Competency expectations");
    expect(wrapper.text()).toContain("Publish an organisation proficiency scale");
    expect(wrapper.get("tbody").findAll("tr")).toHaveLength(0);
    expect(
      wrapper
        .findAll("button")
        .some((b) => b.text() === "Set expectations" || b.text() === "Edit expectations")
    ).toBe(false);
    expect(wrapper.findComponent(CapabilityAppointments).exists()).toBe(false);
    expect(wrapper.text()).not.toContain("New proficiency scale");
    expect(wrapper.findComponent({ name: "AutocompleteStub" }).exists()).toBe(false);
    expect(
      fetchMock.mock.calls.some((call: unknown[]) =>
        /\/criteria|\/competencies\/\d+\/frameworks|\/reviews/.test(String(call[0]))
      )
    ).toBe(false);
    wrapper.unmount();
  });
  it("publishes a scale on the separate settings page without mounting discipline authoring", async () => {
    let published = false;
    const { wrapper, fetchMock } = await mountPage(CapabilityAppointments, {
      path: "/admin/capability",
      actor: { ...context, canManageSettings: true },
      fetch: (url) => {
        if (url.endsWith("/publish")) {
          published = true;
          return response(scale);
        }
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
              : url.endsWith("/scales")
                ? [{ ...scale, state: published ? "published" : "draft" }]
                : url.endsWith("/scales/published")
                  ? published
                    ? [scale]
                    : []
                  : []
        );
      },
    });
    await press(wrapper, "Edit scale");
    await press(wrapper, "Publish scale revision 1");
    await press(wrapper, "Confirm scale publication");
    expect(wrapper.find('section[aria-label="Expectations setup"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Published");
    expect(
      wrapper
        .findAll("button")
        .some((b) => b.text() === "Set expectations" || b.text() === "Edit expectations")
    ).toBe(false);
    expect(writes(fetchMock)).toEqual([
      { url: "/api/capability/scales/20/publish", method: "POST", body: { version: 2 } },
    ]);
    wrapper.unmount();
  });
  it("starts missing expectations from the competency row for a baseline-user discipline lead", async () => {
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        response(
          url.endsWith("/catalogue") ? catalogue : url.endsWith("/scales/published") ? [scale] : []
        ),
    });
    await press(wrapper, "Set expectations");
    expect(wrapper.find('[role="dialog"]').text()).toContain(
      "Set competency expectations · Architect"
    );
    await wrapper.find('select[aria-label="Framework proficiency scale"]').setValue("0");
    expect(wrapper.find('[role="dialog"]').text()).toContain(
      "No active reusable criteria match this scale"
    );
    await press(wrapper, "Create or edit reusable criteria");
    expect(wrapper.find('[role="dialog"]').text()).toContain("Reusable discipline criteria");
    expect(
      fetchMock.mock.calls.some((call: unknown[]) => String(call[0]) === "/api/capability/scales")
    ).toBe(false);
    wrapper.unmount();
  });
  it("creates criteria inside expectation authoring and retains chosen levels across a failed source refresh", async () => {
    let rows: CapabilityCriterion[] = [],
      failSources = false,
      published = false,
      saved = false;
    const draft = {
      id: 41,
      competencyId: 11,
      revision: 1,
      state: "draft",
      snapshot: { ...framework, competencyId: 11, competencyName: "Architect" },
      version: 1,
      publishedAt: null,
    };
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => {
        if (url.endsWith("/catalogue")) return response(catalogue);
        if (url.endsWith("/scales/published")) return response([scale]);
        if (url.endsWith("/criteria")) {
          if (init?.method === "POST") {
            const body = JSON.parse(String(init.body)) as { code: string; name: string };
            rows = [
              ...rows,
              { ...criterion, id: 30 + rows.length, code: body.code, name: body.name },
            ];
            if (rows.length === 2) failSources = true;
            return response(rows.at(-1));
          }
          return failSources
            ? response({ error: "Source refresh unavailable" }, 500)
            : response(rows);
        }
        if (url.endsWith("/publish")) {
          published = true;
          return response({ ...draft, state: "published", version: 2 });
        }
        if (init?.method === "POST") {
          saved = true;
          return response(draft);
        }
        if (url.endsWith("/frameworks/41"))
          return response({
            ...draft,
            state: published ? "published" : "draft",
            version: published ? 2 : 1,
          });
        return response(url.includes("/competencies/11/") && saved ? [draft] : []);
      },
    });
    await press(wrapper, "Set expectations");
    const editor = wrapper.findComponent(FrameworkEditor);
    await editor.find('select[aria-label="Framework proficiency scale"]').setValue("0");
    await press(editor, "Create or edit reusable criteria");
    for (const name of ["Delivery", "Collaboration"]) {
      await press(editor, "Add criterion");
      await editor.find('input[aria-label="Stable code"]').setValue(name.toUpperCase());
      await editor.find('input[aria-label="Criterion name"]').setValue(name);
      expect(
        editor.find('select[aria-label="Published proficiency scale"]').element
      ).toHaveProperty("value", "0");
      await editor.find('input[aria-label="Anchor · Supported"]').setValue("With guidance");
      await editor
        .find('input[aria-label="Anchor · Independent"]')
        .setValue("Own delivery end to end");
      await editor.find('form[data-test="criterion-form"]').trigger("submit");
      await flushPromises();
      if (name === "Delivery") {
        await press(editor, "Back to criterion selection");
        await editor.find('[aria-label="Include DELIVERY: Delivery"] input').setValue(true);
        await editor
          .find('input[aria-label="Expected proficiency · DELIVERY: Delivery"]')
          .setValue("2");
        await press(editor, "Create or edit reusable criteria");
      }
    }
    await press(editor, "Back to criterion selection");
    expect(editor.text()).toContain("Source refresh unavailable");
    expect(
      editor.find('input[aria-label="Expected proficiency · DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "2");
    failSources = false;
    await press(editor, "Refresh and compare");
    expect(editor.find('[aria-label="Include DELIVERY: Delivery"] input').element).toHaveProperty(
      "checked",
      true
    );
    await editor.find('[aria-label="Include COLLABORATION: Collaboration"] input').setValue(false);
    await press(editor, "Save draft");
    expect(writes(fetchMock).at(-1)).toEqual({
      url: "/api/capability/competencies/11/frameworks",
      method: "POST",
      body: { scaleVersionId: 20, criteria: [{ criterionId: 30, targetRank: 2 }] },
    });
    expect(editor.text()).toContain("Own delivery end to end");
    await press(editor, "Review and publish");
    await press(editor, "Publish revision 1");
    await press(editor, "Confirm publication");
    expect(writes(fetchMock).at(-1)).toEqual({
      url: "/api/capability/frameworks/41/publish",
      method: "POST",
      body: { version: 1 },
    });
    expect(
      fetchMock.mock.calls.some((call: unknown[]) => String(call[0]) === "/api/capability/scales")
    ).toBe(false);
    wrapper.unmount();
  });
  it("creates complete reusable anchors and explicitly archives without deleting history", async () => {
    let rows: CapabilityCriterion[] = [];
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => {
        if (init?.method === "POST") {
          rows = url.endsWith("/archive")
            ? [{ ...criterion, archivedAt: "2026-11-09", version: 8 }]
            : [criterion];
          return response(rows[0]);
        }
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/scales/published")
              ? [scale]
              : url.endsWith("/criteria")
                ? rows
                : []
        );
      },
    });
    await press(wrapper, "Add criterion");
    await wrapper.find('input[aria-label="Stable code"]').setValue("DELIVERY");
    await wrapper.find('input[aria-label="Criterion name"]').setValue("Delivery");
    await wrapper.find('select[aria-label="Published proficiency scale"]').setValue("0");
    await wrapper.find('form[data-test="criterion-form"]').trigger("submit");
    await flushPromises();
    expect(writes(fetchMock)).toEqual([]);
    await wrapper.find('input[aria-label="Anchor · Supported"]').setValue("With guidance");
    await wrapper
      .find('input[aria-label="Anchor · Independent"]')
      .setValue("Own delivery end to end");
    await wrapper.find('form[data-test="criterion-form"]').trigger("submit");
    await flushPromises();
    expect(writes(fetchMock)[0]).toEqual({
      url: "/api/capability/disciplines/5/criteria",
      method: "POST",
      body: {
        code: "DELIVERY",
        name: "Delivery",
        description: "",
        scaleVersionId: 20,
        anchors: criterion.anchors,
      },
    });
    await press(wrapper, "Edit criterion");
    await press(wrapper, "Archive criterion");
    await wrapper
      .findAll("button")
      .filter((b) => b.text() === "Archive criterion")
      .at(-1)!
      .trigger("click");
    await flushPromises();
    expect(writes(fetchMock).at(-1)).toEqual({
      url: "/api/capability/criteria/30/archive",
      method: "POST",
      body: { version: 7 },
    });
    expect(wrapper.text()).toContain("Archived");
    wrapper.unmount();
  });
  it("retires an explicitly confirmed published version without revoking awards or rewriting snapshots", async () => {
    let retired = false;
    const published = {
      id: 41,
      competencyId: 10,
      revision: 2,
      state: "published",
      snapshot: framework,
      version: 4,
      publishedAt: "2026-11-01",
    };
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) => {
        if (url.endsWith("/retire")) {
          retired = true;
          return response({ ...published, state: "retired", version: 5 });
        }
        return response(
          url.endsWith("/catalogue")
            ? {
                ...catalogue,
                competencies: catalogue.competencies.map((c) =>
                  retired && c.id === 10 ? { ...c, framework: null } : c
                ),
              }
            : url.endsWith("/scales/published")
              ? [scale]
              : url.endsWith("/criteria")
                ? [criterion]
                : url.endsWith("/frameworks/41")
                  ? {
                      ...published,
                      state: retired ? "retired" : "published",
                      version: retired ? 5 : 4,
                    }
                  : url.includes("/competencies/10/")
                    ? [published]
                    : []
        );
      },
    });
    await press(wrapper, "Edit expectations");
    await press(wrapper, "Retire revision 2");
    expect(writes(fetchMock)).toEqual([]);
    await press(wrapper, "Confirm retirement");
    expect(writes(fetchMock)).toEqual([
      { url: "/api/capability/frameworks/41/retire", method: "POST", body: { version: 4 } },
    ]);
    expect(wrapper.text()).toContain("Saved retired revision 2");
    wrapper.unmount();
  });
  it("retains unsaved criterion text but disables authoring after appointment removal", async () => {
    const { wrapper, capability } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/scales/published")
              ? [scale]
              : url.endsWith("/criteria")
                ? [criterion]
                : []
        ),
    });
    await press(wrapper, "Edit criterion");
    await wrapper.find('input[aria-label="Criterion name"]').setValue("Unsaved source text");
    capability.context.value = { ...context, disciplineIds: [] };
    await flushPromises();
    expect(wrapper.find('input[aria-label="Criterion name"]').element).toHaveProperty(
      "value",
      "Unsaved source text"
    );
    expect(wrapper.find('input[aria-label="Criterion name"]').attributes("disabled")).toBeDefined();
    expect(
      wrapper
        .findAll("button")
        .find((b) => b.text() === "Save criterion")
        ?.attributes("disabled")
    ).toBeDefined();
    wrapper.unmount();
  });
  it("compares a changed criterion version without discarding entered anchors", async () => {
    let changed = false;
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => {
        if (init?.method === "PUT") {
          changed = true;
          return response({ error: "Criterion changed", code: "stale_version" }, 409);
        }
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/scales/published")
              ? [scale]
              : url.endsWith("/criteria")
                ? [
                    {
                      ...criterion,
                      version: changed ? 8 : 7,
                      name: changed ? "Latest stored name" : "Delivery",
                    },
                  ]
                : []
        );
      },
    });
    await press(wrapper, "Edit criterion");
    await wrapper.find('input[aria-label="Criterion name"]').setValue("My unsaved name");
    await wrapper.find('form[data-test="criterion-form"]').trigger("submit");
    await flushPromises();
    await press(wrapper, "Compare latest criterion");
    expect(wrapper.text()).toContain("Latest stored name");
    expect(wrapper.find('input[aria-label="Criterion name"]').element).toHaveProperty(
      "value",
      "My unsaved name"
    );
    await press(wrapper, "Keep criterion edits with refreshed version");
    await wrapper.find('form[data-test="criterion-form"]').trigger("submit");
    await flushPromises();
    expect(writes(fetchMock).at(-1)?.body.version).toBe(8);
    wrapper.unmount();
  });
  it("does not repeat a successful publication when canonical refresh fails", async () => {
    let posted = false;
    const draft = {
      id: 41,
      competencyId: 10,
      revision: 2,
      state: "draft",
      snapshot: framework,
      version: 9,
      publishedAt: null,
    };
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) => {
        if (url.endsWith("/publish")) {
          posted = true;
          return response({ ...draft, state: "published", version: 10 });
        }
        if (url.endsWith("/frameworks/41"))
          return response({ error: "Read unavailable", code: "capability_unavailable" }, 500);
        return response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/scales/published")
              ? [scale]
              : url.endsWith("/criteria")
                ? [criterion]
                : url.includes("/competencies/10/")
                  ? [draft]
                  : []
        );
      },
    });
    await press(wrapper, "Edit expectations");
    await press(wrapper, "Review and publish");
    await press(wrapper, "Publish revision 2");
    await press(wrapper, "Confirm publication");
    expect(posted).toBe(true);
    expect(wrapper.findAll("button").some((b) => b.text() === "Confirm publication")).toBe(false);
    expect(writes(fetchMock)).toHaveLength(1);
    wrapper.unmount();
  });
  it("scopes discipline expectations and editing to current appointments", async () => {
    for (const actor of [
      context,
      { ...context, canManageSettings: true },
      { ...context, disciplineIds: [5] },
    ]) {
      const { wrapper, fetchMock } = await mountPage(Frameworks, {
        path: "/capability/discipline/expectations",
        actor,
        fetch: (url) =>
          response(
            url.endsWith("/catalogue")
              ? catalogue
              : url.endsWith("/scales/published")
                ? [scale]
                : url.endsWith("/criteria")
                  ? [criterion]
                  : []
          ),
      });
      expect(wrapper.get("table").text().includes("Published revision 1")).toBe(
        actor.disciplineIds.includes(5)
      );
      expect(wrapper.findAll("button").some((b) => b.text() === "Edit expectations")).toBe(
        actor.disciplineIds.includes(5)
      );
      expect(
        fetchMock.mock.calls.some((c) => String(c[0]).includes("/disciplines/5/criteria"))
      ).toBe(actor.disciplineIds.includes(5));
      expect(wrapper.find("table").exists()).toBe(true);
      wrapper.unmount();
    }
  });
  it("edits reusable anchored criteria using stable codes and criterion versions", async () => {
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) =>
        response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/scales/published")
              ? [scale]
              : url.endsWith("/criteria")
                ? [criterion]
                : init?.method === "PUT"
                  ? { ...criterion, name: "Safe delivery", version: 8 }
                  : []
        ),
    });
    await press(wrapper, "Edit criterion");
    expect(wrapper.find('input[aria-label="Stable code"]').attributes("disabled")).toBeDefined();
    await wrapper.find('input[aria-label="Criterion name"]').setValue("Safe delivery");
    await wrapper.find('form[data-test="criterion-form"]').trigger("submit");
    await flushPromises();
    expect(writes(fetchMock)).toContainEqual({
      url: "/api/capability/criteria/30",
      method: "PUT",
      body: {
        code: "DELIVERY",
        name: "Safe delivery",
        description: "Deliver safely",
        scaleVersionId: 20,
        anchors: criterion.anchors,
        version: 7,
      },
    });
    expect(wrapper.findAll("table").length).toBeGreaterThan(0);
    wrapper.unmount();
  });
  it("previews and publishes an immutable framework revision", async () => {
    let published = false;
    const draft = {
      id: 41,
      competencyId: 10,
      revision: 2,
      state: "draft",
      snapshot: framework,
      version: 9,
      publishedAt: null,
    };
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) => {
        if (url.endsWith("/catalogue")) return response(catalogue);
        if (url.endsWith("/scales/published")) return response([scale]);
        if (url.endsWith("/criteria")) return response([criterion]);
        if (url.endsWith("/publish")) {
          published = true;
          return response({ ...draft, state: "published", version: 10 });
        }
        if (url.endsWith("/frameworks/41"))
          return response({
            ...draft,
            state: published ? "published" : "draft",
            version: published ? 10 : 9,
          });
        return response(url.includes("/competencies/10/") ? [draft] : []);
      },
    });
    await press(wrapper, "Edit expectations");
    await press(wrapper, "Review and publish");
    expect(wrapper.text()).toContain("Pinned criterion revision 1");
    expect(wrapper.text()).toContain("Own delivery end to end");
    await press(wrapper, "Publish revision 2");
    expect(writes(fetchMock)).toEqual([]);
    await press(wrapper, "Confirm publication");
    expect(writes(fetchMock)).toEqual([
      { url: "/api/capability/frameworks/41/publish", method: "POST", body: { version: 9 } },
    ]);
    expect(wrapper.text()).toContain("Published content is immutable");
    expect(
      wrapper
        .get('input[aria-label="Expected proficiency · DELIVERY: Delivery"]')
        .attributes("readonly")
    ).toBeDefined();
    wrapper.unmount();
  });
  it("requires explicit per-criterion targets before saving a new trusted preview", async () => {
    const draft = {
      id: 41,
      competencyId: 10,
      revision: 1,
      state: "draft",
      snapshot: framework,
      version: 1,
      publishedAt: null,
    };
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) =>
        response(
          url.endsWith("/catalogue")
            ? catalogue
            : url.endsWith("/scales/published")
              ? [scale]
              : url.endsWith("/criteria")
                ? [criterion]
                : url.endsWith("/frameworks/41") || init?.method === "POST"
                  ? draft
                  : []
        ),
    });
    await press(wrapper, "Edit expectations");
    await wrapper.find('select[aria-label="Framework proficiency scale"]').setValue("0");
    await wrapper.find('[aria-label="Include DELIVERY: Delivery"] input').setValue(true);
    await press(wrapper, "Save draft");
    expect(writes(fetchMock)).toEqual([]);
    expect(wrapper.text()).toContain("explicit target level");
    await wrapper
      .find('input[aria-label="Expected proficiency · DELIVERY: Delivery"]')
      .setValue("2");
    await press(wrapper, "Save draft");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/competencies/10/frameworks",
        method: "POST",
        body: { scaleVersionId: 20, criteria: [{ criterionId: 30, targetRank: 2 }] },
      },
    ]);
    await press(wrapper, "Review and publish");
    expect(wrapper.text()).toContain("Saved draft revision 1");
    wrapper.unmount();
  });
  it("preserves selections and blocks publication after source_changed until an explicit compare rebuild", async () => {
    let updated = false;
    const draft = {
      id: 41,
      competencyId: 10,
      revision: 2,
      state: "draft",
      snapshot: framework,
      version: 9,
      publishedAt: null,
    };
    const { wrapper, fetchMock } = await mountPage(Frameworks, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => {
        if (url.endsWith("/catalogue")) return response(catalogue);
        if (url.endsWith("/scales/published")) return response([scale]);
        if (url.endsWith("/criteria"))
          return response([
            { ...criterion, description: updated ? "Changed source" : "Deliver safely" },
          ]);
        if (url.endsWith("/publish")) {
          updated = true;
          return response({ error: "Definitions changed", code: "source_changed" }, 409);
        }
        if (init?.method === "PUT") return response({ ...draft, version: 10 });
        if (url.endsWith("/frameworks/41")) return response({ ...draft, version: 10 });
        return response(url.includes("/competencies/10/") ? [draft] : []);
      },
    });
    await press(wrapper, "Edit expectations");
    await press(wrapper, "Review and publish");
    await press(wrapper, "Publish revision 2");
    await press(wrapper, "Confirm publication");
    expect(wrapper.findAll('[role="dialog"]').at(-1)?.text()).toContain("Definitions changed");
    await press(wrapper, "Cancel");
    expect(
      wrapper
        .findAll("button")
        .find((b) => b.text() === "Publish revision 2")
        ?.attributes("disabled")
    ).toBeDefined();
    await press(wrapper, "Refresh and compare");
    expect(wrapper.text()).toContain("Changed source");
    expect(
      wrapper.find('input[aria-label="Expected proficiency · DELIVERY: Delivery"]').element
    ).toHaveProperty("value", "2");
    await press(wrapper, "Keep selections and rebuild preview");
    expect(writes(fetchMock).at(-1)).toEqual({
      url: "/api/capability/frameworks/41",
      method: "PUT",
      body: { scaleVersionId: 20, criteria: [{ criterionId: 30, targetRank: 2 }], version: 10 },
    });
    wrapper.unmount();
  });
});
