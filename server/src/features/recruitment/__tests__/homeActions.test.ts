import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { HomeActionsResponse, SecurityRole } from "@nlistly/shared";
import {
  ACTION_IDS,
  ACTION_MIN_ROLE,
  canRoleSeeAction,
  createHomeActionStore,
  screenCvsPredicate,
  upcomingPredicate,
  type HomeActionCounters,
  type HomeActionId,
} from "../../../db/recruitment/homeActions.js";

const NOW = new Date("2026-10-05T12:00:00.000Z");

describe("canRoleSeeAction", () => {
  it("a plain user sees only their own interview queues", () => {
    expect(canRoleSeeAction("user", ACTION_IDS.SCREEN_CVS)).toBe(false);
    expect(canRoleSeeAction("user", ACTION_IDS.UPCOMING_INTERVIEWS)).toBe(true);
    expect(canRoleSeeAction("user", ACTION_IDS.PUBLISH_NOTES)).toBe(true);
    expect(canRoleSeeAction("user", ACTION_IDS.SCHEDULE_INTERVIEWS)).toBe(false);
    expect(canRoleSeeAction("user", ACTION_IDS.REVIEW_RESULTS)).toBe(false);
    expect(canRoleSeeAction("user", ACTION_IDS.FINAL_ASSESSMENTS)).toBe(false);
    expect(canRoleSeeAction("user", ACTION_IDS.OFFER_CANDIDATES)).toBe(false);
  });

  it("a recruiter sees the pipeline actions in addition to the base queues", () => {
    expect(canRoleSeeAction("recruiter", ACTION_IDS.SCREEN_CVS)).toBe(true);
    expect(canRoleSeeAction("recruiter", ACTION_IDS.UPCOMING_INTERVIEWS)).toBe(true);
    expect(canRoleSeeAction("recruiter", ACTION_IDS.PUBLISH_NOTES)).toBe(true);
    expect(canRoleSeeAction("recruiter", ACTION_IDS.SCHEDULE_INTERVIEWS)).toBe(true);
    expect(canRoleSeeAction("recruiter", ACTION_IDS.REVIEW_RESULTS)).toBe(false);
    expect(canRoleSeeAction("recruiter", ACTION_IDS.FINAL_ASSESSMENTS)).toBe(false);
    expect(canRoleSeeAction("recruiter", ACTION_IDS.OFFER_CANDIDATES)).toBe(true);
  });

  it("a manager and an admin see every action, including the review and final-assessment queues", () => {
    for (const role of ["manager", "admin"] as SecurityRole[]) {
      expect(canRoleSeeAction(role, ACTION_IDS.SCREEN_CVS)).toBe(true);
      expect(canRoleSeeAction(role, ACTION_IDS.UPCOMING_INTERVIEWS)).toBe(true);
      expect(canRoleSeeAction(role, ACTION_IDS.PUBLISH_NOTES)).toBe(true);
      expect(canRoleSeeAction(role, ACTION_IDS.SCHEDULE_INTERVIEWS)).toBe(true);
      expect(canRoleSeeAction(role, ACTION_IDS.REVIEW_RESULTS)).toBe(true);
      expect(canRoleSeeAction(role, ACTION_IDS.FINAL_ASSESSMENTS)).toBe(true);
      expect(canRoleSeeAction(role, ACTION_IDS.OFFER_CANDIDATES)).toBe(true);
    }
  });

  it("denies an unknown role and an unknown action id (fail closed)", () => {
    expect(canRoleSeeAction("boss" as SecurityRole, ACTION_IDS.SCREEN_CVS)).toBe(false);
    expect(canRoleSeeAction("user", "not-an-action")).toBe(false);
    expect(canRoleSeeAction("user", "")).toBe(false);
  });

  it("the min-role map agrees with the predicate across the full role ladder", () => {
    const roles: SecurityRole[] = ["user", "recruiter", "manager", "admin"];
    for (const [id, minRole] of Object.entries(ACTION_MIN_ROLE)) {
      for (const role of roles) {
        expect(canRoleSeeAction(role, id)).toBe(roles.indexOf(role) >= roles.indexOf(minRole));
      }
    }
  });
});

