import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import { currentOperationalScope, withOperationalScope } from "../operationalScope.js";
import { CapabilityError } from "../../../features/capability/capabilityError.js";
const scope = { actorEmployeeId: 7, isAdministrator: false, employeeIds: [7, 8], orgUnitIds: [30] };
function app(scopeRead: () => Promise<typeof scope>) {
  return createApp({
    organisationStore: {
      scope: scopeRead,
      readSnapshot: async (_username, action) => withOperationalScope(await scopeRead(), action),
    },
    authenticate: (req, _res, next) =>
      req.logIn({ uid: "scoped", memberOf: ["cn=nlistly-users"] }, next),
    roleLookup: async () => "recruiter",
    employeeStore: { findByNamecode: async () => ({ id: 7 }) } as never,
    rarStore: {
      list: async () => {
        expect(currentOperationalScope()).toEqual(scope);
        return [];
      },
    } as never,
  });
}
describe("mounted operational scope boundary", () => {
  it("refuses a scope-only injected authority instead of silently using pooled reads", () => {
    expect(() => createApp({ organisationStore: { scope: async () => scope } as never })).toThrow(
      "readSnapshot"
    );
  });
  it("never opens a read snapshot for anonymous probes", async () => {
    const readSnapshot = vi.fn(async () => {
      throw new Error("Unexpected SQL snapshot");
    });
    const application = createApp({
      organisationStore: { scope: async () => scope, readSnapshot } as never,
    });
    await request(application).get("/api/rars").expect(401);

    expect(readSnapshot).not.toHaveBeenCalled();
  });
  it("preserves self-contained current-locking Capability reads outside the HTTP snapshot", async () => {
    const readSnapshot = vi.fn(async () => {
      throw new Error("Must not weaken current locking reads");
    });
    const application = createApp({
      organisationStore: { scope: async () => scope, readSnapshot } as never,
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "scoped", memberOf: ["cn=nlistly-users"] }, next),
      roleLookup: async () => "manager",
      employeeStore: { findByNamecode: async () => ({ id: 7 }) } as never,
      capabilityAppointmentStore: {
        resolveActor: async () => ({ employeeId: 7, securityRole: "manager" }),
      } as never,
      capabilityDevelopmentStore: { listReviewActions: async () => [] } as never,
      capabilityFrameworkStore: { listFrameworks: async () => [] } as never,
    });
    const agent = request.agent(application);
    await agent
      .post("/api/auth/login")
      .send({ username: "scoped", password: "fictional" })
      .expect(200);
    await agent.get("/api/capability/reviews/1/actions").expect(200, []);
    await agent.get("/api/capability/competencies/1/frameworks").expect(200, []);
    await agent.get("/api/Capability/Competencies/1/Frameworks/").expect(200, []);
    expect(readSnapshot).not.toHaveBeenCalled();
  });
  it("preserves explicit RAR ownership and rejects ownerless new records before the store", async () => {
    const create = vi.fn(async (input) => input);
    const application = createApp({
      organisationStore: {
        scope: async () => scope,
        readSnapshot: async (_username, action) => withOperationalScope(scope, action),
      },
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "scoped", memberOf: ["cn=nlistly-users"] }, next),
      roleLookup: async () => "recruiter",
      employeeStore: { findByNamecode: async () => ({ id: 7 }) } as never,
      rarStore: { create } as never,
    });
    const agent = request.agent(application);
    await agent
      .post("/api/auth/login")
      .send({ username: "scoped", password: "irrelevant" })
      .expect(200);
    const input = { link: "RAR1", req: "REQ1", roleId: 1, quantity: 1, locationId: 1, statusId: 1 };
    await agent.post("/api/rars").send(input).expect(400);
    const owned = {
      ...input,
      orgUnitId: 30,
      hiringManagerEmployeeId: 8,
      recruiterEmployeeIds: [7],
    };
    await agent.post("/api/rars").send(owned).expect(201);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ ...owned, req: "req1" }),
      "scoped"
    );
    await agent
      .post("/api/rars")
      .send({ ...owned, req: "İ".repeat(100) })
      .expect(400);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("hides missing parents before every eligibility/location reader for both booking routes", async () => {
    const eligibility = vi.fn(async () => ({ candidate: [8], missing: [], applicants: [] }));
    const options = vi.fn(async () => {
      throw new Error("Hidden parent must precede details");
    });
    const create = vi.fn();
    const update = vi.fn();
    const application = createApp({
      organisationStore: {
        scope: async () => scope,
        readSnapshot: async (_username, action) => withOperationalScope(scope, action),
      },
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "scoped", authorizedByGroupSearch: true }, next),
      roleLookup: async () => "recruiter",
      employeeStore: { findByNamecode: async () => ({ id: 7 }) } as never,
      applicantStore: { get: async () => undefined } as never,
      rarStore: { options } as never,
      interviewStore: {
        find: async () => undefined,
        interviewTypes: async () => [],
        panelEligibility: eligibility,
        create,
        update,
      } as never,
    });
    const agent = request.agent(application);
    await agent
      .post("/api/auth/login")
      .send({ username: "scoped", password: "fictional" })
      .expect(200);
    for (const method of ["post", "patch"] as const)
      for (const employee of [8, 9]) {
        await agent[method]("/api/applicants/999/interviews/technical")
          .send({
            scheduledAt: "2026-12-10T02:00:00Z",
            locationId: 1,
            roomId: 1,
            panelMemberIds: [employee],
            acknowledgeWarnings: true,
          })
          .expect(404, { error: "Applicant not found." });
      }
    for (const read of [eligibility, options, create, update]) expect(read).not.toHaveBeenCalled();
  });

  it("binds fresh OrganisationStore scope for each authenticated operational request", async () => {
    const load = vi.fn(async () => scope);
    const agent = request.agent(app(load));
    await agent
      .post("/api/auth/login")
      .send({ username: "scoped", password: "irrelevant" })
      .expect(200);
    await agent.get("/api/rars").expect(200);
    await agent.get("/api/rars").expect(200);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("rejects a disabled/revoked actor before any operational store read", async () => {
    const agent = request.agent(
      app(async () => {
        throw new CapabilityError(
          403,
          "organisation_access_denied",
          "Active app-enabled employee required"
        );
      })
    );
    await agent
      .post("/api/auth/login")
      .send({ username: "scoped", password: "irrelevant" })
      .expect(200);
    await agent.get("/api/rars").expect(403);
  });
});
