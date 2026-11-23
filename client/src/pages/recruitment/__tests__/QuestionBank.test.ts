import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import type { InterviewQuestion } from "@nlistly/shared";
import QuestionBank from "@/pages/recruitment/QuestionBank.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";

const SLOT_STUB = { template: '<div v-bind="$attrs"><slot /></div>' };
const STUBS = {
  "v-card": {
    template: '<div><slot name="title" /><slot name="append" /><slot /></div>',
  },
  "v-card-text": SLOT_STUB,
  "v-card-title": SLOT_STUB,
  "v-card-actions": SLOT_STUB,
  "v-tooltip": { template: '<span><slot name="activator" :props="{}" /></span>' },
  "v-row": { name: "VRow", template: "<div><slot /></div>" },
  "v-col": SLOT_STUB,
  "v-btn": { template: '<button v-bind="$attrs"><slot /></button>' },
  "v-icon": true,
  "v-chip": SLOT_STUB,
  "v-switch": {
    props: ["modelValue"],
    template:
      '<input type="checkbox" :checked="modelValue === true" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
  },
  "v-select": {
    name: "VSelect",
    props: {
      modelValue: {},
      items: { default: () => [] },
      itemTitle: { default: "title" },
      itemValue: { default: "value" },
      multiple: Boolean,
    },
    template: `<select :multiple="multiple" :value="modelValue" @change="$emit('update:modelValue', multiple
        ? items.filter(i => Array.from($event.target.selectedOptions).some(o => o.value === String(i[itemValue] ?? ''))).map(i => i[itemValue])
        : items.find(i => String(i[itemValue] ?? '') === $event.target.value)?.[itemValue])">
        <option v-for="i in items" :key="i[itemValue]" :value="i[itemValue]">{{ i[itemTitle] }}</option>
      </select>`,
  },
  "v-text-field": {
    props: ["modelValue"],
    template:
      '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "v-checkbox": {
    props: ["modelValue"],
    template:
      '<input type="checkbox" :checked="modelValue === true" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
  },
  "v-form": { template: '<form v-bind="$attrs"><slot /></form>' },
  "v-textarea": true,
  "notice-message": SLOT_STUB,
  "loading-indicator": true,
  "v-spacer": true,
  "v-divider": true,
  "v-alert": SLOT_STUB,
  "v-dialog": { props: ["modelValue"], template: '<div v-if="modelValue"><slot /></div>' },
  "v-data-table": {
    props: ["items"],
    template: '<table><slot name="item" v-for="item in items" :item="item" /></table>',
  },
};

function question(over: Partial<InterviewQuestion> & { id: number }): InterviewQuestion {
  return {
    question: `Question ${over.id}`,
    interviewType: "technical",
    expectedAnswer: null,
    appliesToAllRoles: true,
    weight: 1,
    roleIds: [],
    roleNames: [],
    sortOrder: over.id,
    active: true,
    ...over,
  };
}

