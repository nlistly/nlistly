import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SkillSettings from "../SkillSettings.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, copy, mountPage, press, response, session } from "./helpers";
import { skillRequest, skillsCatalogue, skillsRead, skillWrites } from "./skillsHelpers";

const admin = { ...context, canManageSettings: true };
afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
});

describe("skills catalogue administration", () => {
  it("hides fetched request details when access becomes stale while retaining the authored decision", async () => {
    const { wrapper, capability, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: skillsRead,
    });
    await wrapper.get('[aria-label="Review request Rust"]').trigger("click");
    await wrapper.get('[aria-label="Decision"]').setValue("2");
    await wrapper.get('[aria-label="Decision reason"]').setValue("Keep my authored decision");
    capability.error.value = "Cannot verify current authority";
    await flushPromises();
    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.text()).not.toContain("Ada One");
    expect(dialog.text()).not.toContain("Systems development");
    expect(dialog.text()).not.toContain("Review request · Rust");
    expect((wrapper.get('[aria-label="Decision reason"]').element as HTMLInputElement).value).toBe(
      "Keep my authored decision"
    );
    await press(wrapper, "Confirm decision");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("invalidates administration on context or employee changes without losing draft text", async () => {
    const { wrapper, capability, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: skillsRead,
    });
    await wrapper.get('[aria-label="Edit entry TypeScript"]').trigger("click");
    await wrapper.get('[aria-label="Entry description"]').setValue("Retain administration draft");
    capability.error.value = "Stale access";
    await flushPromises();
    expect(wrapper.find('[data-test="admin-skills-catalogue"]').exists()).toBe(false);
    expect(
      (wrapper.get('[aria-label="Entry description"]').element as HTMLInputElement).value
    ).toBe("Retain administration draft");
    await press(wrapper, "Save catalogue entry");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
    capability.error.value = "";
    await flushPromises();
    session(2, "admin");
    await flushPromises();
    expect(wrapper.find('[data-test="admin-skills-catalogue"]').exists()).toBe(false);
    capability.context.value = { ...admin, employeeId: 2 };
    await flushPromises();
    expect(
      (wrapper.get('[aria-label="Entry description"]').element as HTMLInputElement).disabled
    ).toBe(true);
    await press(wrapper, "Save catalogue entry");
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("ignores an administration response that arrives after settings authority is lost", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { wrapper } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: () => delayed,
    });
    session(1, "user");
    await flushPromises();
    finish(response({ ...skillsCatalogue, requests: [skillRequest] }));
    await flushPromises();
    expect(wrapper.find('[data-test="admin-skill-requests"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Rust");
  });

  it("filters the shared-catalogue review queue by requesting employee, category and current state", async () => {
    const { wrapper } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: (url, init) =>
        url === "/api/capability/skills/admin"
          ? response({
              ...skillsCatalogue,
              requests: [
                skillRequest,
                {
                  ...skillRequest,
                  id: 51,
                  employeeName: "Morgan Two",
                  name: "Drawing",
                  categoryId: 2,
                  state: "approved",
                },
              ],
            })
          : skillsRead(url, init),
    });
    const requests = wrapper.get('[data-test="admin-skill-requests"]');
    expect(requests.text()).toContain("Showing 1 of 2 requests");
    await wrapper.get('[aria-label="Request status"]').setValue("0");
    await wrapper.get('[aria-label="Search requests"]').setValue("mORgAn");
    expect(wrapper.find('[aria-label="Request type"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Request category"]').setValue("3");
    expect(requests.text()).toContain("Showing 1 of 2 requests");
    expect(requests.get("tbody").text()).toContain("Morgan Two");
    expect(requests.get("tbody").text()).not.toContain("Ada One");
    await press(wrapper, "Clear request filters");
    expect(requests.text()).toContain("Showing 1 of 2 requests");
    expect(requests.get("tbody").text()).toContain("Rust");
    await wrapper.get('[aria-label="Search categories"]').setValue("legacy");
    expect(wrapper.get('[data-test="admin-skill-categories"]').text()).toContain(
      "Showing 1 of 3 categories"
    );
    await wrapper.get('[aria-label="Category status"]').setValue("1");
    expect(wrapper.get('[data-test="admin-skill-categories"]').text()).toContain(
      "Showing 0 of 3 categories"
    );
  });

  it("shows merged duplicate requests as read-only history referencing the surviving request", async () => {
    const { wrapper, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: (url, init) =>
        url.endsWith("/admin")
          ? response({
              ...skillsCatalogue,
              requests: [
                skillRequest,
                { ...skillRequest, id: 51, state: "superseded", supersededByRequestId: 50 },
              ],
            })
          : skillsRead(url, init),
    });
    await wrapper.get('[aria-label="Request status"]').setValue("4");
    const row = wrapper.get('[data-test="admin-skill-requests"]').get("tbody");
    expect(row.text()).toContain("Merged");
    expect(row.text()).toContain("Merged into request #50");
    expect(row.text()).not.toContain("Awaiting review");
    expect(row.findAll("button")).toHaveLength(0);
    expect(skillWrites(fetchMock.mock.calls)).toEqual([]);
  });

  it("remembers a successful decision across access refresh and never submits it again", async () => {
    let finish!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    let saved = false;
    const canonical = {
      ...skillRequest,
      state: "rejected",
      decisionReason: "Retained decision",
      version: 3,
    };
    const { wrapper, capability, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: (url, init) => {
        if (url.endsWith("/decision") && init?.method === "POST") return delayed;
        if (url === "/api/capability/skills/admin")
          return response({ ...skillsCatalogue, requests: [saved ? canonical : skillRequest] });
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    await wrapper.get('[aria-label="Review request Rust"]').trigger("click");
    await wrapper.get('[aria-label="Decision"]').setValue("2");
    await wrapper.get('[aria-label="Decision reason"]').setValue("Retained decision");
    await press(wrapper, "Confirm decision");
    capability.error.value = "Access refresh failed";
    await flushPromises();
    expect(wrapper.find('[data-test="admin-skill-requests"]').exists()).toBe(false);
    capability.error.value = "";
    await flushPromises();
    saved = true;
    finish(response(canonical));
    await flushPromises();
    expect(wrapper.get('[role="dialog"]').text()).toContain("Decision saved");
    expect(
      wrapper
        .get('[role="dialog"]')
        .findAll("button")
        .some((button) => button.text() === "Confirm decision")
    ).toBe(false);
    await press(wrapper, "Retry catalogue read");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(skillWrites(fetchMock.mock.calls)).toHaveLength(1);
  });

  it.each(["category", "item", "request"] as const)(
    "retains the %s draft and requires explicit version comparison after a conflict",
    async (target) => {
      const data = { ...copy(skillsCatalogue), requests: [copy(skillRequest)] };
      let firstWrite = true;
      const { wrapper, fetchMock } = await mountPage(SkillSettings, {
        path: "/admin/capability/skills",
        actor: admin,
        sessionRole: "admin",
        fetch: (url, init) => {
          if (init?.method === "POST" || init?.method === "PUT") {
            if (firstWrite) {
              firstWrite = false;
              data.categories[0]!.version = 5;
              data.categories[0]!.name = "Server category";
              data.items[0]!.version = 8;
              data.items[0]!.description = "Other administrator's description";
              data.requests[0]!.version = 4;
              return response(
                { code: "version_conflict", error: "Changed by another administrator" },
                409
              );
            }
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            if (target === "category")
              return response({ ...data.categories[0], name: body.name, version: 6 });
            if (target === "item")
              return response({ ...data.items[0], description: body.description, version: 9 });
            data.requests[0] = {
              ...data.requests[0]!,
              state: "rejected",
              decisionReason: String(body.decisionReason),
              version: 5,
            };
            return response(data.requests[0]);
          }
          if (url === "/api/capability/skills/admin") return response(data);
          throw new Error(`Unexpected API: ${url}`);
        },
      });
      const actionLabel =
        target === "category"
          ? "Edit category Engineering"
          : target === "item"
            ? "Edit entry TypeScript"
            : "Review request Rust";
      const saveLabel =
        target === "category"
          ? "Save category"
          : target === "item"
            ? "Save catalogue entry"
            : "Confirm decision";
      const fieldLabel =
        target === "category"
          ? "Category name"
          : target === "item"
            ? "Entry description"
            : "Decision reason";
      await wrapper.get(`[aria-label="${actionLabel}"]`).trigger("click");
      if (target === "request") await wrapper.get('[aria-label="Decision"]').setValue("2");
      await wrapper.get(`[aria-label="${fieldLabel}"]`).setValue("Retain my wording");
      await press(wrapper, saveLabel);
      const save = () => wrapper.findAll("button").find((button) => button.text() === saveLabel)!;
      expect((save().element as HTMLButtonElement).disabled).toBe(true);
      await press(wrapper, saveLabel);
      expect(skillWrites(fetchMock.mock.calls)).toHaveLength(1);
      await press(wrapper, "Refresh and compare");
      expect((wrapper.get(`[aria-label="${fieldLabel}"]`).element as HTMLInputElement).value).toBe(
        "Retain my wording"
      );
      expect(wrapper.get('[role="dialog"]').text()).toContain(
        `Version ${target === "category" ? 5 : target === "item" ? 8 : 4}`
      );
      await press(wrapper, "Use refreshed version");
      await press(wrapper, saveLabel);
      expect(
        skillWrites(fetchMock.mock.calls).map(
          (write) => (write.body as { version: number }).version
        )
      ).toEqual(target === "category" ? [2, 5] : target === "item" ? [3, 8] : [2, 4]);
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    }
  );

  it.each(["existing", "create", "reject"] as const)(
    "reviews a pending request using the %s decision contract",
    async (mode) => {
      const data = { ...copy(skillsCatalogue), requests: [copy(skillRequest)] };
      const { wrapper, fetchMock } = await mountPage(SkillSettings, {
        path: "/admin/capability/skills",
        actor: admin,
        sessionRole: "admin",
        fetch: (url, init) => {
          if (
            url === "/api/capability/skills/admin/requests/50/decision" &&
            init?.method === "POST"
          ) {
            const saved = {
              ...skillRequest,
              state: mode === "reject" ? ("rejected" as const) : ("approved" as const),
              itemId: mode === "reject" ? null : mode === "create" ? 20 : 10,
              decisionReason: "Reviewed request",
              version: 3,
            };
            data.requests = [saved];
            if (mode === "create")
              data.items.push({
                ...data.items[0]!,
                id: 20,
                name: "Rust",
                description: "Systems language",
                version: 1,
              });
            return response(saved);
          }
          if (url === "/api/capability/skills/admin") return response(data);
          throw new Error(`Unexpected API: ${url}`);
        },
      });
      await wrapper.get('[aria-label="Review request Rust"]').trigger("click");
      await wrapper
        .get('[aria-label="Decision"]')
        .setValue(String(["existing", "create", "reject"].indexOf(mode)));
      const dialog = wrapper.get('[role="dialog"]');
      expect(dialog.text()).toContain("Ada One");
      expect(dialog.text()).toContain("Systems development");
      await wrapper.get('[aria-label="Decision reason"]').setValue("Reviewed request");
      if (mode === "existing") {
        const choices = wrapper.get('[aria-label="Existing catalogue entry"]');
        expect(choices.text()).toContain("TypeScript");
        expect(choices.text()).toContain("Photography");
        expect(choices.text()).not.toContain("BASIC");
        await choices.setValue("0");
      }
      if (mode === "create") {
        await wrapper.get('[aria-label="Approved category"]').setValue("0");
        await wrapper.get('[aria-label="Approved name"]').setValue("Rust");
        await wrapper.get('[aria-label="Approved description"]').setValue("Systems language");
      }
      await press(wrapper, "Confirm decision");
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      const expected =
        mode === "reject"
          ? { version: 2, decision: "reject", decisionReason: "Reviewed request" }
          : mode === "existing"
            ? { version: 2, decision: "approve", decisionReason: "Reviewed request", itemId: 10 }
            : {
                version: 2,
                decision: "approve",
                decisionReason: "Reviewed request",
                itemId: null,
                categoryId: 1,
                name: "Rust",
                description: "Systems language",
              };
      expect(skillWrites(fetchMock.mock.calls)).toEqual([
        {
          url: "/api/capability/skills/admin/requests/50/decision",
          method: "POST",
          body: expected,
        },
      ]);
      expect(wrapper.get('[data-test="admin-skill-requests"]').text()).toContain(
        "Showing 0 of 1 requests"
      );
      await wrapper.get('[aria-label="Request status"]').setValue("0");
      expect(wrapper.get('[data-test="admin-skill-requests"]').text()).toContain(
        mode === "reject" ? "Rejected" : "Approved"
      );
      if (mode === "create")
        expect(wrapper.get('[data-test="admin-skills-catalogue"]').text()).toContain("Rust");
    }
  );

  it("retries only catalogue discovery when a successful decision's readback fails", async () => {
    let saved = false;
    let readFails = true;
    const { wrapper, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: (url, init) => {
        if (url.endsWith("/decision") && init?.method === "POST") {
          saved = true;
          return response({
            ...skillRequest,
            state: "rejected",
            decisionReason: "Duplicate",
            version: 3,
          });
        }
        if (url === "/api/capability/skills/admin")
          return saved && readFails
            ? response({ error: "Catalogue read unavailable" }, 503)
            : response({
                ...skillsCatalogue,
                requests: [
                  { ...skillRequest, ...(saved ? { state: "rejected", version: 3 } : {}) },
                ],
              });
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    await wrapper.get('[aria-label="Review request Rust"]').trigger("click");
    await wrapper.get('[aria-label="Decision"]').setValue("2");
    await wrapper.get('[aria-label="Decision reason"]').setValue("Duplicate");
    await press(wrapper, "Confirm decision");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Catalogue read unavailable");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Decision saved");
    expect(
      wrapper
        .get('[role="dialog"]')
        .findAll("button")
        .some((button) => button.text() === "Confirm decision")
    ).toBe(false);
    readFails = false;
    await press(wrapper, "Retry catalogue read");
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(skillWrites(fetchMock.mock.calls)).toHaveLength(1);
  });

  it("creates and archives shared catalogue entries with numeric categories, no type and optimistic versions", async () => {
    const data = copy(skillsCatalogue);
    let fail = true;
    const { wrapper, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: (url, init) => {
        if (url === "/api/capability/skills/admin/items" && init?.method === "POST") {
          if (fail) return response({ error: "Catalogue save unavailable" }, 503);
          const item = {
            ...data.items[0]!,
            id: 20,
            name: "Rust",
            description: "Memory safety",
            version: 1,
          };
          data.items.push(item);
          return response(item, 201);
        }
        if (url === "/api/capability/skills/admin/items/10" && init?.method === "PUT") {
          const item = { ...data.items[0]!, active: false, version: 4 };
          data.items[0] = item;
          return response(item);
        }
        if (url === "/api/capability/skills/admin") return response(data);
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    await press(wrapper, "Add catalogue entry");
    expect(wrapper.find('[aria-label="Entry active"]').exists()).toBe(false);
    expect(wrapper.get('[aria-label="Entry category"]').text()).not.toContain("Legacy");
    expect(wrapper.find('[aria-label="Entry type"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Entry category"]').setValue("0");
    await wrapper.get('[aria-label="Entry name"]').setValue("Rust");
    await wrapper.get('[aria-label="Entry description"]').setValue("Memory safety");
    await press(wrapper, "Save catalogue entry");
    expect(wrapper.get('[role="dialog"]').text()).toContain("Catalogue save unavailable");
    expect(
      (wrapper.get('[aria-label="Entry description"]').element as HTMLInputElement).value
    ).toBe("Memory safety");
    fail = false;
    await press(wrapper, "Save catalogue entry");
    expect(wrapper.get('[data-test="admin-skills-catalogue"]').text()).toContain("Rust");
    await wrapper.get('[aria-label="Edit entry TypeScript"]').trigger("click");
    await wrapper.get('[aria-label="Entry active"]').setValue(false);
    await press(wrapper, "Save catalogue entry");
    expect(wrapper.get('[data-test="admin-skills-catalogue"]').get("tbody").text()).not.toContain(
      "TypeScript"
    );
    expect(skillWrites(fetchMock.mock.calls)).toEqual([
      {
        url: "/api/capability/skills/admin/items",
        method: "POST",
        body: {
          categoryId: 1,
          name: "Rust",
          description: "Memory safety",
          active: true,
        },
      },
      {
        url: "/api/capability/skills/admin/items",
        method: "POST",
        body: {
          categoryId: 1,
          name: "Rust",
          description: "Memory safety",
          active: true,
        },
      },
      {
        url: "/api/capability/skills/admin/items/10",
        method: "PUT",
        body: {
          categoryId: 1,
          name: "TypeScript",
          description: "Typed applications",
          active: false,
          version: 3,
        },
      },
    ]);
  });

  it("uses only settings-scoped shared catalogue reads and searchable category and status filters", async () => {
    const { wrapper, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: skillsRead,
    });
    expect(fetchMock.mock.calls).toEqual([
      ["/api/capability/skills/admin", { method: "GET", cache: "no-store" }],
    ]);
    const table = wrapper.get('[data-test="admin-skills-catalogue"]');
    expect(table.text()).toContain("Showing 2 of 4 catalogue entries");
    await wrapper.get('[aria-label="Catalogue status"]').setValue("0");
    expect(table.text()).toContain("Showing 4 of 4 catalogue entries");
    await wrapper.get('[aria-label="Search catalogue"]').setValue("LEGACY");
    expect(table.text()).toContain("Showing 1 of 4 catalogue entries");
    expect(table.get("tbody").text()).toContain("BASIC");
    await press(wrapper, "Clear catalogue filters");
    expect(table.text()).toContain("Showing 2 of 4 catalogue entries");
    expect(wrapper.find('[aria-label="Catalogue entry type"]').exists()).toBe(false);
    expect(table.findAll("thead th").map((header) => header.text())).not.toContain("Type");
    await wrapper.get('[aria-label="Catalogue category"]').setValue("2");
    expect(table.get("tbody").text()).toContain("Photography");
    expect(table.get("tbody").text()).not.toContain("TypeScript");
    for (const row of table.findAll("tbody tr"))
      expect(row.findAll("td")).toHaveLength(table.findAll("thead th").length);
    expect(wrapper.text()).toContain("does not grant access to employee profiles");
  });

  it.each(["manager", "user", "recruiter"] as const)(
    "does not read catalogue administration for %s",
    async (role) => {
      const { wrapper, fetchMock } = await mountPage(SkillSettings, {
        path: "/admin/capability/skills",
        sessionRole: role,
        fetch: skillsRead,
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(wrapper.find('[data-test="admin-skills-catalogue"]').exists()).toBe(false);
    }
  );

  it("creates a category and archives an existing category using its current version, without deletion", async () => {
    const data = copy(skillsCatalogue);
    const { wrapper, fetchMock } = await mountPage(SkillSettings, {
      path: "/admin/capability/skills",
      actor: admin,
      sessionRole: "admin",
      fetch: (url, init) => {
        if (url === "/api/capability/skills/admin/categories" && init?.method === "POST") {
          const category = { id: 4, name: "Programming languages", active: true, version: 1 };
          data.categories.push(category);
          return response(category, 201);
        }
        if (url === "/api/capability/skills/admin/categories/1" && init?.method === "PUT") {
          const category = { id: 1, name: "Engineering", active: false, version: 3 };
          data.categories = data.categories.map((entry) => (entry.id === 1 ? category : entry));
          return response(category);
        }
        if (url === "/api/capability/skills/admin") return response(data);
        throw new Error(`Unexpected API: ${url}`);
      },
    });
    await press(wrapper, "Add category");
    expect(wrapper.find('[aria-label="Category active"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Category name"]').setValue("Programming languages");
    await press(wrapper, "Save category");
    expect(wrapper.get('[data-test="admin-skill-categories"]').text()).toContain(
      "Programming languages"
    );
    await wrapper.get('[aria-label="Edit category Engineering"]').trigger("click");
    await wrapper.get('[aria-label="Category active"]').setValue(false);
    await press(wrapper, "Save category");
    expect(wrapper.get('[data-test="admin-skills-catalogue"]').text()).toContain(
      "Showing 1 of 4 catalogue entries"
    );
    expect(skillWrites(fetchMock.mock.calls)).toEqual([
      {
        url: "/api/capability/skills/admin/categories",
        method: "POST",
        body: { name: "Programming languages", active: true },
      },
      {
        url: "/api/capability/skills/admin/categories/1",
        method: "PUT",
        body: { name: "Engineering", active: false, version: 2 },
      },
    ]);
  });
});
