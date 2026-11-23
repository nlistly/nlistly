import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createInterviewJobRoutes } from "../interviewJobRoutes.js";
import { createInterviewJobStore } from "../../../db/recruitment/interviewJob.js";
import {
  expectedInterviewJob,
  interviewJobFixture,
} from "../../../__tests__/fixtures/interviewJobFixture.js";

vi.mock("../../../db/index.js", () => ({ db: undefined }));

function harness() {
  const fixture = interviewJobFixture();
  const store = createInterviewJobStore(
    fixture.database as unknown as Parameters<typeof createInterviewJobStore>[0]
  );
  const readSnapshot = vi.fn();
  const app = express();
  app.use(
    "/api/interviews",
    createInterviewJobRoutes({
      store,
      readSnapshot: async <T>(username: string, action: () => Promise<T>) => {
        readSnapshot(username, action);
        return action();
      },
      username: (req) => req.get("x-user") ?? "",

      requireAuthentication: (req, res, next) => {
        if (!req.get("x-user")) {
          res.status(401).json({ error: "Authentication required" });
          return;
        }
        next();
      },
    })
  );
  app.use(
    (
      error: Error & { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      res.status(error.status ?? 500).json({ error: error.message });
    }
  );
  return { app, fixture, store, readSnapshot };
}

describe("GET interview job summary (actual router/store, hermetic SQL driver)", () => {
  it("returns only approved fields to the own-panel user via the explicit snapshot dependency", async () => {
    const { app, readSnapshot } = harness();
    const response = await request(app)
      .get("/api/interviews/12/job-summary")
      .set("x-user", "panel-user");
    expect(response.status).toBe(200);
    expect(response.body).toEqual(expectedInterviewJob);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(readSnapshot).toHaveBeenCalledWith("panel-user", expect.any(Function));
  });

  it.each(["user", "recruiter", "manager", "admin"])(
    "requires current panel membership for %s, not scheduling or administrator authority",
    async (role) => {
      const { app } = harness();
      expect(
        (await request(app).get("/api/interviews/12/job-summary").set("x-user", `panel-${role}`))
          .body
      ).toEqual(expectedInterviewJob);
      const refused = await request(app)
        .get("/api/interviews/12/job-summary")
        .set("x-user", `other-${role}`);
      expect(refused.status).toBe(404);
      const differentInterview = await request(app)
        .get("/api/interviews/13/job-summary")
        .set("x-user", `panel-${role}`);
      const absent = await request(app)
        .get("/api/interviews/999/job-summary")
        .set("x-user", `panel-${role}`);
      expect(differentInterview.status).toBe(404);
      expect(absent.status).toBe(404);
      expect(differentInterview.body).toEqual(refused.body);
      expect(absent.body).toEqual(refused.body);
      expect(JSON.stringify(refused.body)).not.toContain("PRIVATE_");
    }
  );

  it.each(["user", "recruiter", "manager", "admin"])(
    "refuses an explicitly linked candidate even on a historical %s panel",
    async (role) => {
      const { app, fixture } = harness();
      const actor = fixture.rows.employees!.find((row) => row.namecode === `panel-${role}`)!;
      fixture.rows.applicants[0]!.employeeId = actor.id;
      expect(
        (await request(app).get("/api/interviews/12/job-summary").set("x-user", `panel-${role}`))
          .status
      ).toBe(404);
    }
  );

  it.each(["panel", "role", "disabled", "identity"])(
    "observes current %s revocation on the next request",
    async (change) => {
      const { app, fixture } = harness();
      expect(
        (await request(app).get("/api/interviews/12/job-summary").set("x-user", "panel-user"))
          .status
      ).toBe(200);
      if (change === "panel") fixture.rows.interview_panel_members = [];
      if (change === "role") fixture.rows.employees[0]!.securityRole = null;
      if (change === "disabled") fixture.rows.employees[0]!.disabled = true;
      if (change === "identity")
        fixture.rows.employees = fixture.rows.employees!.filter((row) => row.id !== 1);
      const response = await request(app)
        .get("/api/interviews/12/job-summary")
        .set("x-user", "panel-user");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "Interview job summary not found." });
    }
  );

  it("refuses unauthenticated reads before snapshot/store access", async () => {
    const { app, fixture, readSnapshot } = harness();
    for (const method of ["get", "head"] as const) {
      expect((await request(app)[method]("/api/interviews/12/job-summary")).status).toBe(401);
    }
    expect(readSnapshot).not.toHaveBeenCalled();
    expect(fixture.operations).toEqual([]);
  });

  it.each(["0", "-1", "01", "1e1", "12x", "9007199254740992"])(
    "rejects malformed interview ID %s without repairing it",
    async (id) => {
      const { app, readSnapshot } = harness();
      expect(
        (await request(app).get(`/api/interviews/${id}/job-summary`).set("x-user", "panel-user"))
          .status
      ).toBe(400);
      expect(readSnapshot).not.toHaveBeenCalled();
    }
  );

  it.each(["?rarId=21", "?employeeId=4", "?rarId[eq]=21"])(
    "refuses caller-selected parent or identity context %s on GET and HEAD",
    async (query) => {
      const { app, readSnapshot } = harness();
      for (const method of ["get", "head"] as const) {
        expect(
          (
            await request(app)
              [method](`/api/interviews/12/job-summary${query}`)
              .set("x-user", "panel-user")
          ).status
        ).toBe(400);
      }
      expect(readSnapshot).not.toHaveBeenCalled();
    }
  );

  it("provides no summary mutation endpoint", async () => {
    const { app, fixture } = harness();
    expect(
      (
        await request(app)
          .post("/api/interviews/12/job-summary")
          .set("x-user", "panel-user")
          .send({ quantity: 99 })
      ).status
    ).toBe(404);
    expect(fixture.operations).toEqual([]);
  });
});