const permitted = [
  { id: 4, name: "SDG", parentId: null },
  { id: 5, name: "Research", parentId: null },
];
async function mountPage(
  questions: InterviewQuestion[],
  units = permitted,
  role: "manager" | "admin" = "manager",
  roles: Array<{ id: number; name: string }> = []
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string) =>
        ({
          ok: true,
          status: 200,
          json: async () =>
            url === "/api/auth/me"
              ? {
                  username: "manager",
                  displayName: "M",
                  role,
                  employeeId: 1,
                  firstName: "M",
                  lastName: "A",
                  preferredScheme: null,
                  preferredMode: null,
                }
              : url === "/api/organisation/options"
                ? { units, employees: [] }
                : { roles, questions },
        }) as unknown as Response
    )
  );

  const wrapper = mount(QuestionBank, { global: { stubs: STUBS } });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  clearSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("QuestionBank page - reordering", () => {
  const mixedQuestions = () => [
    question({ id: 5, interviewType: "soft-skills" }),
    question({ id: 4 }),
    question({ id: 3, active: false }),
    question({ id: 2, interviewType: "soft-skills" }),
    question({ id: 1 }),
  ];
  const cardIds = (wrapper: Awaited<ReturnType<typeof mountPage>>) =>
    wrapper
      .findAll('[data-test="reorder-question"]')
      .map((card) => Number(card.attributes("data-question-id")));
  async function openReorder(
    items = mixedQuestions(),
    roles: Array<{ id: number; name: string }> = []
  ) {
    const wrapper = await mountPage(items, permitted, "manager", roles);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Reorder")!
      .trigger("click");
    return wrapper;
  }
  async function dragQuestion(
    wrapper: Awaited<ReturnType<typeof mountPage>>,
    fromId: number,
    toId: number
  ) {
    await wrapper.get(`[data-question-id="${fromId}"]`).trigger("dragstart", {
      dataTransfer: { effectAllowed: "none", setData: vi.fn() },
    });
    await wrapper.get(`[data-question-id="${toId}"]`).trigger("drop");
  }

  it("opens full-screen with a type selector and loads only that type's active questions", async () => {
    const wrapper = await openReorder();
    const dialog = wrapper.get('[data-test="reorder-dialog"]');
    expect(dialog.attributes("fullscreen")).toBeDefined();
    expect(dialog.attributes("scrollable")).toBeDefined();
    expect(cardIds(wrapper)).toEqual([]);
    const selector = dialog.get('[data-test="reorder-type"]');
    expect(selector.findAll("option").map((option) => option.text())).toEqual([
      "Technical",
      "Soft skills",
    ]);
    expect(dialog.get('[data-test="save-order"]').attributes("disabled")).toBeDefined();
    await selector.setValue("technical");
    expect(cardIds(wrapper)).toEqual([1, 4]);
    await selector.setValue("soft-skills");
    expect(cardIds(wrapper)).toEqual([2, 5]);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
  });

  it("highlights applicable questions for the chosen role without filtering or changing the draft", async () => {
    const wrapper = await openReorder(
      [
        question({ id: 1 }),
        question({ id: 2, appliesToAllRoles: false, roleIds: [7] }),
        question({ id: 3, appliesToAllRoles: false, roleIds: [8] }),
        question({ id: 4, appliesToAllRoles: false, roleIds: [7, 8] }),
        question({ id: 5, appliesToAllRoles: false, roleIds: [], roleNames: ["Developer"] }),
      ],
      [
        { id: 7, name: "Developer" },
        { id: 8, name: "Analyst" },
      ]
    );
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    const selector = wrapper.get('[data-test="reorder-role"]');
    expect(selector.findAll("option").map((option) => option.text())).toEqual([
      "All roles",
      "Developer",
      "Analyst",
    ]);
    expect(
      wrapper
        .findAll('[data-test="reorder-question"]')
        .every((card) => !card.classes().includes("opacity-50"))
    ).toBe(true);
    await selector.setValue("7");
    expect(cardIds(wrapper)).toEqual([1, 2, 3, 4, 5]);
    for (const id of [1, 2, 4]) {
      const card = wrapper.get(`[data-question-id="${id}"]`);
      expect(card.attributes("variant")).toBe("tonal");
      expect(card.attributes("color")).toBe("primary");
      expect(card.classes()).not.toContain("opacity-50");
    }
    for (const id of [3, 5]) {
      const card = wrapper.get(`[data-question-id="${id}"]`);
      expect(card.classes()).toContain("opacity-50");
      expect(card.attributes("draggable")).toBe("true");
      expect(card.attributes("tabindex")).toBe("0");
      expect(card.attributes("disabled")).toBeUndefined();
    }
    await selector.setValue("8");
    expect(wrapper.get('[data-question-id="2"]').classes()).toContain("opacity-50");
    expect(wrapper.get('[data-question-id="3"]').attributes("variant")).toBe("tonal");
    expect(wrapper.get('[data-question-id="1"]').attributes("variant")).toBe("tonal");
    expect(cardIds(wrapper)).toEqual([1, 2, 3, 4, 5]);
    expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeDefined();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
  });

  it("drags cards locally and saves the permutation without moving inactive questions or other types", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    expect(wrapper.get('[data-question-id="4"]').attributes("draggable")).toBe("true");
    expect(wrapper.get('[data-test="reorder-scroll"]').findAll("button")).toHaveLength(0);
    await dragQuestion(wrapper, 4, 1);
    expect(cardIds(wrapper)).toEqual([4, 1]);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
    expect(
      wrapper
        .get("table")
        .findAll("tr")
        .map((row) => row.findAll("td")[0]!.text())
    ).toEqual(["5", "4", "2", "1"]);
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, status: 204 } as Response);
    const savedOrder = [4, 2, 3, 1, 5];
    const refreshed = savedOrder.map((id, index) => ({
      ...mixedQuestions().find((item) => item.id === id)!,
      sortOrder: index + 1,
    }));
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ roles: [], questions: refreshed }),
    } as Response);
    await wrapper.get('[data-test="save-order"]').trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/admin/questions/reorder", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: savedOrder }),
    });
    expect(wrapper.find('[data-test="reorder-dialog"]').exists()).toBe(false);
    expect(
      wrapper
        .get("table")
        .findAll("tr")
        .map((row) => row.findAll("td")[1]!.text())
    ).toEqual(["Question 4", "Question 2", "Question 1", "Question 5"]);
  });

  it("lets dimmed cards move and preserves the pending order when switching or clearing the role", async () => {
    const wrapper = await openReorder(
      [
        question({ id: 1, appliesToAllRoles: false, roleIds: [7] }),
        question({ id: 2, appliesToAllRoles: false, roleIds: [8] }),
        question({ id: 3 }),
      ],
      [
        { id: 7, name: "Developer" },
        { id: 8, name: "Analyst" },
      ]
    );
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    const selector = wrapper.get('[data-test="reorder-role"]');
    await selector.setValue("7");
    expect(wrapper.get('[data-question-id="2"]').classes()).toContain("opacity-50");
    await dragQuestion(wrapper, 2, 1);
    expect(cardIds(wrapper)).toEqual([2, 1, 3]);
    expect(wrapper.get('[data-question-id="2"]').classes()).toContain("opacity-50");
    await selector.setValue("8");
    expect(cardIds(wrapper)).toEqual([2, 1, 3]);
    expect(wrapper.get('[data-question-id="1"]').classes()).toContain("opacity-50");
    await wrapper
      .get('[data-question-id="1"]')
      .trigger("keydown", { altKey: true, key: "ArrowDown" });
    expect(cardIds(wrapper)).toEqual([2, 3, 1]);
    await selector.setValue("");
    expect(cardIds(wrapper)).toEqual([2, 3, 1]);
    expect(
      wrapper
        .findAll('[data-test="reorder-question"]')
        .every(
          (card) =>
            !card.classes().includes("opacity-50") &&
            card.attributes("variant") === "outlined" &&
            card.attributes("color") === undefined
        )
    ).toBe(true);
    expect(wrapper.find('[data-test="discard-reorder"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeUndefined();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
  });

  it("saves the complete shared order including dimmed questions without a role-specific payload", async () => {
    const items = mixedQuestions().map((item) =>
      item.id === 4 ? { ...item, appliesToAllRoles: false, roleIds: [8] } : item
    );
    const wrapper = await openReorder(items, [
      { id: 7, name: "Developer" },
      { id: 8, name: "Analyst" },
    ]);
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    await wrapper.get('[data-test="reorder-role"]').setValue("7");
    await dragQuestion(wrapper, 4, 1);
    expect(wrapper.get('[data-question-id="4"]').classes()).toContain("opacity-50");
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, status: 204 } as Response);
    const order = [4, 2, 3, 1, 5];
    const refreshed = order.map((id, index) => ({
      ...items.find((item) => item.id === id)!,
      sortOrder: index + 1,
    }));
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ roles: [], questions: refreshed }),
    } as Response);
    await wrapper.get('[data-test="save-order"]').trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/admin/questions/reorder", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order }),
    });
    expect(wrapper.find('[data-test="reorder-dialog"]').exists()).toBe(false);
  });

  it("keeps the role highlight across type changes but resets it when reopening the dialog", async () => {
    const wrapper = await openReorder(
      [
        question({ id: 1, appliesToAllRoles: false, roleIds: [7] }),
        question({ id: 2, interviewType: "soft-skills", appliesToAllRoles: false, roleIds: [7] }),
        question({ id: 3, interviewType: "soft-skills", appliesToAllRoles: false, roleIds: [8] }),
      ],
      [
        { id: 7, name: "Developer" },
        { id: 8, name: "Analyst" },
      ]
    );
    await wrapper.get('[data-test="reorder-role"]').setValue("7");
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    expect(wrapper.get('[data-question-id="1"]').attributes("variant")).toBe("tonal");
    await wrapper.get('[data-test="reorder-type"]').setValue("soft-skills");
    expect(wrapper.get('[data-question-id="2"]').attributes("variant")).toBe("tonal");
    expect(wrapper.get('[data-question-id="3"]').classes()).toContain("opacity-50");
    await wrapper
      .get('[data-test="reorder-dialog"]')
      .findAll("button")
      .find((button) => button.text() === "Cancel")!
      .trigger("click");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Reorder")!
      .trigger("click");
    expect(wrapper.get('[data-test="reorder-role"]').element).toHaveProperty("value", "");
    await wrapper.get('[data-test="reorder-type"]').setValue("soft-skills");
    expect(
      wrapper
        .findAll('[data-test="reorder-question"]')
        .every((card) => !card.classes().includes("opacity-50"))
    ).toBe(true);
  });

  it("asks before switching type with unsaved changes and retains or discards the draft as chosen", async () => {
    const wrapper = await openReorder();
    const selector = wrapper.get('[data-test="reorder-type"]');
    await selector.setValue("technical");
    await dragQuestion(wrapper, 4, 1);
    await selector.setValue("soft-skills");
    expect(cardIds(wrapper)).toEqual([4, 1]);
    expect(
      wrapper
        .get('[data-test="reorder-dialog"]')
        .getComponent({ name: "VSelect" })
        .props("modelValue")
    ).toBe("technical");
    let prompt = wrapper.get('[data-test="discard-reorder"]');
    expect(prompt.text()).toContain("unsaved");
    await prompt
      .findAll("button")
      .find((button) => button.text() === "Cancel")!
      .trigger("click");
    expect(cardIds(wrapper)).toEqual([4, 1]);
    expect(wrapper.find('[data-test="discard-reorder"]').exists()).toBe(false);
    await selector.setValue("soft-skills");
    prompt = wrapper.get('[data-test="discard-reorder"]');
    await prompt
      .findAll("button")
      .find((button) => button.text() === "Discard changes")!
      .trigger("click");
    expect(cardIds(wrapper)).toEqual([2, 5]);
    expect(
      wrapper
        .get('[data-test="reorder-dialog"]')
        .getComponent({ name: "VSelect" })
        .props("modelValue")
    ).toBe("soft-skills");
    expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeDefined();
    await selector.setValue("technical");
    expect(cardIds(wrapper)).toEqual([1, 4]);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
  });

  it("retains the draft and shows save errors inside the dialog so the user can retry", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    await dragQuestion(wrapper, 4, 1);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Question order could not be saved." }),
    } as Response);
    await wrapper.get('[data-test="save-order"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="reorder-dialog"]').text()).toContain(
      "Question order could not be saved."
    );
    expect(cardIds(wrapper)).toEqual([4, 1]);
    expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeUndefined();
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, status: 204 } as Response);
    await wrapper.get('[data-test="save-order"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="reorder-dialog"]').exists()).toBe(false);
  });

  it("cancels a reordered draft without writing and starts fresh when reopened", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    await dragQuestion(wrapper, 4, 1);
    await wrapper
      .get('[data-test="reorder-dialog"]')
      .findAll("button")
      .find((button) => button.text() === "Cancel")!
      .trigger("click");
    expect(wrapper.find('[data-test="reorder-dialog"]').exists()).toBe(false);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Reorder")!
      .trigger("click");
    expect(cardIds(wrapper)).toEqual([]);
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    expect(cardIds(wrapper)).toEqual([1, 4]);
  });

  it("does not warn or allow saving when the cards are moved back to their saved order", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    await dragQuestion(wrapper, 4, 1);
    await dragQuestion(wrapper, 4, 1);
    expect(cardIds(wrapper)).toEqual([1, 4]);
    expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="reorder-type"]').setValue("soft-skills");
    expect(cardIds(wrapper)).toEqual([2, 5]);
    expect(wrapper.find('[data-test="discard-reorder"]').exists()).toBe(false);
  });

  it("ignores external and cancelled drags", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    await wrapper.get('[data-question-id="1"]').trigger("drop");
    await wrapper.get('[data-question-id="4"]').trigger("dragstart");
    await wrapper.get('[data-question-id="4"]').trigger("dragend");
    await wrapper.get('[data-question-id="1"]').trigger("drop");
    expect(cardIds(wrapper)).toEqual([1, 4]);
    expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeDefined();
  });

  it("supports keyboard reordering without arrow buttons", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    await wrapper
      .get('[data-question-id="1"]')
      .trigger("keydown", { altKey: true, key: "ArrowUp" });
    expect(cardIds(wrapper)).toEqual([1, 4]);
    await wrapper
      .get('[data-question-id="4"]')
      .trigger("keydown", { altKey: true, key: "ArrowUp" });
    expect(cardIds(wrapper)).toEqual([4, 1]);
    expect(wrapper.get('[role="status"]').text()).toContain("position 1 of 2");
    await wrapper
      .get('[data-question-id="4"]')
      .trigger("keydown", { altKey: true, key: "ArrowDown" });
    expect(cardIds(wrapper)).toEqual([1, 4]);
    expect(wrapper.get('[data-test="reorder-scroll"]').findAll("button")).toHaveLength(0);
  });

  it.each([{ items: [] }, { items: [question({ id: 1, active: false })] }])(
    "keeps the selector and actions available for an empty active set",
    async ({ items }) => {
      const wrapper = await openReorder(items);
      await wrapper.get('[data-test="reorder-type"]').setValue("technical");
      expect(cardIds(wrapper)).toEqual([]);
      expect(wrapper.text()).toContain("No active questions for this interview type.");
      expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeDefined();
      expect(
        wrapper
          .get('[data-test="reorder-dialog"]')
          .findAll("button")
          .map((button) => button.text())
      ).toEqual(["Cancel", "Save"]);
    }
  );

  it("keeps Save and Cancel outside the scrolling question list", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    expect(wrapper.find('[data-test="reorder-dialog"] > .overflow-hidden').exists()).toBe(true);
    expect(wrapper.get('[data-test="reorder-scroll"]').find('[role="status"]').exists()).toBe(
      false
    );
    expect(wrapper.get('[data-test="reorder-dialog"]').get('[role="status"]').classes()).toContain(
      "d-sr-only"
    );
    expect(wrapper.get('[data-test="reorder-scroll"]').findAll("button")).toHaveLength(0);
    expect(
      wrapper
        .get('[data-test="reorder-dialog"]')
        .findAll("button")
        .map((button) => button.text())
    ).toEqual(["Cancel", "Save"]);
  });

  it("locks the draft and prevents duplicate requests while saving", async () => {
    const wrapper = await openReorder();
    await wrapper.get('[data-test="reorder-type"]').setValue("technical");
    await dragQuestion(wrapper, 4, 1);
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    await wrapper.get('[data-test="save-order"]').trigger("click");
    expect(wrapper.get('[data-test="reorder-type"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="reorder-role"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="save-order"]').attributes("disabled")).toBeDefined();
    expect(
      wrapper
        .get('[data-test="reorder-dialog"]')
        .findAll("button")
        .find((button) => button.text() === "Cancel")!
        .attributes("disabled")
    ).toBeDefined();
    expect(wrapper.get('[data-question-id="4"]').attributes("draggable")).toBe("false");
    await wrapper.get('[data-test="reorder-type"]').setValue("soft-skills");
    await dragQuestion(wrapper, 1, 4);
    await wrapper
      .get('[data-question-id="1"]')
      .trigger("keydown", { altKey: true, key: "ArrowUp" });
    await wrapper.get('[data-test="save-order"]').trigger("click");
    expect(cardIds(wrapper)).toEqual([4, 1]);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(
      1
    );
    finish({ ok: true, status: 204 } as Response);
    await flushPromises();
    expect(wrapper.find('[data-test="reorder-dialog"]').exists()).toBe(false);
  });
});

