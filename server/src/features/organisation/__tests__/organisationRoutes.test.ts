import { createDepartmentScopeReviewBinding } from "../../../http/departmentScopeReview.js";
import { CapabilityError } from "../../capability/capabilityError.js";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasPermission,
  type OrganisationSettings,
  type OrgUnitInput,
  type Permission,
  type SecurityRole,
} from "@nlistly/shared";
import type { OrganisationStore } from "../../../db/organisation/organisation.js";
import { withOperationalScope } from "../../../db/scope/operationalScopeContext.js";

function fixture() {
  return {
    adminData: vi.fn(async () => ({
      units: [],
      settings: { timeZone: "Australia/Adelaide", revision: 1 },
    })),
    directory: vi.fn(async () => ({
      people: [],
      units: [],
      revision: 1,
      generatedAt: "2026-11-12T00:00:00.000Z",
    })),
    options: vi.fn(async () => ({ units: [], employees: [] })),
    scope: vi.fn(async () => ({
      actorEmployeeId: 9,
      isAdministrator: true,
      employeeIds: [9],
      orgUnitIds: [],
    })),
    readSnapshot: vi.fn<OrganisationStore["readSnapshot"]>(async (_username, action) =>
      withOperationalScope(
        { actorEmployeeId: 9, isAdministrator: true, employeeIds: [9], orgUnitIds: [] },
        action
      )
    ) as OrganisationStore["readSnapshot"],
    createUnit: vi.fn(async (input: OrgUnitInput, _username: string) => ({ id: 4, ...input })),
    updateUnit: vi.fn(async (id: number, input: OrgUnitInput, _username: string) => ({
      id,
      ...input,
    })),
    removeUnit: vi.fn(async () => undefined),
    updateSettings: vi.fn(async (input: OrganisationSettings, _username: string) => ({
      ...input,
      revision: input.revision + 1,
    })),
    grants: vi.fn(async (employeeId: number, _username: string) => ({ employeeId, grants: [] })),
    scopeReview: vi.fn<OrganisationStore["scopeReview"]>(async (employeeId) => ({
      employeeId,
      grants: [],
      units: [],
      authority: { revision: 1, actorEmployeeId: 9 },
    })),
    replaceGrants: vi.fn<OrganisationStore["replaceGrants"]>(async (employeeId, grants) => ({
      employeeId,
      grants: grants.map((grant) => ({ employeeId, ...grant })),
    })),
  } satisfies OrganisationStore;
}
let store: ReturnType<typeof fixture>;
let usedPermissions: Permission[];
beforeEach(() => {
  store = fixture();
  usedPermissions = [];
});
async function app(role: SecurityRole | null = "admin", signedIn = true) {
  const { organisationRoutes } = await import("../organisationRoutes.js");
  const application = express();
  application.use(express.json());
  const authenticate: RequestHandler = (req, res, next) => {
    if (!signedIn) {
      res.sendStatus(401);
      return;
    }
    req.user = { uid: "actor" };
    req.sessionID = "fixture-session";
    next();
  };
  const authorize =
    (permission: Permission): RequestHandler =>
    (_req, res, next) => {
      usedPermissions.push(permission);
      if (!hasPermission(role, permission)) {
        res.sendStatus(403);
        return;
      }
      next();
    };
  application.use(
    "/api",
    organisationRoutes(
      store,
      authenticate,
      authorize,
      () => "actor",
      createDepartmentScopeReviewBinding(
        "fixture-signing-secret",
        () => "actor",
        async () => 9
      )
    )
  );
  const errors: ErrorRequestHandler = (error, _req, res, _next) =>
    res.status(error.status ?? 500).json({ error: error.message, code: error.code });
  application.use(errors);
  return application;
}

