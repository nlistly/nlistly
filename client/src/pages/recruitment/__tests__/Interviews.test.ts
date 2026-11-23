import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type { InterviewWithPanelMemberInfo, SecurityRole } from "@nlistly/shared";
import Interviews from "@/pages/recruitment/Interviews.vue";
import { localDateKey } from "@/lib/common/dateRange";
import { clearSession } from "@/composables/platform/useCurrentUser";

const SLOT_STUB = { template: "<div><slot /></div>" };

const STUBS = {
  "loading-indicator": true,
  "v-card": SLOT_STUB,
  "v-card-text": SLOT_STUB,
  "v-row": SLOT_STUB,
  "v-col": SLOT_STUB,
  "v-btn": {
    props: ["to", "disabled"],
    template:
      '<a v-if="to && !disabled" :href="to"><slot /></a><button v-else :disabled="disabled"><slot /></button>',
  },
  "v-icon": true,
  "v-chip": { template: '<span class="chip-stub"><slot /></span>' },
  "v-tooltip": {
    template: '<div class="v-tooltip-stub"><slot name="activator" :props="{}" /><slot /></div>',
  },
  "v-text-field": {
    props: ["modelValue", "label", "type"],
    template:
      '<input class="v-text-field-stub" :data-label="label" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  "v-select": {
    props: { modelValue: {}, items: {}, label: {}, itemValue: { default: "value" } },
    template:
      `<select class="v-select-stub" multiple :data-label="label" @change="$emit('update:modelValue', ` +
      `items.filter(item => Array.from($event.target.selectedOptions).map(o => o.value).includes(String(typeof item === 'object' ? item[itemValue] : item))).map(item => typeof item === 'object' ? item[itemValue] : item))">` +
      `<option v-for="item in items" :key="String(typeof item === 'object' ? item[itemValue] : item)" :value="String(typeof item === 'object' ? item[itemValue] : item)">` +
      `{{ item.title ?? item.name ?? item }}</option></select>`,
  },
  "v-spacer": true,
  "router-link": { template: "<a><slot /></a>" },
  "v-data-table": {
    props: ["items"],
    template: '<table><slot name="item" v-for="item in items" :item="item" /></table>',
  },
};

function interview(over: Partial<InterviewWithPanelMemberInfo> = {}): InterviewWithPanelMemberInfo {
  return {
    id: 7,
    rarApplicantId: 42,
    interviewType: "technical",
    scheduledAt: "2026-10-01T09:00:00Z",
    durationMinutes: 60,
    locationId: 1,
    locationName: "Adelaide",
    roomId: 1,
    roomName: "A1",
    panelMembers: [],
    applicantFirstName: "Sam",
    applicantLastName: "Applicant",
    rarReq: "REQ-1",
    rarId: 9,
    roleName: "Software Engineer",
    panelMemberNames: "Jane Doe",
    publishedCount: 0,
    isComplete: false,
    ...over,
  };
}

function panelMember(id: number, published = false) {
  return {
    id,
    firstName: "Panel",
    lastName: `Member${id}`,
    namecode: `pm${id}`,
    finalSummary: null,
    published,
  };
}

async function mountPage(
  role: SecurityRole,
  interviews: InterviewWithPanelMemberInfo[] = [interview()]
) {
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/interviews", component: Interviews },
      { path: "/rar/:rarId", component: { template: "<div/>" } },
      { path: "/", component: { template: "<div/>" } },
    ],
  });
  await router.push("/interviews");
  await router.isReady();

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url === "/api/auth/me"
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              username: "ann",
              displayName: "Ann A",
              role,
              employeeId: 42,
              firstName: "Ann",
              lastName: "A",
              preferredScheme: null,
              preferredMode: null,
            }),
          }
        : ({ ok: true, status: 200, json: async () => interviews } as unknown as Record<
            string,
            unknown
          >)
    )
  );

  const wrapper = mount(Interviews, { global: { plugins: [router], stubs: STUBS } });
  await flushPromises();
  return { wrapper, router };
}

async function setText(
  wrapper: Awaited<ReturnType<typeof mountPage>>["wrapper"],
  label: string,
  value: string
) {
  await wrapper.find(`input[data-label="${label}"]`).setValue(value);
  await flushPromises();
}
async function setSelect(
  wrapper: Awaited<ReturnType<typeof mountPage>>["wrapper"],
  label: string,
  values: string[]
) {
  await wrapper.find(`select[data-label="${label}"]`).setValue(values);
  await flushPromises();
}

