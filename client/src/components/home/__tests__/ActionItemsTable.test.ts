import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import { createRouter, createMemoryHistory, type Router } from "vue-router";
import type {
  HomeAction,
  HomeActionApplicantItem,
  HomeActionInterviewItem,
  HomeActionScheduleItem,
} from "@nlistly/shared";
import ActionItemsTable from "@/components/home/ActionItemsTable.vue";

const SLOT = { template: '<div class="v-card-stub"><slot name="title" /><slot /></div>' };
const STUBS = {
  "v-alert": SLOT,
  "v-card": SLOT,
  "v-card-text": SLOT,
  "v-icon": true,
  "v-chip": true,
  "v-btn": { props: ["to"], template: '<a :href="to"><slot /></a>' },
  "v-data-table": {
    props: ["items", "headers"],
    template:
      '<table><thead><tr><th v-for="header in headers">{{ header.title }}</th></tr></thead><tbody><slot name="item" v-for="item in items" :item="item" /></tbody></table>',
  },
};

const router: Router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: "/rar/:rarId", component: { template: "<div/>" } },
    { path: "/:pathMatch(.*)*", component: { template: "<div/>" } },
  ],
});

const scheduleAction: HomeAction = {
  id: "schedule-interviews",
  label: "Interviews to schedule",
  icon: "mdi-calendar-plus-outline",
  count: 2,
  minRole: "recruiter",
};

function scheduleItem(over: Partial<HomeActionScheduleItem> = {}): HomeActionScheduleItem {
  return {
    applicantId: 42,
    rarId: 9,
    firstName: "Sam",
    lastName: "Applicant",
    rarReq: "REQ-1",
    roleName: "Engineer",
    workflowStateName: "Technical interview",
    ...over,
  };
}

it("renders outstanding inductions as table rows linked to their own checklist", () => {
  const wrapper = mount(ActionItemsTable, {
    props: {
      action: { ...scheduleAction, id: "induction-work" },
      loading: false,
      errorMessage: null,
      items: [
        {
          id: 42,
          starterName: "Ari Example",
          plannedEmploymentStartDate: "2027-01-05",
          plannedInductionStartDate: "2027-01-07",
          pendingCount: 4,
          taskTitles: ["Read briefing", "Meet team", "Site tour"],
        },
        {
          id: 57,
          starterName: "Kim Example",
          plannedEmploymentStartDate: null,
          plannedInductionStartDate: null,
          pendingCount: 1,
          taskTitles: ["Collect badge"],
        },
      ],
    },
    global: { plugins: [router], stubs: STUBS },
  });
  expect(wrapper.findAll("th").map((h) => h.text())).toEqual([
    "Member",
    "Employment start date",
    "Induction start date",
    "Outstanding actions",
    "Action",
  ]);
  expect(
    wrapper
      .findAll("tbody tr")
      .map((row) => [row.get("td").text(), row.get("a").attributes("href")])
  ).toEqual([
    ["Ari Example", "/induction/42"],
    ["Kim Example", "/induction/57"],
  ]);
  const [first, second] = wrapper.findAll("tbody tr");
  expect(first!.text()).toContain("2027-01-05");
  expect(first!.text()).toContain("2027-01-07");
  expect(first!.findAll("td")[3]!.text()).toBe("4 pending");
  expect(second!.findAll("td")[3]!.text()).toBe("1 pending");
  expect(
    second!
      .findAll("td")
      .slice(1, 3)
      .map((cell) => cell.text())
  ).toEqual(["Not set", "Not set"]);
  wrapper.unmount();
});