function makeFakeCounters() {
  const calls = {
    screenCvs: 0,
    upcoming: 0,
    publishNotes: 0,
    scheduleInterviews: 0,
    reviewResults: 0,
    finalAssessments: 0,
    offerApplicants: 0,
    offerUpdates: 0,
  };
  const counters: HomeActionCounters = {
    offerUpdates: async () => {
      calls.offerUpdates++;
      return 8;
    },
    screenCvs: async () => {
      calls.screenCvs++;
      return 1;
    },
    upcoming: async () => {
      calls.upcoming++;
      return 2;
    },
    publishNotes: async () => {
      calls.publishNotes++;
      return 3;
    },
    scheduleInterviews: async () => {
      calls.scheduleInterviews++;
      return 4;
    },
    reviewResults: async () => {
      calls.reviewResults++;
      return 5;
    },
    finalAssessments: async () => {
      calls.finalAssessments++;
      return 6;
    },
    offerApplicants: async () => {
      calls.offerApplicants++;
      return 7;
    },
  };
  return { calls, counters };
}

function idsOf(response: HomeActionsResponse): string[] {
  return response.actions.map((a) => a.id);
}

describe("createHomeActionStore().compute", () => {
  it("preserves legacy visible fake counters but refuses to silently reuse them for mine", async () => {
    const { counters, calls } = makeFakeCounters();
    const store = createHomeActionStore(counters);
    expect(await store.compute(7, "manager", NOW, "visible")).toEqual(
      await store.compute(7, "manager", NOW)
    );
    const before = { ...calls };
    await expect(store.compute(7, "manager", NOW, "mine")).rejects.toThrow(
      "Injected Home counters must explicitly support mine context"
    );
    expect(calls).toEqual(before);
    const mineIds: number[] = [];
    const personal = makeFakeCounters();
    const explicit = createHomeActionStore(counters, (employeeId) => {
      mineIds.push(employeeId);
      return personal.counters;
    });
    expect(
      (await explicit.compute(7, "manager", NOW, "mine")).actions.find(
        (action) => action.id === "screen-cvs"
      )?.count
    ).toBe(1);
    expect(mineIds).toEqual([7]);
    expect(personal.calls.screenCvs).toBe(1);
    expect(calls).toEqual(before);
  });

  it("publishes the offer identifier expected by the applicant-board UI", async () => {
    const { counters } = makeFakeCounters();
    for (const role of ["recruiter", "manager", "admin"] as const) {
      const response = await createHomeActionStore(counters).compute(7, role, NOW);
      const offer = response.actions.find((action) => action.label === "Offers to manage");
      expect(offer?.id).toBe("offer-applicants");
      expect(canRoleSeeAction(role, "offer-applicants")).toBe(true);
    }
  });

  it("a plain user gets only their own interview queues - no pipeline or manager items", async () => {
    const { counters, calls } = makeFakeCounters();
    const response = await createHomeActionStore(counters).compute(7, "user", NOW);

    expect(response.role).toBe("user");
    expect(idsOf(response)).toEqual([ACTION_IDS.UPCOMING_INTERVIEWS, ACTION_IDS.PUBLISH_NOTES]);
    expect(calls.scheduleInterviews).toBe(0);
    expect(calls.reviewResults).toBe(0);
    expect(calls.screenCvs).toBe(0);
    expect(calls.upcoming).toBe(1);
    expect(calls.publishNotes).toBe(1);
  });

  it("a recruiter gets the scheduling action and never consults the manager counter", async () => {
    const { counters, calls } = makeFakeCounters();
    const response = await createHomeActionStore(counters).compute(7, "recruiter", NOW);

    expect(response.role).toBe("recruiter");
    expect(idsOf(response)).toEqual([
      ACTION_IDS.SCREEN_CVS,
      ACTION_IDS.SCHEDULE_INTERVIEWS,
      ACTION_IDS.UPCOMING_INTERVIEWS,
      ACTION_IDS.PUBLISH_NOTES,
      ACTION_IDS.OFFER_CANDIDATES,
      ACTION_IDS.OFFER_UPDATES,
    ]);
    expect(calls.scheduleInterviews).toBe(1);
    expect(calls.offerApplicants).toBe(1);
    expect(calls.reviewResults).toBe(0);
    expect(calls.finalAssessments).toBe(0);
  });

  it("a manager gets all eight actions and consults every counter exactly once", async () => {
    const { counters, calls } = makeFakeCounters();
    const response = await createHomeActionStore(counters).compute(7, "manager", NOW);

    expect(response.role).toBe("manager");
    expect(idsOf(response)).toEqual([
      ACTION_IDS.SCREEN_CVS,
      ACTION_IDS.SCHEDULE_INTERVIEWS,
      ACTION_IDS.UPCOMING_INTERVIEWS,
      ACTION_IDS.PUBLISH_NOTES,
      ACTION_IDS.REVIEW_RESULTS,
      ACTION_IDS.FINAL_ASSESSMENTS,
      ACTION_IDS.OFFER_CANDIDATES,
      ACTION_IDS.OFFER_UPDATES,
    ]);
    expect(calls).toEqual({
      screenCvs: 1,
      upcoming: 1,
      publishNotes: 1,
      scheduleInterviews: 1,
      reviewResults: 1,
      finalAssessments: 1,
      offerApplicants: 1,
      offerUpdates: 1,
    });
  });

  it("surfaces each counter's number in the matching action's count", async () => {
    const { counters } = makeFakeCounters();
    const response = await createHomeActionStore(counters).compute(7, "admin", NOW);
    const byId = Object.fromEntries(response.actions.map((a) => [a.id, a]));
    expect(byId[ACTION_IDS.SCREEN_CVS]?.count).toBe(1);
    expect(byId[ACTION_IDS.UPCOMING_INTERVIEWS]?.count).toBe(2);
    expect(byId[ACTION_IDS.PUBLISH_NOTES]?.count).toBe(3);
    expect(byId[ACTION_IDS.SCHEDULE_INTERVIEWS]?.count).toBe(4);
    expect(byId[ACTION_IDS.REVIEW_RESULTS]?.count).toBe(5);
    expect(byId[ACTION_IDS.FINAL_ASSESSMENTS]?.count).toBe(6);
    expect(byId[ACTION_IDS.OFFER_CANDIDATES]?.count).toBe(7);
  });

  it("keeps every role-eligible action present even at zero count (always navigable)", async () => {
    const { counters } = makeFakeCounters();
    const zeroed = {
      screenCvs: async () => 0,
      upcoming: async () => 0,
      publishNotes: async () => 0,
      scheduleInterviews: async () => 0,
      reviewResults: async () => 0,
      finalAssessments: async () => 0,
      offerApplicants: async () => 0,
      offerUpdates: async () => 0,
    };
    const response = await createHomeActionStore(zeroed).compute(7, "user", NOW);
    expect(idsOf(response)).toHaveLength(2);
    for (const a of response.actions) {
      expect(a.count).toBe(0);
    }
    void counters;
  });

  it("carries a stable id and the canonical min role on every action", async () => {
    const { counters } = makeFakeCounters();
    const response = await createHomeActionStore(counters).compute(7, "admin", NOW);
    for (const action of response.actions) {
      expect(ACTION_MIN_ROLE[action.id as HomeActionId]).toBeDefined();
      expect(action.minRole).toBe(ACTION_MIN_ROLE[action.id as HomeActionId]);
    }
  });
});