describe("QuestionBank page - question applicability", () => {
  it("uses the table fallback for a missing department name while retaining its assigned ID in the editor", async () => {
    const wrapper = await mountPage([question({ id: 1, orgUnitId: 8 })], []);
    expect(wrapper.get("table tr").findAll("td")[2]!.text()).toBe("Unassigned");
    await wrapper
      .findAll("table button")
      .find((b) => b.text() === "Edit")!
      .trigger("click");
    await flushPromises();
    const department = wrapper.get('select[label="Department *"]');
    expect(department.element).toHaveProperty("value", "8");
    expect(department.text()).toBe("Department #8");
  });
  it("displays and retains only the scoped question’s current department when no unit grant exists", async () => {
    const wrapper = await mountPage(
      [question({ id: 1, orgUnitId: 8, orgUnitName: "Scoped department" })],
      []
    );
    expect(wrapper.get("table").text()).toContain("Scoped department");
    await wrapper
      .findAll("table button")
      .find((b) => b.text() === "Edit")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('select[label="Department *"]').element).toHaveProperty("value", "8");
    expect(wrapper.get('select[label="Department *"]').text()).toBe("Scoped department");
    await wrapper.get("#question-form").trigger("submit");
    await flushPromises();
    const write = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ orgUnitId: 8 });
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add question")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('select[label="Department *"]').findAll("option")).toHaveLength(0);
    expect(wrapper.text()).toContain("Explicit department scope is required");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/directory"))).toBe(
      false
    );
  });
  it("ignores stale question department options after reopening for a different record", async () => {
    const wrapper = await mountPage([
      question({ id: 1, orgUnitId: 8, orgUnitName: "Scoped department" }),
    ]);
    let resolveOld!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveOld = resolve;
        })
    );
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add question")!
      .trigger("click");
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ units: [], employees: [] }),
    } as Response);
    await wrapper
      .findAll("table button")
      .find((b) => b.text() === "Edit")!
      .trigger("click");
    await flushPromises();
    resolveOld({ ok: true, json: async () => ({ units: permitted, employees: [] }) } as Response);
    await flushPromises();
    expect(wrapper.get('select[label="Department *"]').text()).toBe("Scoped department");
  });
  it("keeps question option failures in the dialog and refuses a write even with a current department", async () => {
    const wrapper = await mountPage([
      question({ id: 1, orgUnitId: 8, orgUnitName: "Scoped department" }),
    ]);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Department scope unavailable" }),
    } as Response);
    await wrapper
      .findAll("table button")
      .find((b) => b.text() === "Edit")!
      .trigger("click");
    await flushPromises();
    await wrapper.get("#question-form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Department scope unavailable");
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method)).toHaveLength(0);
  });
  it("requires an explicitly selected numeric department for a new scoped question", async () => {
    const wrapper = await mountPage([]);
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add question")!
      .trigger("click");
    await flushPromises();
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/organisation/options");
    const department = wrapper.find('select[label="Department *"]');
    expect(department.exists()).toBe(true);
    await wrapper.get('input[label="Question"]').setValue("Scoped question");
    await wrapper.get('input[label="Applies to all roles"]').setValue(true);
    await wrapper.get("#question-form").trigger("submit");
    await flushPromises();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(
      0
    );
    expect(wrapper.text()).toContain("Choose a department.");
    await department.setValue("5");
    await wrapper.get("#question-form").trigger("submit");
    await flushPromises();
    const write = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({
      orgUnitId: 5,
      question: "Scoped question",
      appliesToAllRoles: true,
    });
  });
  it("refuses to save a question that applies to nobody, keeping the dialog open", async () => {
    const wrapper = await mountPage([question({ id: 1 })]);
    await wrapper
      .findAll("button")
      .find((b) => b.text().includes("Add question"))!
      .trigger("click");
    await flushPromises();

    const posts = () =>
      (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([url, init]) => String(url).startsWith("/api/admin/questions") && init?.method === "POST"
      );
    expect(posts()).toHaveLength(0);

    await wrapper.find("#question-form").trigger("submit");
    await flushPromises();

    expect(posts()).toHaveLength(0);
    expect(wrapper.text()).toContain("Select at least one role, or tick");
  });
});