describe("ActionItemsTable - schedule (per-applicant) branch", () => {
  it.each(["schedule-interviews", "offer-applicants", "offer-updates"])(
    "renders %s with the same table structure as the other recruitment details",
    (id) => {
      const wrapper = mount(ActionItemsTable, {
        props: {
          action: { ...scheduleAction, id },
          loading: false,
          errorMessage: null,
          items: [scheduleItem(), scheduleItem({ applicantId: 43, firstName: "Ada" })],
        },
        global: { plugins: [router], stubs: STUBS },
      });
      expect(wrapper.find("ul").exists()).toBe(false);
      expect(wrapper.findAll("thead th").map((header) => header.text())).toEqual([
        "Applicant",
        "RAR",
        "Role",
        "State",
        "Action",
      ]);
      expect(wrapper.findAll("tbody tr")).toHaveLength(2);
      expect(wrapper.get("tbody").text()).toContain("Sam Applicant");
      expect(wrapper.get("tbody").text()).toContain("REQ-1");
      expect(wrapper.get("tbody").text()).toContain("Engineer");
      expect(wrapper.get("tbody").text()).toContain("Technical interview");
      expect(wrapper.get("a").attributes("href")).toBe(
        id === "schedule-interviews"
          ? "/rar/9?applicantId=42"
          : `/hiring-decisions/9?applicantId=42#${id}`
      );
      wrapper.unmount();
    }
  );

  it("renders a per-applicant row with a deep link to the applicant board drawer", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: scheduleAction,
        loading: false,
        errorMessage: null,
        items: [scheduleItem()] as
          HomeActionApplicantItem[] | HomeActionInterviewItem[] | HomeActionScheduleItem[] | null,
      },
      global: {
        plugins: [router],
        stubs: {
          ...STUBS,
          "v-btn": { props: ["to"], template: '<a :href="to"><slot /></a>' },
        },
      },
    });

    const links = wrapper.findAll("a");
    expect(links.length).toBe(1);
    const [link] = links;
    expect(link).toBeDefined();
    expect(link?.attributes("href")).toBe("/rar/9?applicantId=42");
    expect(link?.text()).toContain("Schedule");
  });

  it("renders one deep link per applicant, each keyed to that applicant", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: scheduleAction,
        loading: false,
        errorMessage: null,
        items: [
          scheduleItem(),
          scheduleItem({
            applicantId: 43,
            rarId: 10,
            firstName: "Ada",
            lastName: "Lovelace",
            rarReq: "REQ-2",
            workflowStateName: "Soft-skills interview",
          }),
        ] as
          HomeActionApplicantItem[] | HomeActionInterviewItem[] | HomeActionScheduleItem[] | null,
      },
      global: {
        plugins: [router],
        stubs: {
          ...STUBS,
          "v-btn": { props: ["to"], template: '<a :href="to"><slot /></a>' },
        },
      },
    });

    const hrefs = wrapper.findAll("a").map((a) => a.attributes("href"));
    expect(hrefs).toEqual(["/rar/9?applicantId=42", "/rar/10?applicantId=43"]);
  });

  it("still renders the RAR-grouped applicant table for screen-cvs (unchanged)", () => {
    const screenAction: HomeAction = {
      id: "screen-cvs",
      label: "CVs to screen",
      icon: "mdi-clipboard-text-search-outline",
      count: 1,
      minRole: "user",
    };
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: screenAction,
        loading: false,
        errorMessage: null,
        items: [
          { id: 5, rarReq: "REQ-9", roleName: "Engineer", statusName: "Open", applicantCount: 3 },
        ] as
          HomeActionApplicantItem[] | HomeActionInterviewItem[] | HomeActionScheduleItem[] | null,
      },
      global: { plugins: [router], stubs: STUBS },
    });
    expect(wrapper.text()).not.toContain("applicantId=");
  });
});

describe("ActionItemsTable - consistent empty and failure states", () => {
  it.each([
    "screen-cvs",
    "schedule-interviews",
    "offer-applicants",
    "final-assessments",
    "review-results",
    "upcoming-interviews",
    "publish-notes",
  ])("uses the exact shared empty message for %s", (id) => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: { ...scheduleAction, id, count: 0 },
        loading: false,
        errorMessage: null,
        items: [],
      },
      global: { plugins: [router], stubs: STUBS },
    });
    expect(wrapper.get("p").text()).toBe("Nothing here right now. You're all caught up.");
    expect(wrapper.find("table").exists()).toBe(false);
    expect(wrapper.find("a").exists()).toBe(false);
    wrapper.unmount();
  });

  it.each([
    { loading: true, errorMessage: null },
    { loading: false, errorMessage: "Task details are unavailable." },
  ])(
    "does not describe a loading or failed detail read as caught up: %j",
    ({ loading, errorMessage }) => {
      const wrapper = mount(ActionItemsTable, {
        props: { action: scheduleAction, loading, errorMessage, items: [] },
        global: { plugins: [router], stubs: STUBS },
      });
      expect(wrapper.text()).not.toContain("Nothing here right now. You're all caught up.");
      if (errorMessage) expect(wrapper.text()).toContain(errorMessage);
      expect(wrapper.find("table").exists()).toBe(false);
      wrapper.unmount();
    }
  );
});

