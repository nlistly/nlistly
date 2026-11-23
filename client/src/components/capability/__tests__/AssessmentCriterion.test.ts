import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, ref } from "vue";
import type { AssessmentAnswer } from "@nlistly/shared";
import AssessmentCriterion from "@/components/capability/AssessmentCriterion.vue";
import { components, createVuetify } from "vuetify/dist/vuetify.js";
import { framework, press, stubs as sharedStubs } from "@/pages/capability/__tests__/helpers";

const stubs = {
  ...sharedStubs,
  "v-slider": defineComponent({
    name: "VSlider",
    inheritAttrs: false,
    props: ["modelValue", "min", "max", "step", "disabled", "readonly", "ticks", "valueFormat"],
    emits: ["update:modelValue"],
    template: `<div>
      <input v-bind="$attrs" type="range" :value="modelValue" :min="min" :max="max" :step="step"
        :disabled="disabled" :readonly="readonly" :aria-valuetext="valueFormat({ value: modelValue })"
        @input="$emit('update:modelValue', Number($event.target.value))" />
      <template v-for="(text, value) in ticks" :key="value">
        <slot name="tick-label" :tick="{ value: Number(value), label: text }" />
      </template>
    </div>`,
  }),
};
function render(readonly = false, links: string[] = []) {
  const answer = ref<AssessmentAnswer>({ criterionId: 30, rank: null, narrative: "", links });
  const wrapper = mount(
    defineComponent({
      components: { AssessmentCriterion },
      setup: () => ({ answer, framework, readonly }),
      template:
        '<AssessmentCriterion v-model="answer" :criterion="framework.criteria[0]" :levels="framework.levels" :readonly="readonly" label="Self"/>',
    }),
    { global: { stubs } }
  );
  return { wrapper, answer };
}
describe("Assessment criterion", () => {
  it("uses the code-prefixed criterion name for headings and form accessibility without changing data", () => {
    const criterion = { ...framework.criteria[0]!, code: "DELIVERY" };
    const wrapper = mount(AssessmentCriterion, {
      props: {
        criterion,
        levels: framework.levels,
        modelValue: { criterionId: 30, rank: null, narrative: "", links: [""] },
        label: "Self",
      },
      global: { stubs },
    });
    expect(wrapper.get("h3").text()).toBe("DELIVERY: Delivery");
    expect(wrapper.get("section").attributes("aria-label")).toBe("Self DELIVERY: Delivery");
    expect(wrapper.get('input[type="range"]').attributes("aria-label")).toBe(
      "Self proficiency for DELIVERY: Delivery"
    );
    expect(wrapper.find('[aria-label="Self narrative for DELIVERY: Delivery"]').exists()).toBe(
      true
    );
    expect(
      wrapper.find('[aria-label="Self reference link 1 for DELIVERY: Delivery"]').exists()
    ).toBe(true);
    expect(criterion.name).toBe("Delivery");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    wrapper.unmount();
  });

  it.each([
    { state: "readonly", readonly: true, disabled: false, expectationsOnly: false },
    { state: "busy", readonly: false, disabled: true, expectationsOnly: false },
    { state: "stale context", readonly: false, disabled: true, expectationsOnly: false },
    { state: "published expectations", readonly: false, disabled: false, expectationsOnly: true },
  ])("guards real slider keyboard input while $state", async (guard) => {
    const wrapper = mount(AssessmentCriterion, {
      props: {
        criterion: framework.criteria[0]!,
        levels: framework.levels,
        modelValue: { criterionId: 30, rank: 1, narrative: "Keep evidence", links: [] },
        readonly: guard.readonly,
        disabled: guard.disabled,
        expectationsOnly: guard.expectationsOnly,
      },
      global: {
        plugins: [createVuetify({ components: {} })],
        components: Object.fromEntries(
          Object.entries(components).filter(([name]) => name === "VSlider")
        ),
        stubs: { ...stubs, "v-slider": false },
      },
    });
    const slider = wrapper.get('[role="slider"]');
    const initial = guard.expectationsOnly ? "Independent" : "Supported";
    expect(slider.attributes("aria-valuetext")).toBe(initial);
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
      await slider.trigger("keydown", { key });
      expect(slider.attributes("aria-valuetext")).toBe(initial);
      expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    }
    await wrapper.setProps({ readonly: false, disabled: false, expectationsOnly: false });
    await slider.trigger("keydown", { key: "ArrowRight" });
    expect(wrapper.emitted("update:modelValue")).toEqual([
      [{ criterionId: 30, rank: 2, narrative: "Keep evidence", links: [] }],
    ]);
    wrapper.unmount();
  });
  it.each([false, true])(
    "keeps a labelled target marker fixed independently of the assessed value (readonly: %s)",
    async (readonly) => {
      const wrapper = mount(AssessmentCriterion, {
        props: {
          criterion: framework.criteria[0]!,
          levels: framework.levels,
          modelValue: { criterionId: 30, rank: 1, narrative: "", links: [] },
          readonly,
        },
        global: {
          stubs: {
            ...stubs,
            "v-slider": defineComponent({
              props: ["ticks"],
              template:
                '<div><template v-for="(text, value) in ticks" :key="value"><slot name="tick-label" :tick="{ value: Number(value), label: text }" /></template></div>',
            }),
          },
        },
      });
      const target = wrapper.get('[data-test="assessment-target-tick"]');
      expect(target.text()).toContain("Independent");
      expect(target.text()).toContain("Target");
      expect(target.text()).not.toContain("2");
      await wrapper.setProps({
        modelValue: { criterionId: 30, rank: 2, narrative: "", links: [] },
      });
      expect(wrapper.findAll('[data-test="assessment-target-tick"]')).toHaveLength(1);
      expect(wrapper.get('[data-test="assessment-target-tick"]').text()).toBe(target.text());
      expect(wrapper.emitted("update:modelValue")).toBeUndefined();
      wrapper.unmount();
    }
  );
  it("ignores slider writes when disabled or readonly and rejects ranks outside the pinned scale", async () => {
    const wrapper = mount(AssessmentCriterion, {
      props: {
        criterion: framework.criteria[0]!,
        levels: framework.levels,
        modelValue: { criterionId: 30, rank: 1, narrative: "Keep evidence", links: [] },
        disabled: true,
      },
      global: { stubs },
    });
    const slider = wrapper.findComponent({ name: "VSlider" });
    slider.vm.$emit("update:modelValue", 2);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper.setProps({ disabled: false, readonly: true });
    slider.vm.$emit("update:modelValue", 2);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper.setProps({ readonly: false });
    slider.vm.$emit("update:modelValue", 99);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    wrapper.unmount();
  });
  it("shows published expectations without inventing a personal assessment", () => {
    const wrapper = mount(AssessmentCriterion, {
      props: {
        criterion: framework.criteria[0]!,
        levels: framework.levels,
        modelValue: { criterionId: 30, rank: null, narrative: "", links: [] },
        readonly: true,
        expectationsOnly: true,
      },
      global: { stubs },
    });
    const slider = wrapper.get('input[type="range"]');
    expect(slider.element).toHaveProperty("value", "2");
    expect(slider.attributes("aria-valuetext")).toBe("Independent");
    expect(slider.attributes("readonly")).toBeDefined();
    expect(wrapper.get('[data-test="assessment-target-tick"]').text()).toBe("Independent Target");
    expect(wrapper.text()).toContain("Deliver safely");
    expect(
      wrapper.find('[aria-label="Assessment narrative for DELIVERY: Delivery"]').exists()
    ).toBe(false);
    expect(wrapper.text()).not.toContain("No narrative recorded");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    wrapper.unmount();
  });
  it("uses a slider with explicit unassessed state and selected-level accessible labels", async () => {
    const { wrapper, answer } = render();
    for (const text of ["Deliver safely", "Not assessed", "Independent", "Target"])
      expect(wrapper.text()).toContain(text);
    const slider = wrapper.get('input[type="range"]');
    expect(slider.element).toHaveProperty("value", "0");
    expect(slider.attributes("aria-valuetext")).toBe("Not assessed");
    expect(answer.value.rank).toBeNull();
    expect(wrapper.find('input[type="radio"]').exists()).toBe(false);
    await slider.setValue("1");
    expect(answer.value.rank).toBe(1);
    expect(slider.attributes("aria-valuetext")).toBe("Supported");
    await slider.setValue("2");
    expect(answer.value.rank).toBe(2);
    expect(slider.attributes("aria-valuetext")).toBe("Independent");
    await slider.setValue("0");
    expect(answer.value.rank).toBeNull();
    expect(slider.attributes("aria-valuetext")).toBe("Not assessed");
    await wrapper
      .get('[aria-label="Self narrative for DELIVERY: Delivery"]')
      .setValue("My evidence");
    expect(answer.value.narrative).toBe("My evidence");
    wrapper.unmount();
  });
  it("bounds evidence and rejects unsafe links without rendering HTML or previews", async () => {
    const { wrapper, answer } = render();
    await press(wrapper, "Add reference link");
    await wrapper
      .get('[aria-label="Self reference link 1 for DELIVERY: Delivery"]')
      .setValue("javascript:alert(1)");
    expect(wrapper.find("a").exists()).toBe(false);
    expect(answer.value.links[0]).toBe("javascript:alert(1)");
    expect(
      wrapper.get('[aria-label="Self narrative for DELIVERY: Delivery"]').attributes("maxlength")
    ).toBe("4000");
    expect(
      wrapper
        .get('[aria-label="Self reference link 1 for DELIVERY: Delivery"]')
        .attributes("maxlength")
    ).toBe("2000");
    for (let i = 1; i < 10; i++) await press(wrapper, "Add reference link");
    expect(wrapper.findAll('input[aria-label*="reference link"]')).toHaveLength(10);
    const add = wrapper.findAll("button").find((b) => b.text() === "Add reference link")!;
    expect((add.element as HTMLButtonElement).disabled).toBe(true);
    wrapper.unmount();
  });
  it("renders submitted evidence read-only as plain text with safe external links", () => {
    const { wrapper } = render(true, ["https://example.org/proof", "data:text/html,bad"]);
    expect(wrapper.get('input[type="range"]').attributes("readonly")).toBeDefined();
    const link = wrapper.get("a");
    expect(link.attributes("href")).toBe("https://example.org/proof");
    expect(link.attributes("target")).toBe("_blank");
    expect(link.attributes("rel")).toBe("noopener noreferrer");
    expect(wrapper.findAll("a")).toHaveLength(1);
    expect(wrapper.get('input[type="range"]').attributes("aria-valuetext")).toBe("Not assessed");
    wrapper.unmount();
  });
  it("rejects scheme-only URLs exactly like the HTTP evidence validator", async () => {
    const { wrapper } = render(false, ["https:example.org/proof"]);
    expect(wrapper.text()).toContain("reference links");
    wrapper.unmount();
  });
});