describe("createHomeActionStore().items", () => {
  it("rejects an unknown action id without touching the database", async () => {
    const store = createHomeActionStore();
    await expect(store.items("not-a-real-id", 1)).rejects.toThrow(/Unknown action id/);
  });
});

describe("upcomingPredicate", () => {
  it("requires the caller's membership, unpublished notes, a future start, a nonself candidate and no terminal decision", () => {
    const { sql, params } = new PgDialect().sqlToQuery(upcomingPredicate(7, NOW));
    expect(sql).toBe(
      '("interview_panel_members"."employeeId" = $1 and "interview_panel_members"."published" = $2 and "interviews"."scheduledAt" >= $3 and not exists (select 1 from interviews ospi join rar_applicants ospa on ospa.id = ospi."rarApplicantId" join applicants ospp on ospp.id = ospa."applicantId" where ospi.id = "interviews"."id" and ospp."employeeId" = $4) and not exists (select 1 from interview_review_decisions d where d."interviewId" = "interviews"."id"))'
    );
    expect(params).toEqual([7, false, "2026-10-05T12:00:00.000Z", 7]);
  });
});

describe("screenCvsPredicate", () => {
  it('targets the New state only on RARs whose lifecycle stage is not "end"', () => {
    const { sql, params } = new PgDialect().sqlToQuery(screenCvsPredicate());
    expect(sql).toBe('("workflow_states"."name" = $1 and "rar_statuses"."stage" <> $2)');
    expect(params).toEqual(["New", "end"]);
  });
});