beforeEach(() => {
  clearSession();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Interviews page - Role cell", () => {
  it.each(["recruiter", "manager", "admin"] as SecurityRole[])(
    "role %s links the role to that RAR's applicant board",
    async (role) => {
      const { wrapper } = await mountPage(role);
      const link = wrapper.find("a[href='/rar/9']");
      expect(link.exists()).toBe(true);
      expect(link.text()).toContain("Software Engineer");
    }
  );

  it("a plain user gets the role as a chip, with no link to the board", async () => {
    const { wrapper } = await mountPage("user");

    expect(wrapper.text()).toContain("Software Engineer");
    expect(wrapper.find("a[href='/rar/9']").exists()).toBe(false);
    expect(wrapper.find("a[href^='/rar/']").exists()).toBe(false);
    const roleCell = wrapper.get("tr").findAll("td")[3]!;
    expect(roleCell.get(".chip-stub").text()).toBe("Software Engineer");
    expect(roleCell.find("button, a").exists()).toBe(false);
  });

  it("still shows the row's other cells to a plain user", async () => {
    const { wrapper } = await mountPage("user");
    expect(wrapper.text()).toContain("Sam Applicant");
    expect(wrapper.text()).toContain("Adelaide");
    expect(wrapper.text()).toContain("Technical");
  });

  it("only a panel member can open an interview's details page", async () => {
    const mine = interview({ id: 1, panelMembers: [panelMember(42, true)] });
    const theirs = interview({ id: 2, applicantFirstName: "Ada", panelMembers: [panelMember(7)] });
    const { wrapper } = await mountPage("recruiter", [mine, theirs]);

    const views = wrapper.findAll("a, button").filter((b) => b.text() === "View");
    expect(views).toHaveLength(2);
    expect(views[0]!.attributes("disabled")).toBeUndefined();
    expect(views[0]!.attributes("href")).toBe("/interviews/1");
    expect(views[1]!.attributes("disabled")).toBeDefined();
    expect(views[1]!.attributes("href")).toBeUndefined();
    const calendars = wrapper.findAll("button").filter((b) => b.text() === "Outlook");
    expect(calendars).toHaveLength(2);
    expect(calendars[0]!.attributes("disabled")).toBeUndefined();
    expect(calendars[1]!.attributes("disabled")).toBeUndefined();
  });

  it.each(["recruiter", "manager", "admin"] as SecurityRole[])(
    "permits %s schedulers to download an authorized nonpanel row without private View",
    async (role) => {
      const { wrapper } = await mountPage(role);
      expect(
        wrapper
          .findAll("button")
          .find((button) => button.text() === "Outlook")!
          .attributes("disabled")
      ).toBeUndefined();
      expect(
        wrapper
          .findAll("button")
          .find((button) => button.text() === "View")!
          .attributes("disabled")
      ).toBeDefined();
      expect(wrapper.find("a[href='/interviews/7']").exists()).toBe(false);
    }
  );

  it("permits a plain valid panelist calendar, but not a nonpanel row", async () => {
    const { wrapper } = await mountPage("user", [
      interview({ panelMembers: [panelMember(42)] }),
      interview({ id: 8 }),
    ]);
    const calendars = wrapper.findAll("button").filter((button) => button.text() === "Outlook");
    expect(calendars.map((button) => button.attributes("disabled") !== undefined)).toEqual([
      false,
      true,
    ]);
  });

  it("tells a recruiter the list is the whole schedule, not just their own", async () => {
    const { wrapper } = await mountPage("recruiter");
    expect(wrapper.text()).toContain("Every interview across all recruitment requests.");
  });

  it("tells a plain user the list is their own panel's", async () => {
    const { wrapper } = await mountPage("user");
    expect(wrapper.text()).toContain("All your conducted and upcoming interviews.");
  });
});

