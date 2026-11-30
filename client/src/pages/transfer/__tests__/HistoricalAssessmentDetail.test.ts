import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import type { HistoricalAssessmentDetail } from "@nlistly/shared";
import HistoricalAssessmentDetailPage from "@/pages/transfer/HistoricalAssessmentDetail.vue";
import { adoptSession, clearSession } from "@/composables/platform/useCurrentUser";

const slot = { template: "<div><slot /></div>" };
const stubs = {
  "page-header": {
    props: ["title", "subtitle"],
    template: "<header><h1>{{ title }}</h1><p>{{ subtitle }}</p></header>",
  },
  "notice-message": slot,
  "v-alert": slot,
  "v-card": { template: '<section><slot name="title" /><slot /></section>' },
  "v-card-text": slot,
  "v-row": slot,
  "v-col": slot,
  "v-chip": slot,
  "loading-indicator": slot,
  "v-btn": {
    props: ["to", "disabled"],
    template: '<button :data-to="to" :disabled="disabled"><slot /></button>',
  },
};
const detail: HistoricalAssessmentDetail = {
  id: 70,
  employeeId: 8,
  employeeName: "Alex Example",
  competencyId: 10,
  competencyName: "Engineer",
  disciplineName: "Software",
  assessmentDate: "2020-03-02",
  assessorName: "Unknown <assessor>",
  assessorVerified: false,
  importedAt: "2026-11-16T00:00:00Z",
  frameworkVersionId: 20,
  sourceFilename: "alex_2020.xlsx",
  sourceQualification: "Cached highest achieved",
  framework: {
    competencyId: 10,
    competencyName: "Engineer",
    disciplineId: 2,
    disciplineName: "Software",
    scaleVersionId: 30,
    levels: [
      { rank: 1, label: "0" },
      { rank: 2, label: "Practising" },
    ],
    criteria: [
      {
        criterionId: 40,
        criterionRevision: 1,
        name: "Design",
        description: "Pinned description",
        anchors: [{ rank: 1, text: "Pinned anchor" }],
        targetRank: 2,
      },
      {
        criterionId: 41,
        criterionRevision: 2,
        name: "Unassessed criterion",
        description: "",
        anchors: [],
        targetRank: 1,
      },
    ],
  },
  selfAnswers: [
    {
      criterionId: 40,
      rank: 1,
      narrative: "<img src=x onerror=alert(1)>\n  Self evidence",
      links: [],
    },
  ],
  assessorAnswers: [
    { criterionId: 40, rank: 2, narrative: "Original assessor comment\nSecond line", links: [] },
  ],
  sourceRows: [],
};
function response(value: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => value } as Response;
}
async function setup(id = "70") {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: "/data-transfer/historical-assessments",
        component: { template: "<p>Private history</p>" },
      },
      {
        path: "/data-transfer/historical-assessments/:id",
        component: HistoricalAssessmentDetailPage,
      },
    ],
  });
  await router.push(`/data-transfer/historical-assessments/${id}`);
  await router.isReady();
  const wrapper = mount(defineComponent({ template: "<router-view />" }), {
    global: { plugins: [router], stubs },
  });
  await flushPromises();
  return { wrapper, router };
}
beforeEach(() =>
  adoptSession({
    username: "subject",
    displayName: null,
    employeeId: 8,
    firstName: "Alex",
    lastName: "Example",
    role: "user",
    preferredMode: null,
    preferredScheme: null,
  })
);
afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("private historical assessment detail", () => {
  it("shows pinned assessor evidence outside the qualification without inventing a framework target", async () => {
    const record = structuredClone(detail);
    record.sourceRows.push({
      row: 4,
      area: "Projects",
      code: "PM3_3",
      title: "Project objectives",
      selfScore: "0",
      evidence: "",
      assessorScore: "1",
      notes: "Lead example",
      mappedCriterion: {
        criterionId: 42,
        criterionRevision: 1,
        code: "PM3_3",
        name: "Project objectives",
        description: "Pinned project scope",
        anchors: [],
      },
    });
    record.selfAnswers.push({ criterionId: 42, rank: null, narrative: "", links: [] });
    record.assessorAnswers.push({ criterionId: 42, rank: 2, narrative: "Lead example", links: [] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(record))
    );
    const { wrapper } = await setup();
    expect(wrapper.get('[data-test="assessor-42"]').text()).toContain("Practising");
    expect(wrapper.get('[data-test="self-42"]').text()).toContain("Not assessed");
    expect(wrapper.text()).toContain("Outside qualification expectations");
    expect(record.framework.criteria.some((criterion) => criterion.criterionId === 42)).toBe(false);
    wrapper.unmount();
  });

  it.each(["success", "error"])(
    "ignores stale detail %s after navigation and clears the previous private record immediately",
    async (completion) => {
      let resolve!: (value: Response) => void;
      let reject!: (failure: Error) => void;
      const pending = new Promise<Response>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string) =>
          url.endsWith("/70")
            ? pending
            : Promise.resolve(response({ ...detail, id: 71, employeeName: "Bea Example" }))
        )
      );
      const { wrapper, router } = await setup();
      await router.push("/data-transfer/historical-assessments/71");
      await flushPromises();
      expect(wrapper.get("h1").text()).toBe("Bea Example");
      if (completion === "success") resolve(response(detail));
      else reject(new Error("Obsolete private failure"));
      await flushPromises();
      expect(wrapper.get("h1").text()).toBe("Bea Example");
      expect(wrapper.text()).not.toContain("Obsolete");
      await router.push("/data-transfer/historical-assessments/070");
      await flushPromises();
      expect(wrapper.text()).not.toContain("Bea Example");
      expect(wrapper.text()).toContain("not found or not permitted");
    }
  );

  it("renders a safe private read failure and recovers with read-only route re-entry", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ error: "Missing" }, 404))
      .mockResolvedValue(response(detail));
    vi.stubGlobal("fetch", fetch);
    const { wrapper, router } = await setup();
    expect(wrapper.text()).toContain("not found or not permitted");
    expect(wrapper.find('[data-test="self-40"]').exists()).toBe(false);
    await router.push(wrapper.get("button").attributes("data-to")!);
    await flushPromises();
    expect(wrapper.findComponent(HistoricalAssessmentDetailPage).exists()).toBe(false);
    await router.push("/data-transfer/historical-assessments/70");
    await flushPromises();
    expect(wrapper.get("h1").text()).toBe("Alex Example");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls).toEqual([
      ["/api/data-transfer/historical/records/70", { cache: "no-store" }],
      ["/api/data-transfer/historical/records/70", { cache: "no-store" }],
    ]);
    wrapper.unmount();
  });
  it("displays pinned proficiency labels without appending numeric ranks", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(detail))
    );
    const { wrapper } = await setup();
    expect(wrapper.get('[data-test="assessor-40"]').text()).toContain("Practising");
    expect(wrapper.get('[data-test="self-40"]').text()).not.toContain("rank");
    expect(wrapper.text()).not.toMatch(/\(rank \d+\)|Recorded rank|configured rank/);
  });
  it("renders the pinned historical record read-only, keeping self and assessor evidence separate and raw", async () => {
    const fetch = vi.fn(async () => response(detail));
    vi.stubGlobal("fetch", fetch);
    const { wrapper } = await setup();
    expect(wrapper.get("h1").text()).toBe("Alex Example");
    expect(wrapper.get("button").attributes("data-to")).toBe(
      "/data-transfer/historical-assessments"
    );
    expect(wrapper.text()).toContain("Engineer");
    expect(wrapper.text()).toContain("Software");
    expect(wrapper.text()).toContain("2020-03-02");
    expect(wrapper.text()).toContain("alex_2020.xlsx");
    expect(wrapper.text()).toContain("2026-11-16");
    expect(wrapper.text()).toContain("Historical qualification");
    expect(wrapper.text()).toContain("Original source qualification text (not a separate award)");
    expect(wrapper.text()).toContain("does not establish employee authorship, approval or access");
    expect(wrapper.text()).toContain("Unverified");
    expect(wrapper.find("a").exists()).toBe(false);
    expect(wrapper.get('[data-test="self-40"]').text()).toContain("0");
    expect(wrapper.get('[data-test="self-40"]').text()).not.toContain("rank");
    expect(wrapper.get('[data-test="self-40"]').text()).toContain("<img src=x onerror=alert(1)>");
    expect(wrapper.get('[data-test="assessor-40"]').text()).toContain("Practising");
    expect(wrapper.get('[data-test="assessor-40"]').text()).not.toContain("rank");
    expect(wrapper.get('[data-test="assessor-40"]').text()).not.toContain("Self evidence");
    expect(wrapper.get('[data-test="self-41"]').text()).toContain("Not assessed");
    expect(wrapper.get('[data-test="self-40"] .historical-narrative').element.textContent).toBe(
      detail.selfAnswers[0]!.narrative
    );
    expect(wrapper.find("img").exists()).toBe(false);
    expect(wrapper.find("input, textarea, select").exists()).toBe(false);
    expect(fetch).toHaveBeenCalledWith("/api/data-transfer/historical/records/70", {
      cache: "no-store",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