describe("QuestionBank page - active filter", () => {
  it("Clear filters resets search, type and inactive status to the active working set", async () => {
    const wrapper = await mountPage([
      question({ id: 1, question: "Active question" }),
      question({
        id: 2,
        question: "Disabled question",
        active: false,
        interviewType: "soft-skills",
      }),
    ]);
    await wrapper.get('input[label="Search Text"]').setValue("Disabled");
    await wrapper.get('select[label="Interview type"]').setValue("soft-skills");
    await wrapper.get('[data-test="status-filter"]').setValue("inactive");
    expect(wrapper.get("table").text()).toContain("Disabled question");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Clear filters")!
      .trigger("click");
    expect(wrapper.get('input[label="Search Text"]').element).toHaveProperty("value", "");
    expect(wrapper.get('select[label="Interview type"]').element).toHaveProperty("value", "all");
    expect(wrapper.get('[data-test="status-filter"]').element).toHaveProperty("value", "active");
    expect(wrapper.get("table").text()).toContain("Active question");
    expect(wrapper.get("table").text()).not.toContain("Disabled question");
  });

  it("does not offer managers an enabled delete action", async () => {
    const wrapper = await mountPage([question({ id: 1 })]);
    expect(wrapper.findAll("table button").map((b) => b.text())).toEqual(["Edit"]);
    await wrapper.get("table button").trigger("click");
    await flushPromises();
    const remove = wrapper
      .get("#question-form")
      .findAll("button")
      .find((b) => b.text() === "Delete")!;
    expect(remove.attributes("disabled")).toBeDefined();
    await remove.trigger("click");
    expect(wrapper.text()).not.toContain("This cannot be undone.");
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });
  const mixed = () => [
    question({ id: 1, question: "Active one" }),
    question({ id: 2, question: "Disabled one", active: false }),
  ];

  it("offers All / Active / Inactive, defaulting to Active", async () => {
    const wrapper = await mountPage(mixed());
    const select = wrapper.find('[data-test="status-filter"]');
    expect(select.exists()).toBe(true);
    expect((select.element as HTMLSelectElement).value).toBe("active");
    expect(select.findAll("option").map((o) => o.text())).toEqual(["All", "Active", "Inactive"]);
  });

  it("shows only active questions by default with the filtered and total counts", async () => {
    const wrapper = await mountPage(mixed());

    expect(wrapper.text()).toContain("Active one");
    expect(wrapper.text()).not.toContain("Disabled one");
    expect(wrapper.text()).toContain("Showing 1 of 2 questions");
    expect(wrapper.get("table").findAll("tr")).toHaveLength(1);
  });

  it("shows only the disabled questions when Inactive is chosen", async () => {
    const wrapper = await mountPage(mixed());

    await wrapper.find('[data-test="status-filter"]').setValue("inactive");
    await flushPromises();

    expect(wrapper.text()).not.toContain("Active one");
    expect(wrapper.text()).toContain("Disabled one");
    expect(wrapper.text()).toContain("Showing 1 of 2 questions");
    expect(wrapper.text()).not.toContain("disabled hidden");
  });

  it("shows both when All is chosen", async () => {
    const wrapper = await mountPage(mixed());

    await wrapper.find('[data-test="status-filter"]').setValue("all");
    await flushPromises();

    expect(wrapper.text()).toContain("Active one");
    expect(wrapper.text()).toContain("Disabled one");
    expect(wrapper.text()).toContain("Showing 2 of 2 questions");
    expect(wrapper.text()).not.toContain("disabled hidden");
  });

  it("keeps the Status select beside the other filter controls", async () => {
    const wrapper = await mountPage([question({ id: 1 })]);
    const row = wrapper.findComponent({ name: "VRow" });
    expect(row.exists()).toBe(true);
    expect(row.find('[data-test="status-filter"]').exists()).toBe(true);
  });

  it("shows read-only activity and only Edit in the table, with management controls in the editor", async () => {
    const wrapper = await mountPage([question({ id: 1 })]);
    const cells = wrapper.findAll("tr")[0]!.findAll("td");
    expect(cells).toHaveLength(8);
    expect(cells[6]!.text()).toBe("Active");
    expect(wrapper.get("table").find("input").exists()).toBe(false);
    expect(cells[7]!.findAll("button").map((b) => b.text())).toEqual(["Edit"]);
    await cells[7]!.get("button").trigger("click");
    await flushPromises();
    expect(wrapper.get("#question-form").find('[data-test="active-1"]').exists()).toBe(true);
    expect(
      wrapper
        .get("#question-form")
        .findAll("button")
        .map((b) => b.text())
    ).toContain("Delete");
  });

  it("does not offer active or delete controls when adding an unsaved question", async () => {
    const wrapper = await mountPage([]);
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Add question")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get("#question-form").find('[data-test^="active-"]').exists()).toBe(false);
    expect(
      wrapper
        .get("#question-form")
        .findAll("button")
        .map((b) => b.text())
    ).not.toContain("Delete");
  });

  it("saves the active toggle immediately and keeps the editor usable when the row leaves the active filter", async () => {
    const original = question({ id: 1 });
    const wrapper = await mountPage([original]);
    await wrapper.get("table button").trigger("click");
    await flushPromises();
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...original, active: false }),
    } as Response);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ roles: [], questions: [{ ...original, active: false }] }),
    } as Response);
    await wrapper.get('#question-form [data-test="active-1"]').setValue(false);
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/questions/1/active",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ active: false }) })
    );
    expect(wrapper.get("table").findAll("tr")).toHaveLength(0);
    expect(wrapper.get('#question-form [data-test="active-1"]').element).toHaveProperty(
      "checked",
      false
    );
    expect(wrapper.get('input[label="Question"]').element).toHaveProperty(
      "value",
      original.question
    );
  });

  it("requires confirmation before deleting from the editor and closes it after successful deletion", async () => {
    const wrapper = await mountPage([question({ id: 1 })], permitted, "admin");
    await wrapper.get("table button").trigger("click");
    await flushPromises();
    await wrapper
      .get("#question-form")
      .findAll("button")
      .find((b) => b.text() === "Delete")!
      .trigger("click");
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    expect(wrapper.text()).toContain("This cannot be undone.");
    expect(wrapper.text().replace(/\s+/g, " ")).toContain(
      'Delete "Question 1"? Panel members will no longer see this question in new interviews.'
    );
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ roles: [], questions: [] }),
    } as Response);
    const confirm = wrapper
      .findAll("button")
      .filter((b) => b.text() === "Delete")
      .at(-1)!;
    await confirm.trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith("/api/admin/questions/1", { method: "DELETE" });
    expect(wrapper.find("#question-form").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("This cannot be undone.");
  });

  it("cancels deletion without closing the editor or sending a request", async () => {
    const wrapper = await mountPage([question({ id: 1 })], permitted, "admin");
    await wrapper.get("table button").trigger("click");
    await flushPromises();
    await wrapper
      .get("#question-form")
      .findAll("button")
      .find((b) => b.text() === "Delete")!
      .trigger("click");
    await wrapper
      .findAll("button")
      .filter((b) => b.text() === "Cancel")
      .at(-1)!
      .trigger("click");
    expect(wrapper.find("#question-form").exists()).toBe(true);
    expect(wrapper.text()).not.toContain("This cannot be undone.");
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("keeps the editor and question when deletion is refused", async () => {
    const wrapper = await mountPage([question({ id: 1 })], permitted, "admin");
    await wrapper.get("table button").trigger("click");
    await flushPromises();
    await wrapper
      .get("#question-form")
      .findAll("button")
      .find((b) => b.text() === "Delete")!
      .trigger("click");
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Question cannot be deleted." }),
    } as Response);
    await wrapper
      .findAll("button")
      .filter((b) => b.text() === "Delete")
      .at(-1)!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find("#question-form").exists()).toBe(true);
    expect(wrapper.get("table").text()).toContain("Question 1");
    expect(wrapper.text()).toContain("Question cannot be deleted.");
  });

  it("loads the inactive state when editing a disabled question", async () => {
    const wrapper = await mountPage([question({ id: 1, active: false })]);
    await wrapper.get('[data-test="status-filter"]').setValue("inactive");
    expect(wrapper.get("table tr").findAll("td")[6]!.text()).toBe("Inactive");
    await wrapper.get("table button").trigger("click");
    await flushPromises();
    expect(wrapper.get('#question-form [data-test="active-1"]').element).toHaveProperty(
      "checked",
      false
    );
  });

  it("does not claim anything is hidden when every question is active", async () => {
    const wrapper = await mountPage([question({ id: 1 })]);
    expect(wrapper.text()).not.toContain("disabled hidden");
  });
});