describe("Interviews page - column filters", () => {
  const engineer = interview({
    id: 1,
    applicantFirstName: "Sam",
    applicantLastName: "Applicant",
    roleName: "Software Engineer",
    interviewType: "technical",
    locationName: "Adelaide",
    publishedCount: 0,
    isComplete: false,
    panelMembers: [panelMember(11)],
  });
  const analyst = interview({
    id: 2,
    applicantFirstName: "Ada",
    applicantLastName: "Byron",
    roleName: "Data Analyst",
    interviewType: "soft-skills",
    locationName: "Melbourne",
    publishedCount: 1,
    isComplete: false,
    panelMembers: [panelMember(12)],
  });
  const finished = interview({
    id: 3,
    applicantFirstName: "Rex",
    applicantLastName: "Cho",
    roleName: null,
    interviewType: "technical",
    locationName: "Melbourne",
    publishedCount: 2,
    isComplete: true,
    panelMembers: [panelMember(12, true)],
  });
  const rows = [engineer, analyst, finished];

  function shown(
    wrapper: Awaited<ReturnType<typeof mountPage>>["wrapper"],
    candidates: string[]
  ): string[] {
    return wrapper
      .findAll("td")
      .map((cell) => cell.text())
      .filter((text) => candidates.includes(text));
  }

  const allRows = ["Sam Applicant", "Ada Byron", "Rex Cho"];

  it("hides complete interviews by default, and the Status filter brings them back", async () => {
    const { wrapper } = await mountPage("recruiter", rows);

    expect(shown(wrapper, allRows)).toEqual(["Sam Applicant", "Ada Byron"]);
    expect(wrapper.text()).toContain("Showing 2 of 3 interviews");

    await setSelect(wrapper, "Status", ["complete"]);
    expect(shown(wrapper, allRows)).toEqual(["Rex Cho"]);
    expect(wrapper.text()).toContain("Showing 1 of 3 interviews");
  });

  it("filters by applicant name", async () => {
    const { wrapper } = await mountPage("recruiter", rows);
    await setText(wrapper, "Applicant", "ada");

    expect(shown(wrapper, allRows)).toEqual(["Ada Byron"]);
  });

  it("filters by location", async () => {
    const { wrapper } = await mountPage("recruiter", rows);
    await setSelect(wrapper, "Location", ["Melbourne"]);

    expect(shown(wrapper, allRows)).toEqual(["Ada Byron"]);

    await setSelect(wrapper, "Status", ["complete"]);
    expect(shown(wrapper, allRows)).toEqual(["Rex Cho"]);
  });

  it("filters by role", async () => {
    const { wrapper } = await mountPage("recruiter", rows);
    await setSelect(wrapper, "Role", ["Software Engineer"]);
    expect(shown(wrapper, allRows)).toEqual(["Sam Applicant"]);
  });

  it("offers named roles without dropping no-role interviews from the unfiltered list", async () => {
    const { wrapper } = await mountPage("recruiter", rows);
    expect(
      wrapper
        .get('select[data-label="Role"]')
        .findAll("option")
        .map((o) => o.text())
    ).toEqual(["Data Analyst", "Software Engineer"]);
    await setSelect(wrapper, "Status", ["complete"]);
    expect(shown(wrapper, allRows)).toEqual(["Rex Cho"]);
  });

  it("filters by interview type", async () => {
    const { wrapper } = await mountPage("recruiter", rows);
    await setSelect(wrapper, "Interview Type", ["soft-skills"]);

    expect(shown(wrapper, allRows)).toEqual(["Ada Byron"]);
  });

  it("filters by the status the row's chip shows", async () => {
    const { wrapper } = await mountPage("recruiter", rows);

    await setSelect(wrapper, "Status", ["complete"]);
    expect(shown(wrapper, allRows)).toEqual(["Rex Cho"]);

    await setSelect(wrapper, "Status", ["published"]);
    expect(shown(wrapper, allRows)).toEqual(["Ada Byron"]);

    await setSelect(wrapper, "Status", ["in-progress"]);
    expect(shown(wrapper, allRows)).toEqual(["Sam Applicant"]);
  });

  it("filters by panel member", async () => {
    const { wrapper } = await mountPage("recruiter", rows);
    await setSelect(wrapper, "Panel member", ["11"]);

    expect(shown(wrapper, allRows)).toEqual(["Sam Applicant"]);
  });

  it("filters interviews to a date range, ignoring the times of day", async () => {
    const morning = new Date(2026, 9, 15, 8, 0);
    const evening = new Date(2026, 9, 15, 20, 0);
    const nextDay = new Date(2026, 9, 16, 9, 0);
    const day = localDateKey(morning);
    const dateRows = ["Morning One", "Evening Two", "Next Day"];
    const { wrapper } = await mountPage("recruiter", [
      interview({
        id: 1,
        applicantFirstName: "Morning",
        applicantLastName: "One",
        scheduledAt: morning.toISOString(),
      }),
      interview({
        id: 2,
        applicantFirstName: "Evening",
        applicantLastName: "Two",
        scheduledAt: evening.toISOString(),
      }),
      interview({
        id: 3,
        applicantFirstName: "Next",
        applicantLastName: "Day",
        scheduledAt: nextDay.toISOString(),
      }),
    ]);

    await setText(wrapper, "Date from", day);
    await setText(wrapper, "Date to", day);
    expect(shown(wrapper, dateRows)).toEqual(["Morning One", "Evening Two"]);

    await setText(wrapper, "Date to", "");
    expect(shown(wrapper, dateRows)).toEqual(["Morning One", "Evening Two", "Next Day"]);

    await setText(wrapper, "Date from", localDateKey(nextDay));
    expect(shown(wrapper, dateRows)).toEqual(["Next Day"]);
  });

  it("combines filters, and Clear filters puts the default view back", async () => {
    const { wrapper } = await mountPage("recruiter", rows);

    await setSelect(wrapper, "Location", ["Melbourne"]);
    await setText(wrapper, "Applicant", "ada");
    expect(shown(wrapper, allRows)).toEqual(["Ada Byron"]);
    expect(wrapper.text()).toContain("Showing 1 of 3 interviews");

    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Clear filters")!
      .trigger("click");
    await flushPromises();
    expect(shown(wrapper, allRows)).toEqual(["Sam Applicant", "Ada Byron"]);
    expect(wrapper.text()).toContain("Showing 2 of 3 interviews");
  });
});
