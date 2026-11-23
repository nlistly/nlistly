import { defineComponent } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import FrameworkEditor from "@/components/capability/FrameworkEditor.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, framework, mountPage, press, response, writes } from "./helpers";

const criteria = [100, 101, 102].map((id) => ({
  id,
  disciplineId: 5,
  code: `C${id}`,
  name: `Criterion ${id}`,
  description: `Details ${id}`,
  scaleVersionId: 20,
  anchors: framework.criteria[0]!.anchors,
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
const saved = {
  id: 40,
  competencyId: 10,
  revision: 1,
  state: "draft",
  version: 1,
  publishedAt: null,
  snapshot: {
    ...framework,
    criteria: [{ ...framework.criteria[0]!, criterionId: 100, targetRank: 2 }],
  },
};
const Host = defineComponent({
  components: { FrameworkEditor },
  template:
    '<FrameworkEditor :competency-id="10" :discipline-id="5" discipline-name="Software" name="Engineer" />',
});
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("Simple criterion sliders", () => {
  it("prefixes criterion list and detail names with the code and a colon", async () => {
    const { wrapper } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        response(
          url.endsWith("/criteria") ? criteria : url.endsWith("/scales/published") ? [scale] : []
        ),
    });
    await wrapper.get('select[aria-label="Framework proficiency scale"]').setValue("0");
    const workbench = wrapper.get('[aria-label="Criteria workbench"]');
    expect(workbench.get("tbody tr:first-child button").text()).toBe("C100: Criterion 100");
    expect(wrapper.get('[aria-label="Selected criterion"] h3').text()).toBe("C100: Criterion 100");
    wrapper.unmount();
  });

  it("defaults new criteria to included without inventing levels or re-enabling explicit exclusions", async () => {
    const rows = [...criteria];
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        response(
          url.endsWith("/criteria") ? rows : url.endsWith("/scales/published") ? [scale] : []
        ),
    });
    await wrapper.get('select[aria-label="Framework proficiency scale"]').setValue("0");
    for (const criterion of criteria) {
      expect(
        wrapper.get(`[aria-label="Include ${criterion.code}: ${criterion.name}"] input`).element
      ).toHaveProperty("checked", true);
      expect(
        wrapper.get(
          `input[aria-label="Expected proficiency · ${criterion.code}: ${criterion.name}"]`
        ).element
      ).toHaveProperty("value", "0");
    }
    await press(wrapper, "Save draft");
    expect(writes(fetchMock)).toEqual([]);
    expect(wrapper.text()).toContain("explicit target level");
    await wrapper.get('[aria-label="Include C102: Criterion 102"] input').setValue(false);
    await wrapper
      .get('input[aria-label="Expected proficiency · C100: Criterion 100"]')
      .setValue("1");
    rows.push({ ...criteria[0]!, id: 103, code: "C103", name: "Criterion 103" });
    await press(wrapper, "Refresh and compare");
    expect(wrapper.get('[aria-label="Include C103: Criterion 103"] input').element).toHaveProperty(
      "checked",
      true
    );
    expect(wrapper.get('[aria-label="Include C102: Criterion 102"] input').element).toHaveProperty(
      "checked",
      false
    );
    expect(
      wrapper.get('input[aria-label="Expected proficiency · C100: Criterion 100"]').element
    ).toHaveProperty("value", "1");
    wrapper.unmount();
  });
  it("lists every criterion with a slider and toggle, preserves saved exclusions, and follows the active row", async () => {
    const { wrapper, fetchMock } = await mountPage(Host, {
      actor: { ...context, disciplineIds: [5] },
      fetch: (url) =>
        response(
          url.endsWith("/criteria")
            ? criteria
            : url.endsWith("/scales/published")
              ? [scale]
              : [saved]
        ),
    });
    const workbench = wrapper.get('[aria-label="Criteria workbench"]');
    expect(wrapper.get('[data-test="framework-setup"]').attributes("open")).toBeUndefined();
    expect(workbench.findAll("thead th").map((th) => th.text())).toEqual([
      "Criterion",
      "Included",
      "Expected level",
    ]);
    expect(workbench.findAll('input[type="range"]')).toHaveLength(3);
    expect(workbench.find("select").exists()).toBe(false);
    expect(workbench.find('input[aria-label="Search criteria"]').exists()).toBe(false);
    expect(workbench.text()).not.toContain("Include selected");
    expect(
      wrapper.get('input[aria-label="Expected proficiency · C100: Criterion 100"]').element
    ).toHaveProperty("value", "2");
    expect(wrapper.get('[aria-label="Include C101: Criterion 101"] input').element).toHaveProperty(
      "checked",
      false
    );
    expect(
      wrapper
        .get('input[aria-label="Expected proficiency · C101: Criterion 101"]')
        .attributes("disabled")
    ).toBeDefined();
    await wrapper.get('[aria-label="Include C101: Criterion 101"] input').setValue(true);
    await wrapper
      .get('input[aria-label="Expected proficiency · C101: Criterion 101"]')
      .setValue("1");
    expect(wrapper.get('[aria-label="Selected criterion"]').text()).toContain("Details 101");
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
});
