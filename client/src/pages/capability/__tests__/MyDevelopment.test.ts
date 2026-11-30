import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import type { CapabilitySkillsCatalogue } from "@nlistly/shared";
import MyDevelopment from "@/pages/capability/MyDevelopment.vue";
import ReviewDetail from "@/pages/capability/ReviewDetail.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import {
  catalogue,
  copy,
  development,
  detail,
  framework,
  mountPage,
  press,
  response,
  summary,
  writes,
} from "./helpers";
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});
const skills: CapabilitySkillsCatalogue = {
  categories: [
    { id: 100, name: "Software", active: true, version: 1 },
    { id: 101, name: "Archived category", active: false, version: 1 },
  ],
  items: [
    {
      id: 200,
      name: "TypeScript",
      categoryId: 100,
      description: "Typed JavaScript",
      active: true,
      version: 1,
    },
    {
      id: 201,
      name: "Coaching",
      categoryId: 100,
      description: "",
      active: true,
      version: 1,
    },
    {
      id: 202,
      name: "Robotics",
      categoryId: 100,
      description: "",
      active: true,
      version: 1,
    },
    {
      id: 203,
      name: "Retired language",
      categoryId: 100,
      description: "",
      active: false,
      version: 1,
    },
    {
      id: 204,
      name: "Hidden category item",
      categoryId: 101,
      description: "",
      active: true,
      version: 1,
    },
  ],
};
describe("My development", () => {
  it.each([
    ["removed", 999, "interest", 200, 1, true],
    ["already a skill", 501, "skill", 200, 1, true],
    ["archived item", 501, "interest", 203, 1, true],
    ["archived category", 501, "interest", 204, 1, true],
    ["another employee", 501, "interest", 200, 2, false],
  ] as const)(
    "refuses a %s interest handoff",
    async (_label, id, relationship, itemId, employeeId, canEdit) => {
      const { wrapper, router, fetchMock } = await mountPage(MyDevelopment, {
        path: "/capability/development?developInterest=501&keep=yes#actions",
        fetch: (url) => {
          if (url === "/api/capability/catalogue") return response(catalogue);
          if (url === "/api/capability/me") return response(development);
          if (url === "/api/capability/skills/catalogue") return response(skills);
          if (url === "/api/capability/skills/profiles/1")
            return response({ employeeId, canEdit, entries: [{ id, itemId, relationship }] });
          throw new Error(`Unexpected API: ${url}`);
        },
      });
      expect(router.currentRoute.value.fullPath).toBe("/capability/development?keep=yes#actions");
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.text()).toContain("This development interest is unavailable");
      expect(writes(fetchMock)).toEqual([]);
    }
  );
  it.each(["0501", "1e2", "501&developInterest=502"])(
    "refuses malformed interest identity %s",
    async (raw) => {
      const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
        path: `/capability/development?developInterest=${raw}`,
      });
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(wrapper.text()).toContain("This development interest is unavailable");
      expect(fetchMock.mock.calls.some(([url]) => url.includes("/skills/"))).toBe(false);
      expect(writes(fetchMock)).toEqual([]);
    }
  );
  it.each(["identity", "route"])(
    "ignores a late interest read after a %s change",
    async (change) => {
      let finishProfile!: (value: Response) => void;
      let employeeId = 1;
      const { wrapper, router, capability, fetchMock } = await mountPage(MyDevelopment, {
        path: "/capability/development?developInterest=501",
        fetch: (url) => {
          if (url === "/api/capability/catalogue") return response(catalogue);
          if (url === "/api/capability/me") return response({ ...development, employeeId });
          if (url === "/api/capability/skills/catalogue") return response(skills);
          if (url === "/api/capability/skills/profiles/1")
            return new Promise<Response>((resolve) => {
              finishProfile = resolve;
            });
          throw new Error(`Unexpected API: ${url}`);
        },
      });
      if (change === "identity") {
        employeeId = 2;
        capability.context.value = { ...capability.context.value!, employeeId };
      } else await router.push("/capability/me");
      await flushPromises();
      finishProfile(
        response({
          employeeId: 1,
          canEdit: true,
          entries: [{ id: 501, itemId: 200, relationship: "interest" }],
        })
      );
      await flushPromises();
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      expect(writes(fetchMock)).toEqual([]);
    }
  );
  it.each([false, true])(
    "does not replace a manual draft with a late interest handoff (cancelled: %s)",
    async (cancelled) => {
      let finishProfile!: (value: Response) => void;
      const { wrapper, router, fetchMock } = await mountPage(MyDevelopment, {
        path: "/capability/development?developInterest=501&keep=yes#actions",
        fetch: (url) => {
          if (url === "/api/capability/catalogue") return response(catalogue);
          if (url === "/api/capability/me") return response(development);
          if (url === "/api/capability/skills/catalogue") return response(skills);
          if (url === "/api/capability/skills/profiles/1")
            return new Promise<Response>((resolve) => {
              finishProfile = resolve;
            });
          throw new Error(`Unexpected API: ${url}`);
        },
      });
      expect(router.currentRoute.value.fullPath).toBe("/capability/development?keep=yes#actions");
      await press(wrapper, "Add action");
      await wrapper.get('[aria-label="Action title"]').setValue("Keep my manual action");
      if (cancelled) await press(wrapper, "Cancel");
      finishProfile(
        response({
          employeeId: 1,
          canEdit: true,
          entries: [{ id: 501, itemId: 200, relationship: "interest" }],
        })
      );
      await flushPromises();
      if (cancelled) expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      else
        expect(wrapper.get('[aria-label="Action title"]').element).toHaveProperty(
          "value",
          "Keep my manual action"
        );
      expect(wrapper.find('[aria-label="Skill to develop"]').exists()).toBe(false);
      expect(writes(fetchMock)).toEqual([]);
    }
  );
  it.each(["below_target", "not_assessed"] as const)(
    "plans an action directly from a %s criterion without writing until Save",
    async (state) => {
      const own = copy(development);
      own.targets = [60, 61].map((id) => ({
        id,
        employeeId: 1,
        competencyId: 10,
        state: id === 60 ? "active" : "archived",
        targetDate: null,
        version: 1,
        expectations: {
          state: "configured",
          framework: { id: 40, revision: 1, snapshot: framework, publishedAt: "2026-11-01" },
        },
        gaps: framework.criteria.map((criterion) => ({
          criterionId: criterion.criterionId,
          gap:
            state === "not_assessed"
              ? { state, targetRank: 2, rank: null }
              : { state, targetRank: 2, rank: 1 },
          reviewerObservation: null,
          selfObservation: null,
        })),
      }));
      const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
        fetch: (url, init) => {
          if (url === "/api/capability/catalogue") return response(catalogue);
          if (url === "/api/capability/me") return response(own);
          if (url === "/api/capability/actions" && init?.method === "POST")
            return response({
              ...JSON.parse(String(init.body)),
              id: 70,
              state: "planned",
              version: 1,
            });
          throw new Error(`Unexpected API: ${url}`);
        },
      });
      expect(wrapper.findAll("button").filter((b) => b.text() === "Plan an action")).toHaveLength(
        framework.criteria.length
      );
      await press(wrapper, "Plan an action");
      expect(wrapper.get('[aria-label="Action target"]').element).toHaveProperty("value", "1");
      expect(wrapper.get('[aria-label="Action criterion"]').element).toHaveProperty("value", "1");
      expect(writes(fetchMock)).toEqual([]);
      await wrapper.get('[aria-label="Action title"]').setValue("Practise with a mentor");
      wrapper
        .findComponent({ name: "VDateInput" })
        .vm.$emit("update:modelValue", new Date(2027, 0, 15));
      await press(wrapper, "Save");
      expect(writes(fetchMock)).toEqual([
        {
          url: "/api/capability/actions",
          method: "POST",
          body: {
            title: "Practise with a mentor",
            description: "",
            dueDate: "2027-01-15",
            careerTargetId: 60,
            criterionId: framework.criteria[0]!.criterionId,
            reviewId: null,
          },
        },
      ]);
    }
  );
  it("defers catalogue labels for closed skill actions until the status filter reveals them", async () => {
    const own = copy(development);
    own.actions.push({
      id: 70,
      employeeId: 1,
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      skillItemId: 200,
      proposedByEmployeeId: 1,
      title: "Completed learning",
      description: "",
      dueDate: null,
      state: "completed",
      completedAt: "2027-01-01T12:00:00Z",
      version: 2,
    });
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url) =>
        response(
          url === "/api/capability/skills/catalogue"
            ? skills
            : url === "/api/capability/catalogue"
              ? catalogue
              : own
        ),
    });
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      "/api/capability/catalogue",
      "/api/capability/me",
    ]);
    expect(wrapper.text()).toContain("Showing 0 of 1 actions");
    await wrapper.get('[aria-label="Action status"]').setValue("1");
    await flushPromises();
    expect(wrapper.text()).toContain("TypeScript · Software");
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "/api/capability/skills/catalogue")
    ).toHaveLength(1);
  });
  it("retains a failed skill-action draft and never replays a successful POST after failed read-back", async () => {
    const saved = {
      title: "Learn TypeScript",
      description: "",
      dueDate: null,
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      skillItemId: 200,
      id: 70,
      employeeId: 1,
      proposedByEmployeeId: 1,
      state: "planned" as const,
      completedAt: null,
      version: 1,
    };
    let mode: "reject" | "created" | "stale" = "reject";
    const { wrapper, fetchMock, capability } = await mountPage(MyDevelopment, {
      fetch: (url, init) => {
        if (url === "/api/capability/skills/catalogue") return response(skills);
        if (url === "/api/capability/catalogue") return response(catalogue);
        if (url === "/api/capability/actions" && init?.method === "POST")
          return mode === "reject"
            ? response({ code: "skill_archived", error: "Catalogue item was archived" }, 409)
            : response(saved, 201);
        if (url === "/api/capability/actions/70" && init?.method === "PATCH")
          return response(
            { code: "stale_version", error: "Action changed; compare before saving" },
            409
          );
        if (url === "/api/capability/me")
          return mode === "reject"
            ? response(development)
            : response({ error: "Read-back unavailable" }, 503);
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    await press(wrapper, "Add action");
    await wrapper.get('[aria-label="Action target type"]').setValue("2");
    await flushPromises();
    await wrapper.get('[aria-label="Skill to develop"]').setValue("0");
    await wrapper.get('[aria-label="Action title"]').setValue("Learn TypeScript");
    await press(wrapper, "Save");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Catalogue item was archived");
    expect(wrapper.get('[aria-label="Skill to develop"]').element).toHaveProperty("value", "0");
    expect(wrapper.get('[aria-label="Action title"]').element).toHaveProperty(
      "value",
      "Learn TypeScript"
    );
    mode = "created";
    await press(wrapper, "Save");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Read-back unavailable");
    await wrapper.get('[aria-label="Action description"]').setValue("Keep this changed text");
    mode = "stale";
    await press(wrapper, "Save");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Action changed");
    expect(wrapper.get('[aria-label="Action description"]').element).toHaveProperty(
      "value",
      "Keep this changed text"
    );
    expect(writes(fetchMock).map((write) => [write.url, write.method])).toEqual([
      ["/api/capability/actions", "POST"],
      ["/api/capability/actions", "POST"],
      ["/api/capability/actions/70", "PATCH"],
    ]);
    expect(writes(fetchMock)[2]!.body).not.toHaveProperty("skillItemId");
    capability.error.value = "Access unavailable";
    await flushPromises();
    await press(wrapper, "Save");
    expect(writes(fetchMock)).toHaveLength(3);
  });
  it("ignores an obsolete catalogue response and reloads for an identity change with the skill draft still open", async () => {
    let resolveOld!: (value: Response) => void;
    let skillReads = 0;
    let employeeId = 1;
    const replacement = copy(skills);
    replacement.items = [{ ...skills.items[0]!, id: 300, name: "Replacement catalogue" }];
    const { wrapper, capability, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url) => {
        if (url === "/api/capability/catalogue") return response(catalogue);
        if (url === "/api/capability/me") return response({ ...development, employeeId });
        if (url === "/api/capability/skills/catalogue") {
          skillReads++;
          return skillReads === 1
            ? new Promise<Response>((resolve) => {
                resolveOld = resolve;
              })
            : response(replacement);
        }
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    await press(wrapper, "Add action");
    await wrapper.get('[aria-label="Action title"]').setValue("Retain skill draft");
    await wrapper.get('[aria-label="Action target type"]').setValue("2");
    await flushPromises();
    employeeId = 2;
    capability.context.value = { ...capability.context.value!, employeeId: 2 };
    await flushPromises();
    resolveOld(response(skills));
    await flushPromises();
    expect(skillReads).toBe(2);
    expect(wrapper.get('[aria-label="Skill to develop"]').text()).toBe(
      "Replacement catalogue · Software"
    );
    expect(wrapper.get('[aria-label="Action title"]').element).toHaveProperty(
      "value",
      "Retain skill draft"
    );
    expect(writes(fetchMock)).toEqual([]);
  });
  it("labels archived catalogue context and completes the same private action without profile writes", async () => {
    const own = copy(development);
    own.actions.push({
      id: 70,
      employeeId: 1,
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      skillItemId: 203,
      proposedByEmployeeId: 1,
      title: "Retained practice",
      description: "Keep context",
      dueDate: null,
      state: "planned",
      completedAt: null,
      version: 3,
    });
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url, init) => {
        if (url === "/api/capability/skills/catalogue") return response(skills);
        if (url === "/api/capability/catalogue") return response(catalogue);
        if (url === "/api/capability/actions/70" && init?.method === "PATCH") {
          Object.assign(own.actions[0]!, JSON.parse(String(init.body)), {
            version: 4,
            completedAt: "2027-01-01T12:00:00Z",
          });
          return response(own.actions[0]);
        }
        if (url === "/api/capability/me") return response(own);
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    expect(wrapper.text()).toContain("Retired language · Software (archived)");
    await press(wrapper, "Edit action");
    expect(wrapper.get('[role="dialog"]').text()).toContain(
      "Retired language · Software (archived)"
    );
    expect(wrapper.find('[aria-label="Action target type"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Action state"]').setValue("2");
    await press(wrapper, "Save");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/actions/70",
        method: "PATCH",
        body: {
          title: "Retained practice",
          description: "Keep context",
          dueDate: null,
          state: "completed",
          version: 3,
        },
      },
    ]);
    expect(wrapper.text()).toContain("Showing 0 of 1 actions");
    await wrapper.get('[aria-label="Action status"]').setValue("1");
    expect(wrapper.text()).toContain("Retired language · Software (archived)");
    expect(own.actions[0]!.skillItemId).toBe(203);
    expect(own.activeAwards).toEqual([]);
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "/api/capability/skills/catalogue")
    ).toHaveLength(1);
  });
  it("filters common skills by category without retaining a hidden selected skill", async () => {
    const extended = copy(skills);
    extended.categories.push({ id: 102, name: "People", active: true, version: 1 });
    extended.items.push({
      id: 205,
      name: "Mentoring",
      categoryId: 102,
      description: "",
      active: true,
      version: 1,
    });
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url) =>
        response(
          url === "/api/capability/skills/catalogue"
            ? extended
            : url === "/api/capability/catalogue"
              ? catalogue
              : development
        ),
    });
    await press(wrapper, "Add action");
    await wrapper.get('[aria-label="Action title"]').setValue("Practice");
    await wrapper.get('[aria-label="Action target type"]').setValue("2");
    await flushPromises();
    expect(wrapper.find('[aria-label="Catalogue kind"]').exists()).toBe(false);
    expect(wrapper.get('[aria-label="Skill to develop"]').text()).toBe(
      "TypeScript · SoftwareCoaching · SoftwareRobotics · SoftwareMentoring · People"
    );
    await wrapper.get('[aria-label="Skill to develop"]').setValue("0");
    await wrapper.get('[aria-label="Catalogue category"]').setValue("2");
    expect(wrapper.get('[aria-label="Skill to develop"]').element).toHaveProperty("value", "");
    expect(wrapper.get('[aria-label="Skill to develop"]').text()).toBe("Mentoring · People");
    await press(wrapper, "Save");
    expect(wrapper.text()).toContain("Choose an active catalogue skill");
    expect(writes(fetchMock)).toEqual([]);
    await wrapper.get('[aria-label="Action target type"]').setValue("0");
    expect(wrapper.find('[aria-label="Skill to develop"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Action target type"]').setValue("2");
    expect(wrapper.get('[aria-label="Skill to develop"]').element).toHaveProperty("value", "");
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "/api/capability/skills/catalogue")
    ).toHaveLength(1);
  });
  it("lazy-loads active skill choices and creates a private catalogue-linked action", async () => {
    const own = copy(development);
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url, init) => {
        if (url === "/api/capability/skills/catalogue") return response(skills);
        if (url === "/api/capability/catalogue") return response(catalogue);
        if (url === "/api/capability/actions" && init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          own.actions.push({
            ...body,
            id: 70,
            employeeId: 1,
            proposedByEmployeeId: 1,
            state: "planned",
            completedAt: null,
            version: 1,
          });
          return response(own.actions[0], 201);
        }
        if (url === "/api/capability/me") return response(own);
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      "/api/capability/catalogue",
      "/api/capability/me",
    ]);
    await press(wrapper, "Add action");
    expect(fetchMock.mock.calls).toHaveLength(2);
    await wrapper.get('[aria-label="Action target type"]').setValue("2");
    await flushPromises();
    const picker = wrapper.get('[aria-label="Skill to develop"]');
    expect(picker.findAll("option").map((option) => option.text())).toEqual([
      "TypeScript · Software",
      "Coaching · Software",
      "Robotics · Software",
    ]);
    expect(writes(fetchMock)).toEqual([]);
    await picker.setValue("0");
    await wrapper.get('[aria-label="Action title"]').setValue("Learn TypeScript");
    await press(wrapper, "Save");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/actions",
        method: "POST",
        body: {
          title: "Learn TypeScript",
          description: "",
          dueDate: null,
          careerTargetId: null,
          criterionId: null,
          reviewId: null,
          skillItemId: 200,
        },
      },
    ]);
    expect(wrapper.text()).toContain("TypeScript · Software");
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "/api/capability/skills/catalogue")
    ).toHaveLength(1);
    expect(own.actions[0]).toMatchObject({ employeeId: 1, skillItemId: 200, state: "planned" });
    expect(
      fetchMock.mock.calls.some(([url]) => url.startsWith("/api/capability/skills/profiles/"))
    ).toBe(false);
    expect(own.activeAwards).toEqual([]);
  });
  it("lists all three unassessed gap criteria when none has a current assessed rank", async () => {
    const own = copy(development);
    const criteria = [30, 31, 32].map((id) => ({
      ...framework.criteria[0]!,
      criterionId: id,
      code: `C${id}`,
      name: `Gap ${id}`,
    }));
    own.targets = [
      {
        id: 60,
        employeeId: 1,
        competencyId: 10,
        state: "active",
        targetDate: null,
        version: 1,
        expectations: {
          state: "configured",
          framework: {
            id: 40,
            revision: 1,
            snapshot: { ...framework, criteria },
            publishedAt: "2026-11-01",
          },
        },
        gaps: criteria.map((c) => ({
          criterionId: c.criterionId,
          gap: { state: "not_assessed", targetRank: 2, rank: null },
          reviewerObservation: null,
          selfObservation: null,
        })),
      },
    ];
    const { wrapper } = await mountPage(MyDevelopment, {
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : own),
    });
    await press(wrapper, "Add action");
    expect(wrapper.get('[aria-label="Action target"]').element).toHaveProperty("value", "1");
    expect(
      wrapper
        .get('[aria-label="Action criterion"]')
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["No criterion", "C30: Gap 30", "C31: Gap 31", "C32: Gap 32"]);
    wrapper.unmount();
  });
  it("offers below-target and unassessed criteria for the selected action target and clears the choice when switching", async () => {
    const own = copy(development);
    const snapshot = {
      ...framework,
      criteria: [30, 31, 32].map((id) => ({
        ...framework.criteria[0]!,
        criterionId: id,
        code: `C${id}`,
        name: `Criterion ${id}`,
      })),
    };
    own.targets = [60, 61].map((id) => ({
      id,
      employeeId: 1,
      competencyId: id === 60 ? 10 : 11,
      state: "active" as const,
      targetDate: null,
      version: 1,
      expectations: {
        state: "configured" as const,
        framework: { id: 40, revision: 1, snapshot, publishedAt: "2026-11-01" },
      },
      gaps: snapshot.criteria.map((c) => ({
        criterionId: c.criterionId,
        gap:
          c.criterionId === (id === 60 ? 30 : 31)
            ? { state: "below_target" as const, targetRank: 2, rank: 1 }
            : c.criterionId === 32
              ? { state: "not_assessed" as const, targetRank: 2, rank: null }
              : { state: "at_or_above_target" as const, targetRank: 2, rank: 2 },
        reviewerObservation: null,
        selfObservation: null,
      })),
    }));
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : own),
    });
    await press(wrapper, "Add action");
    const criteria = () => wrapper.get('[aria-label="Action criterion"]');
    expect(
      criteria()
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["No criterion"]);
    await wrapper.get('[aria-label="Action target"]').setValue("1");
    expect(
      criteria()
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["No criterion", "C30: Criterion 30", "C32: Criterion 32"]);
    await criteria().setValue("1");
    await wrapper.get('[aria-label="Action target"]').setValue("2");
    expect(
      criteria()
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["No criterion", "C31: Criterion 31", "C32: Criterion 32"]);
    expect(criteria().element).toHaveProperty("value", "0");
    await wrapper.get('[aria-label="Action target"]').setValue("0");
    expect(
      criteria()
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["No criterion"]);
    expect(writes(fetchMock)).toEqual([]);
    wrapper.unmount();
  });
  it("clears private personal results while access is stale and retains an open action draft without allowing writes", async () => {
    const { wrapper, capability, fetchMock } = await mountPage(MyDevelopment);
    await press(wrapper, "Add action");
    await wrapper.get('[aria-label="Action title"]').setValue("Keep this draft");
    capability.error.value = "Context unavailable";
    await flushPromises();
    const save = wrapper
      .get('[role="dialog"]')
      .findAll("button")
      .find((button) => button.text() === "Save")!;
    expect(save.attributes("disabled")).toBeDefined();
    expect(wrapper.get('[aria-label="Action title"]').element).toHaveProperty(
      "value",
      "Keep this draft"
    );
    expect(wrapper.text()).not.toContain("Career targets and gaps");
    expect(writes(fetchMock)).toEqual([]);
  });
  it("puts personal next actions first and keeps detailed development in its own view", async () => {
    const own = copy(development);
    own.reviews = [
      summary,
      { ...summary, id: 51, state: "self_submitted", nextActor: "reviewer" },
      { ...summary, id: 52, state: "approved", nextActor: null },
    ];
    own.actions = [
      {
        id: 70,
        employeeId: 1,
        careerTargetId: null,
        criterionId: null,
        reviewId: null,
        proposedByEmployeeId: 1,
        title: "Practise safe delivery",
        description: "One change",
        dueDate: "2026-12-01",
        state: "planned",
        completedAt: null,
        version: 1,
      },
    ];
    const { wrapper } = await mountPage(MyDevelopment, {
      path: "/capability/me",
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : own),
    });
    const tasks = wrapper.get('[aria-label="Needs attention"]');
    expect(tasks.text()).toContain("Continue self-assessment");
    expect(tasks.text()).toContain("Practise safe delivery");
    expect(wrapper.find('[to="/capability/reviews/52"]').exists()).toBe(false);
    expect(wrapper.get('[aria-label="Reviews in progress"]').text()).toContain(
      "Waiting for Bob Two"
    );
    expect(wrapper.text()).not.toContain("Career targets and gaps");
    expect(wrapper.find('[to="/capability/development"]').exists()).toBe(true);
    expect(wrapper.text().indexOf("Needs attention")).toBeLessThan(
      wrapper.text().indexOf("Recognised qualifications")
    );
    await press(wrapper, "Update action");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Edit action");
    expect(wrapper.get('[aria-label="Action title"]').element).toHaveProperty(
      "value",
      "Practise safe delivery"
    );
  });
  it("omits historical source metadata from compact gaps and keeps private history accessible", async () => {
    const own = copy(development);
    own.targets.push({
      id: 60,
      employeeId: 1,
      competencyId: 10,
      state: "active",
      targetDate: null,
      version: 1,
      expectations: {
        state: "configured",
        framework: { id: 40, revision: 1, snapshot: framework, publishedAt: "2026-11-01" },
      },
      gaps: [
        {
          criterionId: 30,
          gap: { state: "below_target", targetRank: 2, rank: 1 },
          selfObservation: null,
          reviewerObservation: {
            source: "historical",
            phase: "reviewer",
            rank: 1,
            reviewId: null,
            reviewState: null,
            submittedAt: null,
            observedAt: "2024-05-31",
            historicalAssessmentId: 71,
          },
        },
      ],
    });
    const { wrapper } = await mountPage(MyDevelopment, {
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : own),
    });
    expect(wrapper.text()).not.toContain("Historical assessor · 2024-05-31");
    expect(wrapper.text()).toContain("Current: Supported");
    expect(wrapper.find('[to="/data-transfer/historical-assessments"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Review null");
    wrapper.unmount();
  });
  it("opens a created review even if a separate development snapshot cannot refresh", async () => {
    let created = false;
    const { wrapper, router, fetchMock } = await mountPage(MyDevelopment, {
      path: "/capability/me",
      routes: [
        { path: "/capability/me", component: MyDevelopment },
        { path: "/capability/reviews/:id", component: ReviewDetail },
      ],
      fetch: (url, init) => {
        if (url.endsWith("/reviews") && init?.method === "POST") {
          created = true;
          return response(detail, 201);
        }
        if (url.endsWith("/catalogue")) return response(catalogue);
        if (url.endsWith("/me"))
          return created
            ? response({ error: "Development refresh unavailable" }, 503)
            : response(development);
        if (url.endsWith("/actions")) return response([]);
        return response(detail);
      },
    });
    await press(wrapper, "New review");
    await wrapper.get('[aria-label="Review qualification"]').setValue("0");
    await press(wrapper, "Start review");
    expect(router.currentRoute.value.path).toBe("/capability/reviews/50");
    expect(wrapper.text()).toContain("Pinned framework revision 1");
    expect(writes(fetchMock)).toHaveLength(1);
    wrapper.unmount();
  });
  it("does not repeat a successful action POST when the snapshot refresh fails", async () => {
    const saved = {
      id: 70,
      employeeId: 1,
      careerTargetId: null,
      criterionId: null,
      reviewId: null,
      proposedByEmployeeId: 1,
      title: "Keep one action",
      description: "",
      dueDate: null,
      state: "planned",
      completedAt: null,
      version: 1,
    };
    let created = false;
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url, init) => {
        if (init?.method === "POST") {
          created = true;
          return response(saved, 201);
        }
        if (init?.method === "PATCH") return response({ ...saved, version: 2 });
        if (url.endsWith("/catalogue")) return response(catalogue);
        return created ? response({ error: "Refresh unavailable" }, 503) : response(development);
      },
    });
    await press(wrapper, "Add action");
    await wrapper.get('[aria-label="Action title"]').setValue("Keep one action");
    await press(wrapper, "Save");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Refresh unavailable");
    await press(wrapper, "Save");
    expect(writes(fetchMock).map((w) => w.method)).toEqual(["POST", "PATCH"]);
    expect(writes(fetchMock)[1]?.url).toBe("/api/capability/actions/70");
    wrapper.unmount();
  });
  it("accepts reviewer proposals without certifying proficiency", async () => {
    const own = copy(development);
    own.actions.push({
      id: 70,
      employeeId: 1,
      careerTargetId: null,
      criterionId: 30,
      reviewId: 50,
      proposedByEmployeeId: 2,
      title: "Practice delivery",
      description: "Paired work",
      dueDate: null,
      state: "proposed",
      completedAt: null,
      version: 8,
    });
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url, init) => {
        if (init?.method === "PATCH") {
          Object.assign(own.actions[0]!, JSON.parse(String(init.body)), {
            version: own.actions[0]!.version + 1,
          });
          return response(own.actions[0]);
        }
        return response(url.endsWith("/catalogue") ? catalogue : own);
      },
    });
    await press(wrapper, "Accept proposal");
    expect(writes(fetchMock)[0]?.body).toEqual({ state: "planned", version: 8 });
    expect(wrapper.text()).not.toContain("Accept proposal");
    expect(wrapper.text()).toContain("Planned");
    expect(own.activeAwards).toEqual([]);
    await press(wrapper, "Edit action");
    await wrapper.get('[aria-label="Action state"]').setValue("2");
    await press(wrapper, "Save");
    expect(writes(fetchMock)[1]?.body.state).toBe("completed");
    expect(writes(fetchMock)[1]?.body.version).toBe(9);
    await wrapper.get('[aria-label="Action status"]').setValue("1");
    expect(wrapper.text()).toContain("Completed");
    expect(wrapper.text()).toContain("Practice delivery");
    expect(own.activeAwards).toEqual([]);
    wrapper.unmount();
  });
  it("creates a personal target and criterion action with strict nullable context", async () => {
    const own = copy(development);
    own.targets.push({
      id: 60,
      employeeId: 1,
      competencyId: 10,
      state: "active",
      targetDate: null,
      version: 1,
      expectations: {
        state: "configured",
        framework: { id: 40, revision: 1, snapshot: framework, publishedAt: "2026-11-01" },
      },
      gaps: [
        {
          criterionId: 30,
          gap: { state: "below_target", targetRank: 2, rank: 1 },
          reviewerObservation: null,
          selfObservation: null,
        },
      ],
    });
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url, init) => {
        if (init?.method === "POST") {
          own.actions.push({
            id: 70,
            employeeId: 1,
            proposedByEmployeeId: 1,
            title: "Deliver change",
            description: "Practice",
            dueDate: "2027-02-03",
            careerTargetId: 60,
            criterionId: 30,
            reviewId: null,
            state: "planned",
            version: 1,
            completedAt: null,
          });
          return response(own.actions[0], 201);
        }
        return response(url.endsWith("/catalogue") ? catalogue : own);
      },
    });
    await press(wrapper, "Add action");
    await wrapper.get('[aria-label="Action title"]').setValue("Deliver change");
    await wrapper.get('[aria-label="Action description"]').setValue("Practice");
    wrapper
      .findComponent({ name: "VDateInput" })
      .vm.$emit("update:modelValue", new Date(2027, 1, 3));
    await flushPromises();
    await wrapper.get('[aria-label="Action target"]').setValue("1");
    await wrapper.get('[aria-label="Action criterion"]').setValue("1");
    await press(wrapper, "Save");
    expect(writes(fetchMock)[0]?.body).toEqual({
      title: "Deliver change",
      description: "Practice",
      dueDate: "2027-02-03",
      careerTargetId: 60,
      criterionId: 30,
      reviewId: null,
    });
    expect(wrapper.text()).toContain("Deliver change");
    wrapper.unmount();
  });
  it("retains action edits on a stale version and never edits terminal actions", async () => {
    const own = copy(development);
    own.actions.push(
      {
        id: 70,
        employeeId: 1,
        careerTargetId: null,
        criterionId: null,
        reviewId: null,
        proposedByEmployeeId: 1,
        title: "Practice",
        description: "Original",
        dueDate: null,
        state: "planned",
        completedAt: null,
        version: 3,
      },
      {
        id: 71,
        employeeId: 1,
        careerTargetId: null,
        criterionId: null,
        reviewId: null,
        proposedByEmployeeId: 1,
        title: "Cancelled",
        description: "",
        dueDate: null,
        state: "cancelled",
        completedAt: null,
        version: 1,
      }
    );
    const { wrapper } = await mountPage(MyDevelopment, {
      fetch: (url, init) =>
        init?.method === "PATCH"
          ? response({ code: "stale_version", error: "Action changed" }, 409)
          : response(url.endsWith("/catalogue") ? catalogue : own),
    });
    expect(wrapper.findAll("button").filter((b) => b.text() === "Edit action")).toHaveLength(1);
    await press(wrapper, "Edit action");
    await wrapper.get('[aria-label="Action description"]').setValue("Retain this text");
    await press(wrapper, "Save");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Action changed");
    expect(
      (wrapper.get('[aria-label="Action description"]').element as HTMLInputElement).value
    ).toBe("Retain this text");
    wrapper.unmount();
  });
  it("shows no recognition after reset without inventing a grade", async () => {
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, { path: "/capability/me" });
    expect(wrapper.text()).toContain("No recognised competencies recorded");
    expect(wrapper.text()).toContain("Needs attention");
    expect(wrapper.find('[to="/capability/development"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Graduate");
    expect(fetchMock.mock.calls.map((c) => c[0]).sort()).toEqual([
      "/api/capability/catalogue",
      "/api/capability/me",
    ]);
    wrapper.unmount();
  });
  it("distinguishes target gaps self ratings and recognised qualifications", async () => {
    const own = copy(development);
    own.targets.push({
      id: 60,
      employeeId: 1,
      competencyId: 10,
      state: "active",
      targetDate: null,
      version: 1,
      expectations: {
        state: "configured",
        framework: { id: 40, revision: 1, snapshot: framework, publishedAt: "2026-11-01" },
      },
      gaps: [
        {
          criterionId: 30,
          gap: { state: "below_target", targetRank: 2, rank: 1 },
          reviewerObservation: {
            phase: "reviewer",
            rank: 1,
            reviewId: 9,
            reviewState: "rejected",
            submittedAt: "2026-10-31",
          },
          selfObservation: {
            phase: "self",
            rank: 2,
            reviewId: 9,
            reviewState: "rejected",
            submittedAt: "2026-10-30",
          },
        },
      ],
    });
    const { wrapper } = await mountPage(MyDevelopment, {
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : own),
    });
    expect(wrapper.text()).toContain("Qualification not recorded");
    expect(wrapper.find('[aria-label="Competency gaps"]').exists()).toBe(true);
    expect(wrapper.get('[aria-label="Competency gaps"]').text()).toContain("Delivery");
    expect(wrapper.text()).toContain("Current: Supported");
    expect(wrapper.text()).toContain("Target: Independent");
    expect(wrapper.text()).not.toContain("rejected · 2026-10-31");
    expect(wrapper.text()).not.toContain("% ready");
    wrapper.unmount();
  });
  it("shows not assessed for an incompatible or absent reviewer observation", async () => {
    const own = copy(development);
    own.targets.push({
      id: 60,
      employeeId: 1,
      competencyId: 10,
      state: "active",
      targetDate: null,
      version: 1,
      expectations: {
        state: "configured",
        framework: { id: 40, revision: 1, snapshot: framework, publishedAt: "2026-11-01" },
      },
      gaps: [
        {
          criterionId: 30,
          gap: { state: "not_assessed", targetRank: 2, rank: null },
          reviewerObservation: null,
          selfObservation: {
            phase: "self",
            rank: 2,
            reviewId: 9,
            reviewState: "self_submitted",
            submittedAt: "2026-10-30",
          },
        },
      ],
    });
    const { wrapper } = await mountPage(MyDevelopment, {
      fetch: (url) => response(url.endsWith("/catalogue") ? catalogue : own),
    });
    expect(wrapper.text()).toContain("Not assessed");
    expect(wrapper.text()).not.toContain("Current 2");
    wrapper.unmount();
  });
  it("creates targets using a calendar date and reactivates the same row", async () => {
    const own = copy(development);
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      fetch: (url, init) => {
        if (url.endsWith("/catalogue")) return response(catalogue);
        if (init?.method === "POST") {
          own.targets.push({
            id: 60,
            employeeId: 1,
            competencyId: 11,
            targetDate: "2026-12-10",
            state: "active",
            version: 1,
            expectations: { state: "not_configured", framework: null },
            gaps: [],
          });
          return response(own.targets[0], 201);
        }
        if (init?.method === "PATCH") {
          Object.assign(own.targets[0]!, JSON.parse(String(init.body)), { version: 2 });
          return response(own.targets[0]);
        }
        return response(own);
      },
    });
    await press(wrapper, "Add target");
    await wrapper.get('[aria-label="Target qualification"]').setValue("1");
    wrapper
      .findComponent({ name: "VDatePicker" })
      .vm.$emit("update:modelValue", new Date(2026, 11, 10));
    await flushPromises();
    await press(wrapper, "Save");
    expect(writes(fetchMock)[0]?.body).toEqual({ competencyId: 11, targetDate: "2026-12-10" });
    expect(wrapper.text()).toContain("Expectations not configured");
    await press(wrapper, "Edit target");
    await wrapper.get('[aria-label="Target state"]').setValue("1");
    await press(wrapper, "Save");
    expect(writes(fetchMock)[1]).toEqual({
      url: "/api/capability/targets/60",
      method: "PATCH",
      body: { state: "archived", targetDate: "2026-12-10", version: 1 },
    });
    expect(wrapper.text()).toContain("Archived");
    await press(wrapper, "Edit target");
    await wrapper.get('[aria-label="Target state"]').setValue("0");
    await press(wrapper, "Save");
    expect(writes(fetchMock)[2]).toEqual({
      url: "/api/capability/targets/60",
      method: "PATCH",
      body: { state: "active", targetDate: "2026-12-10", version: 2 },
    });
    expect(own.targets).toHaveLength(1);
    wrapper.unmount();
  });
  it("retains target form text and explains duplicate or stale conflicts", async () => {
    const { wrapper } = await mountPage(MyDevelopment, {
      fetch: (url, init) =>
        init?.method === "POST"
          ? response(
              {
                code: "target_exists",
                error: "Target already exists; edit or reactivate that target.",
              },
              409
            )
          : response(url.endsWith("/catalogue") ? catalogue : development),
    });
    await press(wrapper, "Add target");
    await wrapper.get('[aria-label="Target qualification"]').setValue("0");
    wrapper
      .findComponent({ name: "VDatePicker" })
      .vm.$emit("update:modelValue", new Date(2027, 0, 1));
    await flushPromises();
    await press(wrapper, "Save");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Target already exists");
    expect(wrapper.findComponent({ name: "VDatePicker" }).props("modelValue")).toEqual(
      new Date(2027, 0, 1)
    );
    wrapper.unmount();
  });
  it("starts only an unrecognised published qualification review and surfaces a racing award", async () => {
    const own = copy(development);
    own.activeAwards = [
      {
        id: 1,
        employeeId: 1,
        competencyId: 11,
        reviewId: 4,
        awardedAt: "2026-10-01",
        awardedByEmployeeId: 3,
        revokedAt: null,
        version: 1,
        primary: true,
      },
    ];
    own.primaryCompetencyId = 11;
    const { wrapper, fetchMock } = await mountPage(MyDevelopment, {
      path: "/capability/me",
      fetch: (url, init) =>
        init?.method === "POST"
          ? response({ code: "already_recognised", error: "Qualification already recognised" }, 409)
          : response(url.endsWith("/catalogue") ? catalogue : own),
    });
    expect(wrapper.text()).toContain("Architect");
    await press(wrapper, "New review");
    const picker = wrapper.get('[aria-label="Review qualification"]');
    expect(picker.text()).toContain("Engineer");
    expect(picker.text()).not.toContain("Architect");
    await picker.setValue("0");
    await press(wrapper, "Start review");
    expect(writes(fetchMock)[0]?.body).toEqual({ competencyId: 10 });
    expect(wrapper.get('[role="dialog"]').text()).toContain("already recognised");
    wrapper.unmount();
  });
});
