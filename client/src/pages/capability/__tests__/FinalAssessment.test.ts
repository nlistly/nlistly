import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises } from "@vue/test-utils";
import type { CapabilityReviewDetail } from "@nlistly/shared";
import ReviewDetail from "@/pages/capability/ReviewDetail.vue";
import ReportChart from "@/components/recruitment/ReportChart.vue";
import { clearSession } from "@/composables/platform/useCurrentUser";
import { context, copy, detail, mountPage, press, response, writes } from "./helpers";
import { qualityStageLabels } from "@/lib/capability/capabilityReport";

vi.mock("@/components/recruitment/ReportChart.vue", async () => ({
  default: (await import("./helpers")).assessmentChartStub,
}));

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function finalReview(): CapabilityReviewDetail {
  return {
    ...copy(detail),
    state: "reviewer_submitted",
    nextActor: "approver",
    selfAssessment: {
      id: 8,
      reviewId: 50,
      phase: "self",
      authorEmployeeId: 1,
      version: 2,
      submittedAt: "2026-11-08T00:00:00Z",
      supersededAt: null,
      answers: [
        {
          criterionId: 30,
          rank: 2,
          narrative: "Employee's explanation",
          links: ["https://example.test/self"],
        },
      ],
    },
    reviewerAssessment: {
      id: 9,
      reviewId: 50,
      phase: "reviewer",
      authorEmployeeId: 2,
      version: 2,
      submittedAt: "2026-11-09T00:00:00Z",
      supersededAt: null,
      answers: [
        {
          criterionId: 30,
          rank: 1,
          narrative: "Manager's rationale",
          links: ["https://example.test/manager"],
        },
      ],
    },
  };
}
const routes = [
  { path: "/capability/reviews/:id", component: ReviewDetail },
  { path: "/capability/discipline", component: { template: "<p>Discipline dashboard</p>" } },
  { path: "/elsewhere", component: { template: "<p>Elsewhere</p>" } },
];
const actor = { ...context, employeeId: 3, disciplineIds: [5] };
const open = (server: CapabilityReviewDetail = finalReview()) =>
  mountPage(ReviewDetail, {
    path: "/capability/reviews/50",
    routes,
    actor,
    fetch: (url) => response(url.endsWith("/actions") ? [] : server),
  });