describe("ActionItemsTable - merged review-results branch", () => {
  const reviewAction: HomeAction = {
    id: "review-results",
    label: "Results to review",
    icon: "mdi-clipboard-check-outline",
    count: 2,
    minRole: "manager",
  };

  it.each(["upcoming-interviews", "publish-notes", "review-results"])(
    "aligns each %s row with its visible table headers",
    (id) => {
      const wrapper = mount(ActionItemsTable, {
        props: {
          action: { ...reviewAction, id },
          loading: false,
          errorMessage: null,
          items: [
            {
              id: 11,
              applicantId: 42,
              firstName: "Sam",
              lastName: "Applicant",
              rarReq: "REQ-1",
              roleName: "Engineer",
              interviewType: "technical",
              scheduledAt: "2026-10-01T09:00:00Z",
              locationName: "HQ",
              roomName: "1",
              mineUnpublished: true,
            },
          ],
        },
        global: { plugins: [router], stubs: STUBS },
      });
      const headers = wrapper.findAll("thead th");
      const cells = wrapper.findAll("tbody tr td");
      expect(cells).toHaveLength(headers.length);
      expect(headers.at(-1)!.text()).toBe("Action");
      expect(cells.at(-1)!.get("a").text()).toBe(
        id === "upcoming-interviews" ? "Open" : id === "publish-notes" ? "Publish notes" : "Review"
      );
      expect(headers.map((header) => header.text()).includes("Status")).toBe(
        id === "publish-notes"
      );
      wrapper.unmount();
    }
  );

  it("describes reviews as ready without claiming all panelists submitted", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: reviewAction,
        loading: false,
        errorMessage: null,
        items: [
          {
            id: 11,
            applicantId: 42,
            firstName: "Sam",
            lastName: "Applicant",
            rarReq: "REQ-1",
            roleName: "Engineer",
            interviewType: "technical",
            scheduledAt: "2026-10-01T09:00:00Z",
            locationName: "HQ",
            roomName: "1",
            mineUnpublished: false,
          },
        ],
      },
      global: { plugins: [router], stubs: STUBS },
    });
    expect(wrapper.text()).toContain("ready for review");
    expect(wrapper.text()).not.toContain("whole panel has submitted");
  });

  it("deep-links each row into the review page for that row's interview type", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: reviewAction,
        loading: false,
        errorMessage: null,
        items: [
          {
            id: 11,
            applicantId: 42,
            firstName: "Sam",
            lastName: "Applicant",
            rarReq: "REQ-1",
            roleName: "Engineer",
            interviewType: "technical",
            scheduledAt: "2026-10-01T09:00:00Z",
            locationName: "HQ",
            roomName: "1",
            mineUnpublished: false,
          },
          {
            id: 12,
            applicantId: 43,
            firstName: "Ada",
            lastName: "Lovelace",
            rarReq: "REQ-2",
            roleName: "Engineer",
            interviewType: "soft-skills",
            scheduledAt: "2026-10-02T09:00:00Z",
            locationName: "HQ",
            roomName: "2",
            mineUnpublished: false,
          },
        ] as
          HomeActionApplicantItem[] | HomeActionInterviewItem[] | HomeActionScheduleItem[] | null,
      },
      global: {
        plugins: [router],
        stubs: {
          ...STUBS,
          "v-btn": { props: ["to"], template: '<a :href="to"><slot /></a>' },
          "v-data-table": {
            template: '<div><slot name="item" v-for="item in items" :item="item" /></div>',
            props: ["items"],
          },
        },
      },
    });

    const hrefs = wrapper.findAll("a").map((a) => a.attributes("href"));
    expect(hrefs).toContain("/interview-review/technical/42");
    expect(hrefs).toContain("/interview-review/soft-skills/43");
  });
});

describe("ActionItemsTable - offer-applicants branch", () => {
  const offersAction: HomeAction = {
    id: "offer-applicants",
    label: "Applicants at offer",
    icon: "mdi-handshake-outline",
    count: 2,
    minRole: "recruiter",
  };

  it("links each applicant row to offer management", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: offersAction,
        loading: false,
        errorMessage: null,
        items: [
          scheduleItem({ applicantId: 42, rarId: 9, workflowStateName: "Offer" }),
          scheduleItem({
            applicantId: 43,
            rarId: 10,
            firstName: "Ada",
            lastName: "Lovelace",
            workflowStateName: "Offer",
          }),
        ] as
          HomeActionApplicantItem[] | HomeActionInterviewItem[] | HomeActionScheduleItem[] | null,
      },
      global: {
        plugins: [router],
        stubs: {
          ...STUBS,
          "v-btn": { props: ["to"], template: '<a :href="to"><slot /></a>' },
        },
      },
    });

    expect(wrapper.text()).toContain("2 applicants at offer");
    const links = wrapper.findAll("a");
    expect(links.map((a) => a.attributes("href"))).toEqual([
      "/hiring-decisions/9?applicantId=42#offer-applicants",
      "/hiring-decisions/10?applicantId=43#offer-applicants",
    ]);
    expect(links[0]?.text()).toContain("Manage offer");
  });

  it("distinguishes offer applicants sharing the same RAR", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: offersAction,
        loading: false,
        errorMessage: null,
        items: [
          scheduleItem({ applicantId: 42, rarId: 9, workflowStateName: "Offer" }),
          scheduleItem({
            applicantId: 43,
            rarId: 9,
            firstName: "Ada",
            lastName: "Lovelace",
            workflowStateName: "Offer",
          }),
        ] as
          HomeActionApplicantItem[] | HomeActionInterviewItem[] | HomeActionScheduleItem[] | null,
      },
      global: {
        plugins: [router],
        stubs: {
          ...STUBS,
          "v-btn": { props: ["to"], template: '<a :href="to"><slot /></a>' },
        },
      },
    });

    const hrefs = wrapper.findAll("a").map((a) => a.attributes("href"));
    expect(hrefs).toEqual([
      "/hiring-decisions/9?applicantId=42#offer-applicants",
      "/hiring-decisions/9?applicantId=43#offer-applicants",
    ]);
  });
});

