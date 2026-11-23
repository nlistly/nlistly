import { defineComponent } from "vue";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import FrameworkEditor from "@/components/capability/FrameworkEditor.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, framework, mountPage, press, response, writes } from "./helpers";

const criteria = Array.from({ length: 30 }, (_, i) => ({
  id: 100 + i,
  disciplineId: 5,
  code: `C${i + 1}`,
  name: `Criterion ${String(i + 1).padStart(2, "0")}`,
  description: `Description for criterion ${i + 1}`,
  scaleVersionId: 20,
  anchors: [
    { rank: 1, text: `Guided behaviour ${i + 1}` },
    { rank: 2, text: `Independent behaviour ${i + 1}` },
  ],
  revision: 1,
  version: 1,
  archivedAt: null,
}));
const scale = {
  id: 20,
  revision: 1,
  state: "published",
  levels: framework.levels,
  version: 1,
  publishedAt: "2026-11-01",
};
const draft = {
  id: 40,
  competencyId: 10,
  revision: 2,
  state: "draft",
  version: 1,
  publishedAt: null,
  snapshot: {
    ...framework,
    criteria: criteria.slice(0, 2).map((c) => ({
      criterionId: c.id,
      criterionRevision: 1,
      code: c.code,
      name: c.name,
      description: c.description,
      targetRank: 1,
      anchors: c.anchors,
    })),
  },
};
const Host = defineComponent({
  components: { FrameworkEditor },
  template:
    '<FrameworkEditor :competency-id="10" :discipline-id="5" discipline-name="Software" name="Engineer" />',
});
function fetchFixture(url: string) {
  return response(
    url.endsWith("/scales/published")
      ? [scale]
      : url.endsWith("/criteria")
        ? criteria
        : url.endsWith("/frameworks/40")
          ? draft
          : [draft]
  );
}
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Criteria workbench", () => {
  it("saves an inline definition without saving or discarding competency selections", async () => {
    let rows = structuredClone(criteria);
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => {
        if (url.endsWith("/criteria/129") && init?.method === "PUT") {
          const body = JSON.parse(String(init.body));
          rows = rows.map((c) => (c.id === 129 ? { ...c, ...body, revision: 2, version: 2 } : c));
          return response(rows.find((c) => c.id === 129));
        }
        return url.endsWith("/criteria") ? response(rows) : fetchFixture(url);
      },
    });
    await wrapper.get('input[aria-label="Expected proficiency · C1: Criterion 01"]').setValue("2");
    await press(wrapper, "C30: Criterion 30");
    await press(wrapper, "Edit reusable definition");
    await wrapper.get('input[aria-label="Criterion name"]').setValue("Revised definition");
    await wrapper.get('form[data-test="criterion-form"]').trigger("submit");
    await flushPromises();
    await press(wrapper, "Back to criterion selection");
    expect(wrapper.get('[aria-label="Criteria workbench"]').text()).toContain("Revised definition");
    expect(wrapper.text()).toContain("Criteria changed");
    expect(
      wrapper.get('input[aria-label="Expected proficiency · C1: Criterion 01"]').element
    ).toHaveProperty("value", "2");
    expect(writes(fetchMock)).toHaveLength(1);
    expect(writes(fetchMock)[0]).toMatchObject({
      url: "/api/capability/criteria/129",
      method: "PUT",
      body: { name: "Revised definition", version: 1 },
    });
    wrapper.unmount();
  });

  it("blocks leaving during a definition write and retains its edits after a stale response", async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper, router, fetchMock } = await mountPage(Host, {
      path: "/workbench",
      routes: [
        { path: "/workbench", component: Host },
        { path: "/outside", component: { template: "<p>Outside</p>" } },
      ],
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => (init?.method === "PUT" ? pending : fetchFixture(url)),
    });
    await press(wrapper, "Edit reusable definition");
    await wrapper.get('input[aria-label="Criterion name"]').setValue("Keep these edits");
    await wrapper.get('form[data-test="criterion-form"]').trigger("submit");
    await wrapper.get('form[data-test="criterion-form"]').trigger("submit");
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/workbench");
    expect(writes(fetchMock)).toHaveLength(1);
    finish(response({ error: "Definition changed", code: "stale_version" }, 409));
    await flushPromises();
    expect(wrapper.get('input[aria-label="Criterion name"]').element).toHaveProperty(
      "value",
      "Keep these edits"
    );
    expect(wrapper.get('[aria-label="Reusable criterion editor"]').text()).toContain(
      "Definition changed"
    );
    await router.push("/outside");
    expect(router.currentRoute.value.path).toBe("/workbench");
    wrapper.unmount();
  });

  it("excludes a criterion without archiving its reusable definition", async () => {
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: fetchFixture,
    });
    await wrapper.get('[aria-label="Include C1: Criterion 01"] input').setValue(false);
    expect(writes(fetchMock)).toEqual([]);
    await press(wrapper, "Save draft");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/frameworks/40",
        method: "PUT",
        body: { version: 1, scaleVersionId: 20, criteria: [{ criterionId: 101, targetRank: 1 }] },
      },
    ]);
    wrapper.unmount();
  });
  it("edits reusable definitions inline and protects both definition and competency drafts", async () => {
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: fetchFixture,
    });
    await wrapper.get('input[aria-label="Expected proficiency · C1: Criterion 01"]').setValue("2");
    await press(wrapper, "C30: Criterion 30");
    await press(wrapper, "Edit reusable definition");
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(1);
    expect(wrapper.get('[aria-label="Reusable criterion editor"]').isVisible()).toBe(true);
    expect(wrapper.get('input[aria-label="Criterion name"]').element).toHaveProperty(
      "value",
      "Criterion 30"
    );
    await wrapper.get('input[aria-label="Criterion name"]').setValue("An unsaved definition");
    expect(
      wrapper
        .findAll("button")
        .find((b) => b.text() === "Back to criterion selection")!
        .attributes("disabled")
    ).toBeDefined();
    await press(wrapper, "Back to library");
    await press(wrapper, "Discard criterion changes");
    await press(wrapper, "Back to criterion selection");
    expect(wrapper.get('[aria-label="Selected criterion"]').text()).toContain("Criterion 30");
    expect(
      wrapper.get('input[aria-label="Expected proficiency · C1: Criterion 01"]').element
    ).toHaveProperty("value", "2");
    expect(wrapper.text()).toContain("Unsaved changes");
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("keeps the saved preview separate and publishes only after review and confirmation", async () => {
    let published = false;
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url, init) => {
        if (url.endsWith("/publish") && init?.method === "POST") published = true;
        if (url.endsWith("/publish") || url.endsWith("/frameworks/40"))
          return response({
            ...draft,
            state: published ? "published" : "draft",
            version: published ? 2 : 1,
          });
        return fetchFixture(url);
      },
    });
    expect(wrapper.find('[data-test="framework-preview"]').exists()).toBe(false);
    await press(wrapper, "Review and publish");
    expect(wrapper.get('[data-test="framework-preview"]').isVisible()).toBe(true);
    const preview = wrapper.get('[data-test="framework-preview"]');
    expect(preview.findAll("details")).toHaveLength(0);
    expect(preview.findAll('input[type="range"]')).toHaveLength(2);
    expect(
      preview
        .get('input[aria-label="Expected proficiency · C1: Criterion 01"]')
        .attributes("readonly")
    ).toBeDefined();
    expect(preview.text()).toContain("Guided behaviour 1");
    expect(preview.text()).not.toContain("Independent behaviour 1");
    expect(writes(fetchMock)).toEqual([]);
    await press(wrapper, "Publish revision 2");
    expect(writes(fetchMock)).toEqual([]);
    await press(wrapper, "Confirm publication");
    expect(writes(fetchMock)).toEqual([
      { url: "/api/capability/frameworks/40/publish", method: "POST", body: { version: 1 } },
    ]);
    expect(wrapper.text()).toContain("Saved published revision 2");
    wrapper.unmount();
  });
  it("includes a criterion once and saves its slider level while preserving existing targets", async () => {
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: fetchFixture,
    });
    await wrapper.get('[aria-label="Include C30: Criterion 30"] input').setValue(true);
    await wrapper.get('[aria-label="Include C30: Criterion 30"] input').setValue(true);
    expect(wrapper.get('[aria-label="Criteria workbench"]').findAll("tbody tr")).toHaveLength(30);
    expect(wrapper.get('[aria-label="Selected criterion"]').text()).toContain("Criterion 30");
    await wrapper.get('input[aria-label="Expected proficiency · C30: Criterion 30"]').setValue("2");
    await press(wrapper, "Save draft");
    expect(writes(fetchMock)[0]).toEqual({
      url: "/api/capability/frameworks/40",
      method: "PUT",
      body: {
        scaleVersionId: 20,
        version: 1,
        criteria: [
          { criterionId: 100, targetRank: 1 },
          { criterionId: 101, targetRank: 1 },
          { criterionId: 129, targetRank: 2 },
        ],
      },
    });
    expect(writes(fetchMock)).toHaveLength(1);
    wrapper.unmount();
  });
  it("uses a full-screen compact list and shows only the selected criterion's descriptions", async () => {
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: fetchFixture,
    });
    expect(wrapper.get('[role="dialog"]').attributes("fullscreen")).toBeDefined();
    const workbench = wrapper.get('[aria-label="Criteria workbench"]');
    expect(workbench.findAll("tbody tr")).toHaveLength(30);
    expect(workbench.text()).toContain("Guided behaviour 1");
    expect(workbench.text()).not.toContain("Guided behaviour 30");
    await press(wrapper, "C30: Criterion 30");
    expect(workbench.text()).toContain("Guided behaviour 30");
    expect(workbench.text()).not.toContain("Guided behaviour 1");
    expect(workbench.findAll("tbody tr")).toHaveLength(30);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
});