describe("discipline lead final assessment", () => {
  it("bounds and centres the rating comparison while retaining the evidence panels", async () => {
    const { wrapper } = await open();
    const card = wrapper.get('[data-test="final-criterion-30"]');
    const guidance = wrapper
      .findAll("p")
      .find((paragraph) => paragraph.text().startsWith("Private draft - only you"))!;
    expect(guidance.text().replace(/\s+/g, " ")).toBe(
      "Private draft - only you can see this assessment. Review the submitted evidence below, then record your own rating and comments. Your submitted ratings will be the final ratings used for gaps and reporting."
    );
    const chart = card.findComponent(ReportChart);
    expect(chart.classes()).toEqual(expect.arrayContaining(["rating-comparison", "mx-auto"]));
    const source = readFileSync("src/components/capability/FinalAssessmentCriterion.vue", "utf8");
    const rule = source.match(/\.rating-comparison\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(rule).toMatch(/width:\s*100%;/);
    expect(rule).toMatch(/max-width:\s*28rem;/);
    for (const panel of ["criterion-target", "employee-evidence", "manager-evidence"])
      expect(card.get(`[data-test="${panel}"]`).isVisible()).toBe(true);
    wrapper.unmount();
  });

  it.each([0, 99])(
    "does not invent a bar for an unassessed or unavailable submitted level (%s)",
    async (invalidRank) => {
      const server = finalReview();
      server.selfAssessment!.answers[0]!.rank = null;
      server.reviewerAssessment!.answers[0]!.rank = invalidRank;
      const { wrapper, fetchMock } = await open(server);
      const chart = wrapper.findComponent(ReportChart);
      expect(chart.exists()).toBe(true);
      const option = chart.props("option") as {
        xAxis: { data: string[] };
        series: Array<{ data: Array<{ value: number | null }> }>;
      };
      expect(option.series[0]!.data.map((point) => point.value)).toEqual([null, 2, null]);
      expect(option.xAxis.data).toEqual([
        "Employee\nNot assessed",
        "Target",
        "Manager\nUnavailable level",
      ]);
      expect(chart.attributes("aria-label")).toContain("Employee: Not assessed");
      expect(chart.attributes("aria-label")).toContain("Manager: Unavailable level");
      expect(writes(fetchMock)).toEqual([]);
      wrapper.unmount();
    }
  );

  it("describes validated reporting evidence without attributing final lead ratings to the manager", () => {
    expect(qualityStageLabels.validated).toBe("Validated comparable assessment evidence");
  });

  it.each(["save", "decision", "readback"] as const)(
    "does not navigate or replay submission after a %s failure",
    async (failure) => {
      let server = finalReview();
      let committed = false;
      const { wrapper, router, fetchMock } = await mountPage(ReviewDetail, {
        path: "/capability/reviews/50",
        routes,
        actor,
        fetch: (url, init) => {
          if (url.endsWith("/actions")) return response([]);
          if (init?.method === "PUT") {
            if (failure === "save") return response({ error: "Synthetic save failure" }, 503);
            const body = JSON.parse(String(init.body));
            server = {
              ...server,
              version: server.version + 1,
              approverAssessment: {
                id: 10,
                reviewId: 50,
                phase: "approver",
                authorEmployeeId: 3,
                version: 1,
                answers: body.answers,
                submittedAt: null,
                supersededAt: null,
              },
            };
          }
          if (init?.method === "POST") {
            if (failure === "decision")
              return response({ error: "Synthetic decision failure" }, 503);
            committed = true;
            server = {
              ...server,
              state: "approved",
              approverAssessment: {
                ...server.approverAssessment!,
                submittedAt: "2026-11-20T00:00:00Z",
              },
            };
          }
          if (committed && failure === "readback" && (init?.method ?? "GET") === "GET")
            return response({ error: "Synthetic readback failure" }, 503);
          return response(server);
        },
      });
      await wrapper.get('[aria-label="Lead proficiency for DELIVERY: Delivery"]').setValue("2");
      await wrapper
        .get('[aria-label="Lead narrative for DELIVERY: Delivery"]')
        .setValue("Retain my final comments");
      await press(wrapper, "Submit final assessment");
      await press(wrapper, "Submit and approve");
      expect(router.currentRoute.value.path).toBe("/capability/reviews/50");
      expect(writes(fetchMock).filter((write) => write.method === "POST")).toHaveLength(
        failure === "save" ? 0 : 1
      );
      if (failure === "readback") {
        expect(wrapper.text()).toContain(
          "Final assessment submitted, but the latest review could not be loaded"
        );
        expect(
          wrapper
            .get('[aria-label="Lead proficiency for DELIVERY: Delivery"]')
            .attributes("readonly")
        ).toBeDefined();
        expect(
          wrapper.findAll("button").some((button) => button.text() === "Submit final assessment")
        ).toBe(false);
      } else {
        expect(
          (
            wrapper.get('[aria-label="Lead narrative for DELIVERY: Delivery"]')
              .element as HTMLInputElement
          ).value
        ).toBe("Retain my final comments");
      }
      wrapper.unmount();
    }
  );

  it("retains an explicit primary choice while saving and reading back a lead draft", async () => {
    const server = finalReview();
    server.activeAwards = [
      {
        id: 99,
        employeeId: 1,
        competencyId: 11,
        reviewId: 49,
        awardedAt: "2026-10-01",
        awardedByEmployeeId: 3,
        revokedAt: null,
        version: 1,
        primary: true,
      },
    ];
    const { wrapper } = await open(server);
    const primary = wrapper.get('[aria-label="Make this qualification primary"]');
    await primary.setValue(true);
    await wrapper
      .get('[aria-label="Lead narrative for DELIVERY: Delivery"]')
      .setValue("Partial lead draft");
    await press(wrapper, "Save draft");
    expect((primary.element as HTMLInputElement).checked).toBe(true);
    wrapper.unmount();
  });

  it.each([1, 2, 3])(
    "shows immutable final ratings alongside earlier evidence for submitted-review participant %s",
    async (employeeId) => {
      const server = finalReview();
      server.state = "approved";
      server.approverAssessment = {
        ...server.reviewerAssessment!,
        id: 10,
        phase: "approver",
        authorEmployeeId: 3,
        answers: [{ criterionId: 30, rank: 2, narrative: "Submitted lead conclusion", links: [] }],
      };
      const { wrapper, fetchMock } = await mountPage(ReviewDetail, {
        path: "/capability/reviews/50",
        routes,
        actor: { ...actor, employeeId },
        fetch: (url) => response(url.endsWith("/actions") ? [] : server),
      });
      const card = wrapper.get('[data-test="final-criterion-30"]');
      expect(card.findAll(".evidence-panel").map((panel) => panel.attributes("data-test"))).toEqual(
        ["employee-evidence", "criterion-target", "manager-evidence"]
      );
      expect(card.text()).toContain("Submitted lead conclusion");
      expect(card.text()).toContain("Employee's explanation");
      expect(card.text()).toContain("Manager's rationale");
      expect(
        card.get('[aria-label="Lead proficiency for DELIVERY: Delivery"]').attributes("readonly")
      ).toBeDefined();
      expect(card.find('[aria-label="Lead narrative for DELIVERY: Delivery"]').exists()).toBe(
        false
      );
      expect(wrapper.text()).not.toContain("Save draft");
      expect(writes(fetchMock)).toEqual([]);
      wrapper.unmount();
    }
  );

  it("confirms the final decision, saves changed lead answers first and returns to the discipline dashboard", async () => {
    let server = finalReview();
    const { wrapper, fetchMock, router } = await mountPage(ReviewDetail, {
      path: "/capability/reviews/50",
      routes,
      actor,
      fetch: (url, init) => {
        if (url.endsWith("/actions")) return response([]);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (init?.method === "PUT") {
          server = {
            ...server,
            version: server.version + 1,
            approverAssessment: {
              id: 10,
              reviewId: 50,
              phase: "approver",
              authorEmployeeId: 3,
              version: 1,
              submittedAt: null,
              supersededAt: null,
              answers: body.answers,
            },
          };
        }
        if (url.endsWith("/decision") && init?.method === "POST") {
          server = {
            ...server,
            state: "approved",
            nextActor: null,
            version: server.version + 1,
            decidedAt: "2026-11-20T00:00:00Z",
            approverAssessment: {
              ...server.approverAssessment!,
              submittedAt: "2026-11-20T00:00:00Z",
              version: 2,
            },
          };
        }
        return response(server);
      },
    });
    const submit = () =>
      wrapper.findAll("button").find((button) => button.text() === "Submit final assessment")!;
    expect((submit().element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[aria-label="Lead proficiency for DELIVERY: Delivery"]').setValue("2");
    await wrapper
      .get('[aria-label="Lead narrative for DELIVERY: Delivery"]')
      .setValue("Lead's own judgement");
    await press(wrapper, "Submit final assessment");
    expect(wrapper.text()).toContain("Submit final assessment and approve qualification?");
    expect(writes(fetchMock)).toEqual([]);
    await press(wrapper, "Submit and approve");
    expect(writes(fetchMock)).toEqual([
      {
        url: "/api/capability/reviews/50/approver",
        method: "PUT",
        body: {
          version: detail.version,
          answers: [{ criterionId: 30, rank: 2, narrative: "Lead's own judgement", links: [] }],
        },
      },
      {
        url: "/api/capability/reviews/50/decision",
        method: "POST",
        body: {
          decision: "approve",
          reason: "",
          makePrimary: true,
          version: detail.version + 1,
        },
      },
    ]);
    expect(router.currentRoute.value.path).toBe("/capability/discipline");
    expect(wrapper.text()).toContain("Discipline dashboard");
    wrapper.unmount();
  });

  it("compares the three ratings in a vertical chart while keeping comments and independent lead scoring", async () => {
    const server = finalReview();
    server.framework.snapshot.levels.push({ rank: 3, label: "Leading" });
    server.selfAssessment!.answers[0]!.rank = 1;
    server.reviewerAssessment!.answers[0]!.rank = 3;
    const { wrapper, fetchMock } = await open(server);
    const card = wrapper.get('[data-test="final-criterion-30"]');
    expect(card.text()).toContain("Delivery");
    expect(card.findAll(".evidence-panel").map((panel) => panel.attributes("data-test"))).toEqual([
      "employee-evidence",
      "criterion-target",
      "manager-evidence",
    ]);
    const target = card.get('[data-test="criterion-target"]');
    expect(target.text()).toContain(detail.framework.snapshot.criteria[0]!.anchors[1]!.text);
    expect(card.get('[data-test="employee-evidence"]').text()).toContain("Employee's explanation");
    expect(card.get('[data-test="manager-evidence"]').text()).toContain("Manager's rationale");
    expect(card.get('[data-test="employee-evidence"]').text()).not.toContain("Independent");
    expect(card.get('[data-test="manager-evidence"]').text()).not.toContain("Supported");
    const chart = card.findComponent(ReportChart);
    expect(chart.exists()).toBe(true);
    expect(chart.attributes("aria-label")).toContain("Target: Independent");
    expect(chart.attributes("aria-label")).toContain("Employee: Supported");
    expect(chart.attributes("aria-label")).toContain("Manager: Leading");
    const option = chart.props("option") as {
      xAxis: { type: string; data: string[] };
      yAxis: { type: string; max: number; axisLabel: { formatter: (value: number) => string } };
      series: Array<{ type: string; data: Array<{ value: number | null }> }>;
    };
    expect(option.xAxis).toMatchObject({
      type: "category",
      data: ["Employee", "Target", "Manager"],
    });
    expect(option.yAxis).toMatchObject({ type: "value", max: 3 });
    expect(option.yAxis.axisLabel.formatter(0)).toBe("");
    expect(option.yAxis.axisLabel.formatter(1)).toBe("Supported");
    expect(option.yAxis.axisLabel.formatter(2)).toBe("Independent");
    expect(option.yAxis.axisLabel.formatter(3)).toBe("Leading");
    expect(option.series[0]!.type).toBe("bar");
    expect(option.series[0]!.data.map((point) => point.value)).toEqual([1, 2, 3]);
    expect(option).toMatchObject({
      media: [
        { query: { maxWidth: 400 }, option: { series: [{ label: { show: false } }] } },
        { option: { series: [{ label: { show: true } }] } },
      ],
    });
    expect(card.find("details").exists()).toBe(false);
    expect(card.findAll('a[target="_blank"]')).toHaveLength(2);
    const score = card.get('[aria-label="Lead proficiency for DELIVERY: Delivery"]');
    expect((score.element as HTMLInputElement).value).toBe("0");
    expect(score.attributes("readonly")).toBeUndefined();
    await score.setValue("2");
    await card
      .get('[aria-label="Lead narrative for DELIVERY: Delivery"]')
      .setValue("My independent judgement");
    expect(wrapper.get('[data-test="assessment-progress"]').text()).toContain(
      "1 of 1 criteria ready"
    );
    expect(card.get('[data-test="employee-evidence"]').text()).toContain("Employee's explanation");
    expect(card.get('[data-test="manager-evidence"]').text()).toContain("Manager's rationale");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT")).toEqual([]);
    await flushPromises();
    wrapper.unmount();
  });
});
