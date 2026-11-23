import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { capabilityRoutes } from "../capabilityRoutes.js";
import { CapabilityError } from "../capabilityError.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import { createCapabilityAppointmentStore } from "../../../db/capability/capabilityAppointments.js";
import { createCapabilityReviewStore } from "../../../db/capability/capabilityReviews.js";
import { createCapabilityCatalogueStore } from "../../../db/capability/capabilityCatalogue.js";
import { createCapabilityFrameworkStore } from "../../../db/capability/capabilityFrameworks.js";
import { createCapabilityDevelopmentStore } from "../../../db/capability/capabilityDevelopment.js";
import { createCapabilityExceptionStore } from "../../../db/capability/capabilityExceptions.js";
import { createCapabilityTeamStore } from "../../../db/capability/capabilityTeams.js";
import { createCapabilityMobilityStore } from "../../../db/capability/capabilityMobility.js";
import type { db } from "../../../db/index.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));

function fixture() {
  const memory = memoryDatabase({
    employees: [
      "subject",
      "reviewer",
      "lead",
      "admin",
      "replacement",
      "disabled",
      "roleless",
      "unknown",
    ].map((name, index) => ({
      id: index + 1,
      firstName: "Synthetic",
      lastName: name,
      namecode: name,
      securityRole:
        name === "roleless"
          ? null
          : name === "unknown"
            ? "unsupported"
            : name === "admin"
              ? "admin"
              : "user",
      disabled: name === "disabled",
      competencyId: index === 0 ? 10 : null,
    })),
    disciplines: [
      { id: 20, name: "Software", leadEmployeeId: 3 },
      { id: 21, name: "Systems", leadEmployeeId: 5 },
    ],
    competencies: [
      { id: 10, name: "Engineer", disciplineId: 20 },
      { id: 11, name: "Systems engineer", disciplineId: 21 },
    ],
    employee_competency_awards: [
      {
        id: 90,
        employeeId: 1,
        competencyId: 10,
        reviewId: 100,
        revokedAt: null,
        version: 6,
        awardedAt: new Date(),
        awardedByEmployeeId: 3,
      },
      {
        id: 91,
        employeeId: 1,
        competencyId: 11,
        reviewId: 101,
        revokedAt: null,
        version: 2,
        awardedAt: new Date(),
        awardedByEmployeeId: 5,
      },
      { id: 92, employeeId: 1, competencyId: 11, reviewId: 102, revokedAt: new Date(), version: 2 },
      { id: 93, employeeId: 5, competencyId: 11, reviewId: 103, revokedAt: null, version: 1 },
    ],
    competency_reviews: [
      {
        id: 100,
        employeeId: 1,
        competencyId: 10,
        reviewerEmployeeId: 2,
        approverEmployeeId: 3,
        state: "draft",
        version: 1,
      },
    ],
  });
  const database = memory.database as unknown as typeof db;
  const appointments = createCapabilityAppointmentStore(database);
  const reviews = createCapabilityReviewStore(database);
  function app(username = "lead") {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.isAuthenticated = (() => true) as typeof req.isAuthenticated;
      next();
    });
    app.use(
      "/api/capability",
      capabilityRoutes({
        appointments,
        reviews,
        catalogue: createCapabilityCatalogueStore(database),
        frameworks: createCapabilityFrameworkStore(database),
        development: createCapabilityDevelopmentStore(database),
        exceptions: createCapabilityExceptionStore(database),
        teams: createCapabilityTeamStore(database),
        mobility: createCapabilityMobilityStore(database),
        username: () => username,
        role: async () => (username === "admin" ? "admin" : "user"),
      })
    );
    app.use(
      (
        error: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        if (error instanceof CapabilityError)
          res.status(error.status).json({ code: error.code, error: error.message });
        else res.status(500).json({ error: String(error) });
      }
    );
    return app;
  }
  return { ...memory, app, appointments, reviews };
}