describe("organisation routes", () => {
  it("mounts the requested API and forwards validated actor-bound payloads", async () => {
    const application = await app();
    await request(application).get("/api/org").expect(200);
    expect(usedPermissions).toEqual(["view:org"]);
    expect(store.directory).toHaveBeenCalledWith("actor");
    await request(application).get("/api/organisation").expect(200);
    await request(application).get("/api/organisation/options").expect(200);
    await request(application)
      .post("/api/organisation/units")
      .send({ name: " R&D ", parentId: 1 })
      .expect(201);
    expect(store.createUnit).toHaveBeenCalledWith({ name: "R&D", parentId: 1 }, "actor");
    await request(application)
      .patch("/api/organisation/units/4")
      .send({ name: "Research", parentId: null })
      .expect(200);
    expect(store.updateUnit).toHaveBeenCalledWith(4, { name: "Research", parentId: null }, "actor");
    await request(application).delete("/api/organisation/units/4").expect(204);
    expect(store.removeUnit).toHaveBeenCalledWith(4, "actor");
    await request(application)
      .put("/api/organisation/settings")
      .send({ timeZone: "UTC", revision: 1 })
      .expect(200);
    expect(store.updateSettings).toHaveBeenCalledWith({ timeZone: "UTC", revision: 1 }, "actor");
    const {
      body: { review },
    } = await request(application).get("/api/employees/4/org-scopes").expect(200);
    await request(application)
      .put("/api/employees/4/org-scopes")
      .send({ review, expected: [], grants: [{ orgUnitId: 1, includeDescendants: true }] })
      .expect(200);
    expect(store.replaceGrants).toHaveBeenCalledWith(
      4,
      [{ orgUnitId: 1, includeDescendants: true }],
      "actor",
      [],
      review
    );
  });

  it("requires explicit expected grants and propagates stale and self denials", async () => {
    const application = await app();
    const path = "/api/employees/4/org-scopes";
    await request(application).put(path).send({ grants: [] }).expect(400);
    expect(store.replaceGrants).not.toHaveBeenCalled();
    const {
      body: { review },
    } = await request(application).get(path).expect(200);
    store.replaceGrants.mockRejectedValueOnce(
      new CapabilityError(409, "org_scopes_conflict", "Stale grants")
    );
    await request(application)
      .put(path)
      .send({ expected: [], grants: [], review })
      .expect(409, { code: "org_scopes_conflict", error: "Stale grants" });
    expect(store.replaceGrants).toHaveBeenLastCalledWith(4, [], "actor", [], review);
    store.replaceGrants.mockRejectedValueOnce(
      new CapabilityError(403, "self_edit_denied", "Self edit denied")
    );
    const selfPath = "/api/employees/9/org-scopes";
    const self = await request(application).get(selfPath).expect(200);
    await request(application)
      .put(selfPath)
      .send({ expected: [], grants: [], review: self.body.review })
      .expect(403);
  });

  it("accepts one canonical contextual ID, rejects unsupported query shapes and enforces its exact permission", async () => {
    const application = await app();
    await request(application).get("/api/organisation/options?employeeId=3").expect(200);
    expect(store.options).toHaveBeenLastCalledWith("actor", { employeeId: 3 });
    expect(usedPermissions.at(-1)).toBe("manage:people");
    await request(application).get("/api/organisation/options?rarId=4294967295").expect(200);
    expect(store.options).toHaveBeenLastCalledWith("actor", { rarId: 4294967295 });
    expect(usedPermissions.at(-1)).toBe("manage:rar");
    store.options.mockClear();
    for (const query of [
      "employeeId=3&rarId=20",
      "employeeId=3&employeeId=3",
      "rarId=20&rarId=21",
      "employeeId[]=3",
      "employeeId[id]=3",
      "unknown=3",
      "employeeId=3&extra=1",
      "__proto__=1",
      ...[
        "",
        "0",
        "01",
        "-1",
        "1.5",
        "1e2",
        "1junk",
        "%203",
        "%2B3",
        "NaN",
        "Infinity",
        "4294967296",
        "9007199254740993",
      ].flatMap((value) => [`employeeId=${value}`, `rarId=${value}`]),
    ])
      await request(application).get(`/api/organisation/options?${query}`).expect(400);
    expect(store.options).not.toHaveBeenCalled();
    const recruiter = await app("recruiter");
    await request(recruiter).get("/api/organisation/options?employeeId=4").expect(403);
    expect(store.options).not.toHaveBeenCalled();
    await request(recruiter).get("/api/organisation/options?rarId=20").expect(200);
    expect(store.options).toHaveBeenLastCalledWith("actor", { rarId: 20 });
  });

  it("keeps the basic chart app-enabled, settings/security admin-only and options recruiter/manager-only", async () => {
    const user = await app("user");
    await request(user).get("/api/org").expect(200);
    await request(user).get("/api/organisation").expect(403);
    await request(user).get("/api/organisation/options").expect(403);
    await request(user).get("/api/employees/4/org-scopes").expect(403);
    for (const role of ["recruiter", "manager"] as const) {
      const application = await app(role);
      await request(application).get("/api/organisation/options").expect(200);
      await request(application)
        .post("/api/organisation/units")
        .send({ name: "IT", parentId: null })
        .expect(403);
      await request(application)
        .put("/api/employees/4/org-scopes")
        .send({ expected: [], grants: [] })
        .expect(403);
    }
    await request(await app(null))
      .get("/api/org")
      .expect(403);
    await request(await app("admin", false))
      .get("/api/org")
      .expect(401);
    expect(store.adminData).not.toHaveBeenCalled();
    expect(store.createUnit).not.toHaveBeenCalled();
    expect(store.replaceGrants).not.toHaveBeenCalled();
  });

  it("rejects malformed IDs, fields, grant shapes and unsupported timezone identifiers at the boundary", async () => {
    const application = await app();
    const review = { actorEmployeeId: 9, revision: 1, binding: "a".repeat(43) };
    for (const id of ["01", "1e2", "-1", "4294967296", "1junk"]) {
      await request(application).get(`/api/employees/${id}/org-scopes`).expect(400);
      await request(application)
        .put(`/api/employees/${id}/org-scopes`)
        .send({ expected: [], grants: [], review })
        .expect(400);
    }
    for (const body of [
      { name: "IT" },
      { name: "IT", parentId: 0 },
      { name: "IT", parentId: null, securityRole: "admin" },
    ])
      await request(application).post("/api/organisation/units").send(body).expect(400);
    for (const body of [
      [],
      { grants: [] },
      { expected: [], grants: [] },
      { expected: [], grants: [], review: { ...review, typo: true } },
      { expected: [], review, grants: [{ orgUnitId: 1, includeDescendants: "true" }] },
      { grants: [], securityRole: "admin" },
      {
        expected: [],
        grants: [
          { orgUnitId: 1, includeDescendants: true },
          { orgUnitId: 1, includeDescendants: false },
        ],
      },
    ])
      await request(application).put("/api/employees/4/org-scopes").send(body).expect(400);
    await request(application)
      .put("/api/organisation/settings")
      .send({ timeZone: "Australia\\Adelaide", revision: 1 })
      .expect(400);
    for (const method of Object.values(store)) expect(method).not.toHaveBeenCalled();
  });
});