describe("ActionItemsTable - final-assessments branch", () => {
  it("uses the RAR's stored colour for applicant-action status chips", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: {
          id: "screen-cvs",
          label: "CVs to screen",
          icon: "mdi-file",
          count: 1,
          minRole: "recruiter",
        },
        loading: false,
        errorMessage: null,
        items: [
          {
            id: 9,
            rarReq: "REQ",
            roleName: "Engineer",
            statusName: "Custom status",
            statusColor: "#ab12ef",
            applicantCount: 1,
          },
        ],
      },
      global: {
        plugins: [router],
        stubs: {
          ...STUBS,
          "v-chip": { template: "<span><slot /></span>" },
          "v-btn": true,
          "v-data-table": {
            props: ["items"],
            template: '<table><slot name="item" v-for="item in items" :item="item" /></table>',
          },
        },
      },
    });
    expect(wrapper.get("td [color]").attributes("color")).toBe("#ab12ef");
    wrapper.unmount();
  });
  const finalAction: HomeAction = {
    id: "final-assessments",
    label: "Final assessments",
    icon: "mdi-clipboard-list-outline",
    count: 2,
    minRole: "manager",
  };

  it("deep-links each RAR row into that RAR's final-assessment page with a Review label", () => {
    const wrapper = mount(ActionItemsTable, {
      props: {
        action: finalAction,
        loading: false,
        errorMessage: null,
        items: [
          { id: 9, rarReq: "REQ-1", roleName: "Engineer", statusName: "Open", applicantCount: 2 },
        ] as
          HomeActionApplicantItem[] | HomeActionInterviewItem[] | HomeActionScheduleItem[] | null,
      },
      global: {
        plugins: [router],
        stubs: {
          ...STUBS,
          "v-btn": { props: ["to"], template: '<a :href="to"><slot /></a>' },
          "v-data-table": {
            template: '<div><slot name="item" v-for="item in items" :item="item" /></div>',
            props: ["items"],
          },
        },
      },
    });

    const link = wrapper.findAll("a")[0];
    expect(link?.attributes("href")).toBe("/hiring-decisions/9#final-assessments");
    expect(link?.text()).toContain("Review");
  });
});

it.each([
  ["graduate-rotation-placement", "Graduate rotations to assign", "1 rotation awaiting placement"],
  ["graduate-upcoming-rotations", "Upcoming graduate rotations", "1 upcoming rotation"],
])("summarises %s and links to its graduate and exact rotation", (id, label, countTitle) => {
  const wrapper = mount(ActionItemsTable, {
    props: {
      action: {
        id,
        label,
        icon: "mdi-calendar-account-outline",
        minRole: "graduate",
        count: 1,
      },
      context: "mine",
      loading: false,
      errorMessage: null,
      items: [
        {
          graduateId: 73,
          graduateName: "Ari Graduate",
          rotationId: 101,
          title: "Systems",
          startsOn: "2027-01-25",
        },
      ],
    },
    global: { plugins: [router], stubs: STUBS },
  });
  const row = wrapper.get("tbody tr");
  expect(row.text()).toContain("Ari Graduate");
  expect(row.text()).toContain("Systems");
  expect(row.text()).toContain("2027-01-25");
  expect(wrapper.text()).toContain(countTitle);
  expect(row.get("a").text()).toBe("Open rotation");
  expect(row.get("a").attributes("href")).toBe("/graduates?graduate=73&context=mine#rotation-101");
});

it("shows the remaining enrolment tasks and links to the graduate record", () => {
  const wrapper = mount(ActionItemsTable, {
    props: {
      action: {
        id: "graduate-enrolment",
        label: "Graduates to enrol",
        icon: "mdi-account-plus-outline",
        minRole: "graduate",
        count: 1,
      },
      loading: false,
      errorMessage: null,
      items: [{ graduateId: 73, graduateName: "Ari Graduate", needs: ["programme", "induction"] }],
    },
    global: { plugins: [router], stubs: STUBS },
  });
  const row = wrapper.get("tbody tr");
  expect(row.text()).toContain("Ari Graduate");
  expect(wrapper.text()).toContain("1 graduate to enrol");
  expect(row.text()).toContain("Assign programme");
  expect(row.text()).toContain("Enrol into induction");
  expect(row.get("a").attributes("href")).toBe("/graduates?graduate=73");
});