describe("purpose-bound Capability pickers through real mounted stores", () => {
  it.each(["subject", "reviewer", "admin", "replacement"])(
    "does not grant %s replacement context by personnel or unrelated-lead authority",
    async (username) => {
      const f = fixture();
      await request(f.app(username))
        .get("/api/capability/awards/90/revocation-context?version=6")
        .expect(404);
      expect(
        f.operations.some((op) => ["insert", "update", "delete", "lock"].includes(op.kind))
      ).toBe(false);
    }
  );
  it("rejects revoked/stale awards and preserves the exact-subject and explicit-clear rules", async () => {
    const f = fixture();
    await request(f.app())
      .get("/api/capability/awards/90/revocation-context?version=5")
      .expect(409);
    await request(f.app())
      .get("/api/capability/awards/90/revocation-context?version=6&employeeId=5")
      .expect(400);
    f.rows.employee_competency_awards![1]!.revokedAt = new Date();
    expect(
      (
        await request(f.app())
          .get("/api/capability/awards/90/revocation-context?version=6")
          .expect(200)
      ).body.replacements
    ).toEqual([]);
    await request(f.app())
      .post("/api/capability/awards/90/revoke")
      .send({ version: 6, reason: "Explicit clear", replacementAwardId: null })
      .expect(200);
    expect(f.rows.employees![0]!.competencyId).toBeNull();
    await request(f.app())
      .get("/api/capability/awards/90/revocation-context?version=7")
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("award_revoked"));
  });
  it.each(["subject", "reviewer", "admin", "replacement"])(
    "keeps reviewer search closed to %s",
    async (username) => {
      const f = fixture();
      await request(f.app(username))
        .get("/api/capability/reviews/100/eligible-reviewers?q=Synthetic")
        .expect(404);
    }
  );
  it("denies reviewer search after an appointment-only or obsolete binding and after submission", async () => {
    const f = fixture();
    f.rows.disciplines![0]!.leadEmployeeId = 5;
    for (const username of ["lead", "replacement"])
      await request(f.app(username))
        .get("/api/capability/reviews/100/eligible-reviewers?q=Synthetic")
        .expect(404);
    f.rows.disciplines![0]!.leadEmployeeId = 3;
    f.rows.competency_assessments = [
      {
        id: 1,
        reviewId: 100,
        phase: "reviewer",
        submittedAt: new Date(),
        supersededAt: new Date(),
      },
    ];
    await request(f.app())
      .get("/api/capability/reviews/100/eligible-reviewers?q=Synthetic")
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("assessment_frozen"));
  });

  it("offers only active supported app identities to settings administrators for both appointment types", async () => {
    const f = fixture();
    const before = structuredClone(f.rows);
    const rows = (
      await request(f.app("admin")).get("/api/capability/appointments/candidates").expect(200)
    ).body;
    expect(rows).toEqual(
      [1, 2, 3, 4, 5].map((id) => ({
        id,
        name: `Synthetic ${["subject", "reviewer", "lead", "admin", "replacement"][id - 1]}`,
      }))
    );
    expect(f.rows).toEqual(before);
    expect(JSON.stringify(rows)).not.toMatch(/securityRole|namecode|disabled|awards|orgUnitId/);
    await request(f.app()).get("/api/capability/appointments/candidates").expect(403);
  });
  it("reads only remaining active ID/display labels for the exact authorised award, then revalidates revocation", async () => {
    const f = fixture();
    const before = structuredClone(f.rows);
    const context = (
      await request(f.app())
        .get("/api/capability/awards/90/revocation-context?version=6")
        .expect(200)
    ).body;
    expect(context).toEqual({
      awardId: 90,
      version: 6,
      primary: true,
      replacements: [{ id: 91, competencyName: "Systems engineer", disciplineName: "Systems" }],
    });
    expect(f.rows).toEqual(before);
    expect(JSON.stringify(context)).not.toMatch(
      /reviewId|employeeId|evidence|securityRole|awardedBy/
    );
    await request(f.app())
      .post("/api/capability/awards/90/revoke")
      .send({ version: 6, reason: "Explicit reason", replacementAwardId: null })
      .expect(409);
    const result = (
      await request(f.app())
        .post("/api/capability/awards/90/revoke")
        .send({ version: 6, reason: "Explicit reason", replacementAwardId: 91 })
        .expect(200)
    ).body;
    expect(result.primaryCompetencyId).toBe(11);
    expect(f.rows.employees![0]!.competencyId).toBe(11);
    expect(f.rows.employee_competency_awards![0]!.revokedAt).toBeInstanceOf(Date);
  });
});
