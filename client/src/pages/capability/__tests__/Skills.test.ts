import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import Skills from "../Skills.vue";
import MyDevelopment from "../MyDevelopment.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import Capability from "@/pages/capability/Capability.vue";
import { appRoutes } from "@/__tests__/appRoutes";
import {
  mountPage,
  press,
  response,
  session,
  context,
  catalogue,
  development,
  copy,
  writes,
} from "./helpers";
import {
  skillProfile,
  skillRequest,
  skillsCatalogue,
  skillsRead,
  skillWrites,
} from "./skillsHelpers";

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("self-reported skills and reporting-line profiles", () => {
  it("develops an owned active interest through the existing action dialog without declaring a skill", async () => {
    const ownProfile = skillProfile(1);
    ownProfile.entries.push({
      id: 103,
      itemId: 11,
      relationship: "interest",
      addedAt: "2026-11-01",
    });
    const own = copy(development);
    const { wrapper, router, fetchMock } = await mountPage(Capability, {
      path: "/capability/skills",
      routes: appRoutes({
        "/capability": Capability,
        "/capability/skills": Skills,
        "/capability/development": MyDevelopment,
      }),
      fetch: (url, init) => {
        if (url === "/api/capability/context") return response(context);
        if (url === "/api/capability/catalogue") return response(catalogue);
        if (url === "/api/capability/me") return response(own);
        if (url === "/api/capability/skills/profiles/1") return response(ownProfile);
        if (url === "/api/capability/actions" && init?.method === "POST") {
          const action = {
            ...JSON.parse(String(init.body)),
            id: 70,
            employeeId: 1,
            proposedByEmployeeId: 1,
            state: "planned",
            completedAt: null,
            version: 1,
          };
          own.actions.push(action);
          return response(action, 201);
        }
        if (url === "/api/capability/actions/70" && init?.method === "PATCH") {
          Object.assign(own.actions[0]!, JSON.parse(String(init.body)), { version: 2 });
          return response(own.actions[0]);
        }
        return skillsRead(url, init);
      },
    });
    expect(wrapper.findAll("button").filter((b) => b.text() === "Develop this")).toHaveLength(1);
    expect(wrapper.get('[data-test="skills-list"]').text()).not.toContain("Develop this");
    await press(wrapper, "Develop this");
    expect(router.currentRoute.value.path).toBe("/capability/development");
    expect(router.currentRoute.value.query.developInterest).toBeUndefined();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Add action");
    expect(wrapper.get('[aria-label="Skill to develop"]').element).toHaveProperty("value", "1");
    expect(writes(fetchMock)).toEqual([]);
    await wrapper.get('[aria-label="Action title"]').setValue("Practise taking portraits");
    wrapper
      .findComponent({ name: "VDateInput" })
      .vm.$emit("update:modelValue", new Date(2027, 0, 15));
    await press(wrapper, "Save");
    expect(writes(fetchMock)[0]).toEqual({
      url: "/api/capability/actions",
      method: "POST",
      body: {
        title: "Practise taking portraits",
        description: "",
        dueDate: "2027-01-15",
        careerTargetId: null,
        criterionId: null,
        reviewId: null,
        skillItemId: 11,
      },
    });
    await press(wrapper, "Edit action");
    await wrapper.get('[aria-label="Action state"]').setValue("2");
    await press(wrapper, "Save");
    expect(writes(fetchMock).map(({ url, method }) => [url, method])).toEqual([
      ["/api/capability/actions", "POST"],
      ["/api/capability/actions/70", "PATCH"],
    ]);
    expect(writes(fetchMock)[1]!.body.state).toBe("completed");
    expect(own.activeAwards).toEqual([]);
    expect(ownProfile.entries.find((entry) => entry.id === 103)?.relationship).toBe("interest");
  });
  it("expands the selected person's chips directly below their results row without separate profile tables", async () => {
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/team/skills",
      fetch: skillsRead,
    });
    await wrapper
      .get('button[aria-label="View skills and interests for Morgan Two"]')
      .trigger("click");
    await flushPromises();
    const details = wrapper.get('[data-test="skills-person-details"]');
    expect(details.element.previousElementSibling?.textContent).toContain("Morgan Two");
    expect(details.get('[data-test="interests-list"]').text()).toContain("Photography");
    expect(details.get('[data-test="interests-list"] [data-test="skill-chip"]').text()).toContain(
      "Photography"
    );
    expect(details.findAll("table")).toHaveLength(0);
    expect(wrapper.findAll('[data-test="skills-profile"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="skills-people"]').element.contains(details.element)).toBe(true);
    expect(
      wrapper
        .get('button[aria-label="View skills and interests for Morgan Two"]')
        .attributes("aria-expanded")
    ).toBe("true");
    expect(details.text()).toContain("Read-only");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("shows filtered reporting-tree people in a selectable table instead of name search or an employee dropdown", async () => {
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/team/skills",
      fetch: skillsRead,
    });
    expect(wrapper.find('[aria-label="Search people"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Employee"]').exists()).toBe(false);
    const table = wrapper.get('[data-test="skills-people"]');
    expect(table.findAll('[data-test="skills-person"]')).toHaveLength(3);
    await wrapper
      .get('button[aria-label="View skills and interests for Morgan Two"]')
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Morgan Two");
    expect(wrapper.get('[data-test="interests-list"]').text()).toContain("Photography");
    expect(
      wrapper
        .get('button[aria-label="View skills and interests for Morgan Two"]')
        .attributes("aria-pressed")
    ).toBe("true");
    expect(wrapper.findAll('button[aria-label^="Remove "]')).toHaveLength(0);
    await wrapper.get('[aria-label="Search for"]').setValue("2");
    expect(table.findAll('[data-test="skills-person"]')).toHaveLength(2);
    expect(table.text()).not.toContain("Sam Three");
    await wrapper.get('[aria-label="Category"]').setValue("1");
    await flushPromises();
    expect(table.text()).toContain("No employees match these filters");
    expect(wrapper.find('[data-test="skills-profile"]').exists()).toBe(false);
    await press(wrapper, "Clear people filters");
    expect(table.findAll('[data-test="skills-person"]')).toHaveLength(3);
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("keeps personal lists separate from reporting-tree discovery in the My team skills section", async () => {
    const { wrapper, router, fetchMock } = await mountPage(Capability, {
      path: "/capability/skills",
      routes: appRoutes({
        "/capability": Capability,
        "/capability/skills": Skills,
        "/capability/team/skills": Skills,
      }),
      fetch: (url, init) =>
        url === "/api/capability/context" ? response(context) : skillsRead(url, init),
    });
    expect(wrapper.text()).not.toContain("Find people in your reporting tree");
    expect(wrapper.find('[aria-label="Employee"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="skills-list"]').text()).toContain("My skills");
    expect(wrapper.find('[data-test="skills-people"]').exists()).toBe(false);
    await router.push("/capability/team/skills?keep=yes");
    await flushPromises();
    expect(wrapper.text()).toContain("My Team");
    expect(wrapper.text()).toContain("Find people in your reporting tree");
    expect(wrapper.find('[data-test="skills-people"]').exists()).toBe(true);
    expect(wrapper.find('[value="skills"][to="/capability/team/skills"]').exists()).toBe(true);
    await wrapper
      .get('button[aria-label="View skills and interests for Morgan Two"]')
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="interests-list"]').text()).toContain("Photography");
    expect(wrapper.findAll('button[aria-label^="Remove "]')).toHaveLength(0);
    await router.push("/capability/skills");
    await flushPromises();
    expect(wrapper.find('[aria-label="Employee"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="skills-list"]').text()).toContain("TypeScript");
    expect(wrapper.get('[data-test="interests-list"]').text()).not.toContain("Photography");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("offers only personal lists and a standalone reasonless request action", async () => {
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: skillsRead,
    });
    expect(wrapper.find('[data-test="skills-catalogue"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="skills-requests"]').exists()).toBe(false);
    expect(wrapper.findAll('button[aria-label^="Move "]')).toHaveLength(0);
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/requests"))).toBe(false);
    await press(wrapper, "Request skill/interest");
    expect(wrapper.find('[aria-label="Request reason"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Requested name"]').setValue("Rust");
    expect(
      (
        wrapper.findAll("button").find((button) => button.text() === "Submit request")!
          .element as HTMLButtonElement
      ).disabled
    ).toBe(false);
  });
  it("separates a self-only employee's skills and interests with independent filters and own-list add controls", async () => {
    const { wrapper } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) =>
        url.endsWith("/people")
          ? response([{ id: 1, name: "Ada One", entries: skillProfile(1).entries }])
          : skillsRead(url, init),
    });
    expect(wrapper.text()).not.toContain("Find people in your reporting tree");
    expect(wrapper.find('[aria-label="Employee"]').exists()).toBe(false);
    const skills = wrapper.get('[data-test="skills-list"]');
    const interests = wrapper.get('[data-test="interests-list"]');
    expect(skills.text()).toContain("My skills");
    expect(interests.text()).toContain("My interests");
    expect(skills.get("tbody").text()).toContain("TypeScript");
    expect(skills.get("tbody").text()).not.toContain("Drawing");
    expect(interests.get("tbody").text()).toContain("Drawing");
    expect(interests.get("tbody").text()).toContain("Archived");
    expect(interests.get("tbody").text()).not.toContain("TypeScript");
    await wrapper.get('[aria-label="Search skills"]').setValue("Drawing");
    expect(skills.text()).toContain("Showing 0 of 1 skills");
    expect(interests.text()).toContain("Showing 1 of 1 interests");
    await wrapper.get('[aria-label="Interests category"]').setValue("1");
    expect(interests.text()).toContain("Showing 0 of 1 interests");
    await press(wrapper, "Clear skills filters");
    expect(skills.text()).toContain("Showing 1 of 1 skills");
    expect(interests.text()).toContain("Showing 0 of 1 interests");
    await press(wrapper, "Clear interests filters");
    expect(interests.get("tbody").text()).toContain("Drawing");
    expect(skills.text()).toContain("Add to my skills");
    expect(interests.text()).toContain("Add to my interests");
  });

  it("keeps personal list filters separate from another employee's inline chips and resets them on return", async () => {
    const { wrapper, router, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: skillsRead,
    });
    await wrapper.get('[aria-label="Search skills"]').setValue("Drawing");
    await wrapper.get('[aria-label="Search interests"]').setValue("TypeScript");
    await router.push("/capability/team/skills");
    await flushPromises();
    await wrapper
      .get('button[aria-label="View skills and interests for Morgan Two"]')
      .trigger("click");
    await flushPromises();
    const profile = wrapper.get('[data-test="skills-profile"]');
    expect(profile.text()).toContain("Morgan Two");
    expect(profile.text()).toContain("Read-only");
    const interests = profile.get('[data-test="interests-list"]');
    expect(interests.get('[data-test="skill-chip"]').text()).toContain("Photography");
    expect(profile.get('[data-test="skills-list"]').text()).toContain(
      "No self-reported skills recorded."
    );
    expect(profile.findAll("table")).toHaveLength(0);
    expect(wrapper.find('[aria-label="Search interests"]').exists()).toBe(false);
    expect(profile.findAll('button[aria-label^="Move "]')).toHaveLength(0);
    expect(profile.findAll('button[aria-label^="Remove "]')).toHaveLength(0);
    await router.push("/capability/skills");
    await flushPromises();
    expect(wrapper.get('[data-test="skills-list"]').get("tbody").text()).toContain("TypeScript");
    expect(wrapper.get('[data-test="interests-list"]').get("tbody").text()).toContain("Drawing");
    expect(wrapper.get('[data-test="skills-profile"]').text()).not.toContain("Morgan Two");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
    expect(fetchMock.mock.calls.every(([url]) => url.startsWith("/api/capability/skills/"))).toBe(
      true
    );
  });

  it("recovers a failed catalogue read by actually unmounting and re-entering the registered page", async () => {
    let fail = true;
    const { wrapper, router, fetchMock } = await mountPage(Capability, {
      path: "/capability/skills",
      routes: appRoutes({ "/capability": Capability, "/capability/skills": Skills }),
      fetch: (url, init) => {
        if (url === "/api/capability/context") return response(context);
        if (url === "/api/capability/skills/catalogue" && fail)
          return response({ error: "Catalogue unavailable" }, 503);
        return skillsRead(url, init);
      },
    });
    expect(wrapper.text()).toContain("Catalogue unavailable");
    await router.push("/capability/frameworks");
    await flushPromises();
    expect(wrapper.findComponent(Skills).exists()).toBe(false);
    fail = false;
    await router.push("/capability/skills");
    await flushPromises();
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Ada One");
    expect(
      fetchMock.mock.calls.filter(([url]) => url === "/api/capability/skills/catalogue")
    ).toHaveLength(2);
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("clears the old profile on a safe out-of-scope 404 without broadening discovery", async () => {
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/team/skills",
      fetch: (url, init) =>
        url.endsWith("/profiles/2")
          ? response({ error: "Private implementation detail" }, 404)
          : skillsRead(url, init),
    });
    await wrapper
      .get('button[aria-label="View skills and interests for Morgan Two"]')
      .trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="skills-profile"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Record not found or no longer available to you");
    expect(wrapper.text()).not.toContain("Private implementation detail");
    expect(fetchMock.mock.calls.every(([url]) => url.startsWith("/api/capability/skills/"))).toBe(
      true
    );
  });

  it("does not replay a successful request whose response crosses a context refresh", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let saved = false;
    const { wrapper, capability, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) => {
        if (url.endsWith("/requests") && init?.method === "POST") return delayed;
        if (url.endsWith("/requests")) return response(saved ? [skillRequest] : []);
        return skillsRead(url, init);
      },
    });
    await press(wrapper, "Request skill/interest");
    await wrapper.get('[aria-label="Requested name"]').setValue("Rust");
    await press(wrapper, "Submit request");
    capability.error.value = "Refreshing access";
    await flushPromises();
    capability.error.value = "";
    await flushPromises();
    saved = true;
    finish(response(skillRequest, 201));
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Request saved");
    expect(
      wrapper
        .get('[role="dialog"]')
        .findAll("button")
        .some((button) => button.text() === "Submit request")
    ).toBe(false);
    await press(wrapper, "Refresh saved request");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(skillWrites(fetchMock.mock.calls)).toHaveLength(1);
  });

  it("does not replace a manager's newly selected profile when their own pending write finishes", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper, router } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) => (init?.method === "PUT" ? delayed : skillsRead(url, init)),
    });
    await press(wrapper, "Add to my skills");
    await wrapper.get('[aria-label="Catalogue entry"]').setValue("0");
    await press(wrapper, "Add entry");
    await router.push("/capability/team/skills");
    await flushPromises();
    await wrapper
      .get('button[aria-label="View skills and interests for Morgan Two"]')
      .trigger("click");
    await flushPromises();
    finish(
      response({
        ...skillProfile(1),
        entries: [
          { id: 150, itemId: 11, relationship: "skill", addedAt: "2026-11-02T00:00:00.000Z" },
        ],
      })
    );
    await flushPromises();
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Morgan Two");
    expect(wrapper.get('[data-test="skills-profile"]').text()).not.toContain("Ada One");
  });

  it("ignores an obsolete profile response after selecting another authorised employee", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper } = await mountPage(Skills, {
      path: "/capability/team/skills",
      fetch: (url, init) => (url.endsWith("/profiles/2") ? delayed : skillsRead(url, init)),
    });
    await wrapper
      .get('button[aria-label="View skills and interests for Morgan Two"]')
      .trigger("click");
    await wrapper
      .get('button[aria-label="View skills and interests for Sam Three"]')
      .trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Sam Three");
    finish(response({ ...skillProfile(2), canEdit: true }));
    await flushPromises();
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Sam Three");
    expect(wrapper.get('[data-test="skills-profile"]').text()).not.toContain("Morgan Two");
    expect(wrapper.find('[aria-label="Remove BASIC"]').exists()).toBe(false);
  });

  it("hides stale private lists, preserves draft text and blocks commands across context and identity changes", async () => {
    const { wrapper, capability, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: skillsRead,
    });
    await press(wrapper, "Request skill/interest");
    await wrapper.get('[aria-label="Requested name"]').setValue("Keep this draft");
    capability.error.value = "Access refresh failed";
    await flushPromises();
    expect(wrapper.find('[data-test="skills-profile"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="skills-requests"]').exists()).toBe(false);
    expect((wrapper.get('[aria-label="Requested name"]').element as HTMLInputElement).value).toBe(
      "Keep this draft"
    );
    await press(wrapper, "Submit request");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
    capability.error.value = "";
    await flushPromises();
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Ada One");
    session(2, "admin");
    await flushPromises();
    expect(wrapper.find('[data-test="skills-profile"]').exists()).toBe(false);
    capability.context.value = { ...capability.context.value!, employeeId: 2 };
    await flushPromises();
    const submit = wrapper.findAll("button").find((button) => button.text() === "Submit request")!;
    expect((submit.element as HTMLButtonElement).disabled).toBe(true);
    await submit.trigger("click");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("does not repopulate data from a late list read after access is invalidated", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper, capability } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) => (url.endsWith("/catalogue") ? delayed : skillsRead(url, init)),
    });
    capability.error.value = "No current access";
    await flushPromises();
    finish(response(skillsCatalogue));
    await flushPromises();
    expect(wrapper.find('[data-test="skills-profile"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="skills-requests"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Employee"]').exists()).toBe(false);
  });

  it("requests a missing entry with no category even when the catalogue is empty and retains a failed draft", async () => {
    let failed = true;
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) => {
        if (url === "/api/capability/skills/catalogue")
          return response({ categories: [], items: [] });
        if (url === "/api/capability/skills/requests" && init?.method === "POST")
          return failed
            ? response({ error: "Request unavailable" }, 503)
            : response(skillRequest, 201);
        if (url === "/api/capability/skills/requests") return response([]);
        return skillsRead(url, init);
      },
    });
    await press(wrapper, "Request skill/interest");
    expect(wrapper.find('[aria-label="Requested type"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Requested name"]').setValue("Rust");
    await press(wrapper, "Submit request");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Request unavailable");
    expect((wrapper.get('[aria-label="Requested name"]').element as HTMLInputElement).value).toBe(
      "Rust"
    );
    failed = false;
    await press(wrapper, "Submit request");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Catalogue entry request submitted for review.");
    expect(wrapper.get('[data-test="skills-profile"]').text()).not.toContain("Rust");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([
      {
        url: "/api/capability/skills/requests",
        method: "POST",
        body: { categoryId: null, name: "Rust" },
      },
      {
        url: "/api/capability/skills/requests",
        method: "POST",
        body: { categoryId: null, name: "Rust" },
      },
    ]);
  });

  it("adds an active numeric catalogue ID to self and removes only an owned entry using canonical profiles", async () => {
    let canonical = skillProfile(1);
    let failAdd = true;
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) => {
        if (url === "/api/capability/skills/me/items/11" && init?.method === "PUT") {
          if (failAdd) return response({ error: "Write unavailable" }, 503);
          canonical = {
            ...canonical,
            entries: [
              ...canonical.entries,
              { id: 150, itemId: 11, relationship: "skill", addedAt: "2026-11-02T00:00:00.000Z" },
            ],
          };
          return response(canonical);
        }
        if (url === "/api/capability/skills/me/entries/150" && init?.method === "DELETE") {
          canonical = {
            ...canonical,
            entries: canonical.entries.filter((entry) => entry.id !== 150),
          };
          return response(canonical);
        }
        if (url === "/api/capability/skills/profiles/1") return response(canonical);
        return skillsRead(url, init);
      },
    });
    await press(wrapper, "Add to my skills");
    const picker = wrapper.get('[aria-label="Catalogue entry"]');
    expect(picker.text()).toContain("Photography");
    expect(picker.text()).not.toContain("BASIC");
    expect(picker.text()).not.toContain("Drawing");
    expect(picker.text()).not.toContain("TypeScript");
    await picker.setValue("0");
    await press(wrapper, "Add entry");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Write unavailable");
    expect((picker.element as HTMLSelectElement).value).toBe("0");
    failAdd = false;
    await press(wrapper, "Add entry");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Photography");
    await wrapper.get('[aria-label="Remove Photography"]').trigger("click");
    await press(wrapper, "Remove entry");
    expect(wrapper.get('[data-test="skills-profile"]').text()).not.toContain("Photography");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([
      { url: "/api/capability/skills/me/items/11", method: "PUT", body: { relationship: "skill" } },
      { url: "/api/capability/skills/me/items/11", method: "PUT", body: { relationship: "skill" } },
      { url: "/api/capability/skills/me/entries/150", method: "DELETE", body: undefined },
    ]);
    expect(canonical.entries.map((entry) => entry.itemId)).toEqual([10, 12]);
  });

  it("allows removing a retained archived relationship while never offering to move it", async () => {
    const canonical = skillProfile(1);
    canonical.entries = canonical.entries.filter((entry) => entry.id !== 102);
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) =>
        url === "/api/capability/skills/me/entries/102" && init?.method === "DELETE"
          ? response(canonical)
          : skillsRead(url, init),
    });
    expect(wrapper.find('[aria-label^="Move Drawing"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Remove Drawing"]').trigger("click");
    await press(wrapper, "Remove entry");
    expect(wrapper.get('[data-test="interests-list"]').text()).not.toContain("Drawing");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([
      { url: "/api/capability/skills/me/entries/102", method: "DELETE", body: undefined },
    ]);
  });

  it("does not replay a successful removal or apply its obsolete profile across a context refresh", async () => {
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const canonical = skillProfile(1);
    canonical.entries = canonical.entries.filter((entry) => entry.id !== 101);
    const { wrapper, capability, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) => (init?.method === "DELETE" ? delayed : skillsRead(url, init)),
    });
    await wrapper.get('[aria-label="Remove TypeScript"]').trigger("click");
    await press(wrapper, "Remove entry");
    await press(wrapper, "Remove entry");
    expect(skillWrites(fetchMock.mock.calls)).toHaveLength(1);
    capability.error.value = "Refreshing access";
    await flushPromises();
    capability.error.value = "";
    await flushPromises();
    finish(response(canonical));
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="interests-list"]').get("tbody").text()).not.toContain(
      "TypeScript"
    );
    expect(skillWrites(fetchMock.mock.calls)).toEqual([
      {
        url: "/api/capability/skills/me/entries/101",
        method: "DELETE",
        body: undefined,
      },
    ]);
  });

  it("blocks a retained removal confirmation when its association was replaced during access refresh", async () => {
    let canonical = skillProfile(1);
    const { wrapper, capability, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) =>
        url.endsWith("/profiles/1") ? response(canonical) : skillsRead(url, init),
    });
    await wrapper.get('[aria-label="Remove TypeScript"]').trigger("click");
    capability.error.value = "Refreshing access";
    await flushPromises();
    await press(wrapper, "Remove entry");
    canonical = {
      ...canonical,
      entries: canonical.entries.map((entry) => ({ ...entry, id: entry.id + 1000 })),
    };
    capability.error.value = "";
    await flushPromises();
    await press(wrapper, "Remove entry");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
    expect(wrapper.get('[data-test="skills-list"]').text()).toContain("TypeScript");
  });

  it("blocks a retained add picker when its category is archived during access refresh", async () => {
    let vocabulary = skillsCatalogue;
    const { wrapper, capability, fetchMock } = await mountPage(Skills, {
      path: "/capability/skills",
      fetch: (url, init) =>
        url.endsWith("/catalogue") ? response(vocabulary) : skillsRead(url, init),
    });
    await press(wrapper, "Add to my skills");
    await wrapper.get('[aria-label="Catalogue entry"]').setValue("0");
    capability.error.value = "Refreshing access";
    await flushPromises();
    vocabulary = {
      ...skillsCatalogue,
      categories: skillsCatalogue.categories.map((category) => ({ ...category, active: false })),
    };
    capability.error.value = "";
    await flushPromises();
    await press(wrapper, "Add entry");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("defaults to self, retains archived names and uses only bounded no-store skills reads", async () => {
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/team/skills",
      fetch: skillsRead,
    });
    expect(wrapper.text()).toContain("Self-reported");
    expect(wrapper.text()).toContain("not assessed proficiency or qualification awards");
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Ada One");
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Drawing");
    expect(wrapper.get('[data-test="skills-profile"]').text()).toContain("Archived");
    expect(
      wrapper
        .get('button[aria-label="View skills and interests for Ada One"]')
        .attributes("aria-pressed")
    ).toBe("true");
    expect(new Set(fetchMock.mock.calls.map(([url]) => url))).toEqual(
      new Set([
        "/api/capability/skills/catalogue",
        "/api/capability/skills/people",
        "/api/capability/skills/profiles/1",
      ])
    );
    for (const [, init] of fetchMock.mock.calls)
      expect(init).toMatchObject({ method: "GET", cache: "no-store" });
  });

  it("filters authorised people by the same entry relationship, category and skill and shows others read-only", async () => {
    const { wrapper, fetchMock } = await mountPage(Skills, {
      path: "/capability/team/skills",
      fetch: skillsRead,
    });
    await wrapper.get('[aria-label="Search for"]').setValue("2");
    expect(wrapper.text()).toContain("Showing 2 of 3 employees");
    await wrapper.get('[aria-label="Category"]').setValue("2");
    expect(wrapper.text()).toContain("Showing 2 of 3 employees");
    await wrapper.get('[aria-label="Skill/Interest"]').setValue("1");
    expect(wrapper.text()).toContain("Showing 1 of 3 employees");
    expect(wrapper.get('[data-test="skills-people"]').text()).toContain("Morgan Two");
    expect(wrapper.get('[data-test="skills-people"]').text()).not.toContain("Ada One");
    await flushPromises();
    const profile = wrapper.get('[data-test="skills-profile"]');
    expect(profile.text()).toContain("Morgan Two");
    expect(profile.text()).toContain("Read-only");
    expect(profile.findAll("button").some((button) => /Remove|Move/.test(button.text()))).toBe(
      false
    );
    expect(wrapper.findAll("button").some((button) => button.text() === "Add to my skills")).toBe(
      false
    );
    await press(wrapper, "Clear people filters");
    expect(wrapper.text()).toContain("Showing 3 of 3 employees");
    expect(fetchMock.mock.calls.every(([url]) => url.startsWith("/api/capability/skills/"))).toBe(
      true
    );
  });
});
