import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import request from "supertest";
import { createApp } from "../../../http/app.js";
import { createEmployeeStore } from "../../people/employees.js";
import { createOrganisationStore } from "../../organisation/organisation.js";
import { createHomeActionStore, type HomeActionCounters } from "../../recruitment/homeActions.js";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createCapabilityHomeReader } from "../capabilityHomeActions.js";
import {
  capabilityCareerTargets,
  capabilityDevelopmentActions,
  capabilityMobilityCoordinators,
  capabilityMobilityCoordinatorDepartments,
  capabilityMobilityInterests,
  disciplines,
  competencyReviews,
  employees,
  roles,
  payBands,
} from "../../schema.js";

vi.mock("../../index.js", () => ({ db: undefined }));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
const now = new Date("2026-11-19T15:00:00Z");

describe.skipIf(!explicit)("Capability Home counts on owned PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeEach(async () => {
    fixture = await createReviewFixture(explicit!);
  }, 120000);
  afterEach(async () => {
    await fixture?.cleanup();
  }, 30000);

  it("counts inclusive next-30-day dates and overdue items in local calendar days, excluding other owners and closed work", async () => {
    const db = fixture.database;
    for (const [state, dueDate, employeeId] of [
      ["planned", "2026-11-19", 1],
      ["planned", "2026-11-20", 1],
      ["in_progress", "2026-12-20", 1],
      ["planned", "2026-12-21", 1],
      ["planned", null, 1],
      ["completed", "2026-11-20", 1],
      ["cancelled", "2026-11-20", 1],
      ["declined", "2026-11-20", 1],
      ["proposed", "2026-11-20", 1],
      ["planned", "2026-11-20", 2],
    ] as const) {
      await db.insert(capabilityDevelopmentActions).values({
        employeeId,
        title: "Private fictional action",
        description: "Never expose on Home",
        state,
        dueDate,
        proposedByEmployeeId: 2,
        createdByEmployeeId: 1,
      });
    }
    for (const [targetDate, state] of [
      ["2026-11-19", "active"],
      ["2026-11-20", "active"],
      ["2026-12-20", "active"],
      ["2026-11-20", "archived"],
    ] as const) {
      const target = await fixture.target();
      await db.insert(capabilityCareerTargets).values({
        employeeId: 1,
        competencyId: target.competencyId,
        targetDate,
        state,
        createdByEmployeeId: 1,
      });
    }
    const read = createCapabilityHomeReader(db);
    expect(await read(1, now)).toMatchObject({ overdue: 2, dueSoon: 4, proposals: 1 });
    expect(await read(2, now)).toMatchObject({ overdue: 0, dueSoon: 1, proposals: 0 });
    const zero = async () => 0;
    const counters: HomeActionCounters = {
      screenCvs: zero,
      upcoming: zero,
      publishNotes: zero,
      scheduleInterviews: zero,
      reviewResults: zero,
      finalAssessments: zero,
      offerApplicants: zero,
      offerUpdates: zero,
    };
    const store = createHomeActionStore(
      counters,
      () => counters,
      (id) => read(id, now)
    );
    const app = createApp({
      databaseCheck: async () => true,
      employeeStore: createEmployeeStore(db),
      organisationStore: createOrganisationStore(db),
      homeActionStore: store,
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "subject", authorizedByGroupSearch: true }, next),
    });
    const agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "subject", password: "fixture" })
      .expect(200);
    const summary = await agent.get("/api/home-actions").expect(200);
    expect(
      summary.body.actions.find(
        (action: { id: string }) => action.id === "capability-development-due"
      )?.count
    ).toBe(4);
    expect(JSON.stringify(summary.body)).not.toMatch(
      /Private fictional action|Never expose on Home/
    );
    await agent.get("/api/home-actions/capability-development-due/items").expect(403);
    await db.update(employees).set({ disabled: true }).where(eq(employees.id, 1));
    expect(Object.values(await read(1, now)).every((count) => count === 0)).toBe(true);
    await db
      .update(employees)
      .set({ disabled: false, securityRole: null })
      .where(eq(employees.id, 1));
    expect(Object.values(await read(1, now)).every((count) => count === 0)).toBe(true);
  });

  it("uses live bound participation and current lead authority rather than security tier, and excludes blocked or terminal reviews", async () => {
    const subject = await fixture.agent("subject");
    const target = await fixture.target();
    await subject
      .post("/api/capability/reviews")
      .send({ competencyId: target.competencyId })
      .expect(201);
    const pendingReview = await fixture.selfSubmitted();
    await fixture.reviewerSubmitted();
    const read = createCapabilityHomeReader(fixture.database);
    expect(await read(1, now)).toMatchObject({ selfAssessments: 1, reviews: 0, decisions: 0 });
    expect(await read(2, now)).toMatchObject({ selfAssessments: 0, reviews: 1, decisions: 0 });
    expect(await read(3, now)).toMatchObject({ reviews: 0, decisions: 1 });
    expect(await read(4, now)).toMatchObject({ selfAssessments: 0, reviews: 0, decisions: 0 });
    await fixture.database
      .update(disciplines)
      .set({ leadEmployeeId: 5 })
      .where(eq(disciplines.id, 10));
    expect((await read(3, now)).decisions).toBe(0);
    expect((await read(5, now)).decisions).toBe(0);
    await fixture.database.update(employees).set({ disabled: true }).where(eq(employees.id, 2));
    expect((await read(1, now)).selfAssessments).toBe(0);
    expect((await read(2, now)).reviews).toBe(0);
    await fixture.database.update(employees).set({ disabled: false }).where(eq(employees.id, 2));
    await fixture.database
      .update(competencyReviews)
      .set({ state: "rejected" })
      .where(eq(competencyReviews.id, pendingReview.id));
    expect((await read(2, now)).reviews).toBe(0);
  });

  it("summarises dozens of unacknowledged interests only for an active appointed coordinator", async () => {
    const db = fixture.database;
    const target = await fixture.target();
    const [band] = await db
      .insert(payBands)
      .values({ name: "Fictional band" })
      .returning({ id: payBands.id });
    const inserted = await db
      .insert(roles)
      .values(
        Array.from({ length: 50 }, (_, i) => ({
          name: `Fictional role ${i}`,
          title: `Fictional role ${i}`,
          payBandId: band!.id,
          competencyId: target.competencyId,
        }))
      )
      .returning({ id: roles.id });
    await db.insert(capabilityMobilityInterests).values(
      inserted.map((role, i) => ({
        employeeId: 1,
        roleId: role.id,
        message: "Private interest message",
        state:
          i < 45
            ? ("submitted" as const)
            : i < 48
              ? ("acknowledged" as const)
              : ("withdrawn" as const),
        createdByEmployeeId: 1,
      }))
    );
    await db
      .insert(capabilityMobilityCoordinators)
      .values({ employeeId: 5, createdByEmployeeId: 4 });
    await db
      .insert(capabilityMobilityCoordinatorDepartments)
      .values({ employeeId: 5, orgUnitId: 1 });
    const read = createCapabilityHomeReader(db);
    expect((await read(5, now)).interests).toBe(45);
    await db
      .update(capabilityMobilityInterests)
      .set({ state: "acknowledged" })
      .where(eq(capabilityMobilityInterests.roleId, inserted[0]!.id));
    expect((await read(5, now)).interests).toBe(44);
    await db.update(employees).set({ disabled: true }).where(eq(employees.id, 5));
    expect((await read(5, now)).interests).toBe(0);
    await db.update(employees).set({ disabled: false }).where(eq(employees.id, 5));
    for (const id of [1, 2, 3, 4, 7, 8]) expect((await read(id, now)).interests).toBe(0);
    await db
      .delete(capabilityMobilityCoordinators)
      .where(eq(capabilityMobilityCoordinators.employeeId, 5));
    expect((await read(5, now)).interests).toBe(0);
  });
});
