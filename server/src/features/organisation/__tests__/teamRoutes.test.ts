import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createTeamStore } from "../../../db/organisation/teams.js";
import { CapabilityError } from "../../capability/capabilityError.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";
import type { SecurityRole } from "@nlistly/shared";
vi.mock("../../../db/index.js", () => ({ db: undefined }));

function fixture() {
  return memoryDatabase({
    organisation_control: [{ id: 1, revision: 1 }],
    employees: [
      {
        id: 1,
        namecode: "manager",
        securityRole: "manager",
        disabled: false,
        lineManagerId: null,
        orgUnitId: 99,
      },
      {
        id: 2,
        namecode: "report",
        securityRole: "user",
        disabled: false,
        lineManagerId: 1,
        orgUnitId: 99,
        teamId: 30,
        firstName: "Taylor",
        lastName: "West",
        roleId: 7,
      },
      ...["admin", "recruiter", "user"].map((securityRole, index) => ({
        id: index + 3,
        namecode: securityRole,
        securityRole,
        disabled: false,
        lineManagerId: null,
        orgUnitId: 99,
      })),
    ],
    org_units: [
      { id: 10, name: "Granted", parentId: null },
      { id: 11, name: "Child", parentId: 10 },
      { id: 99, name: "Other", parentId: null },
    ],
    employee_org_scope_grants: [{ employeeId: 1, orgUnitId: 10, includeDescendants: true }],
    roles: [{ id: 7, name: "SE", title: "Software Engineer" }],
    teams: [
      { id: 10, name: "Granted team", orgUnitId: 10 },
      { id: 30, name: "Reporting team", orgUnitId: 99 },
      { id: 40, name: "PRIVATE_SENTINEL", orgUnitId: 99 },
    ],
    audit_events: [],
    employee_team_history: [],
  });
}
async function setup(
  options: { username?: string; role?: SecurityRole | null; authenticated?: boolean } = {}
) {
  const module = await import("../teamRoutes.js").catch(() => null);
  expect(module, "dedicated mounted team router must exist").not.toBeNull();
  const f = fixture();
  const store = createTeamStore(f.database as never);
  const app = express();
  const list = vi.spyOn(store, "list");
  app.use(express.json());
  app.use((req, _res, next) => {
    req.isAuthenticated = (() => options.authenticated !== false) as typeof req.isAuthenticated;

    next();
  });
  app.use(
    "/api/teams",
    module!.teamRoutes({
      store,
      username: () => options.username ?? "manager",
      role: async () => (options.role === undefined ? "manager" : options.role),
    })
  );
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (error instanceof CapabilityError)
        res.status(error.status).json({ error: error.message, code: error.code });
      else res.status(500).json({ error: "Internal failure" });
    }
  );
  const client = request(app);
  return { ...f, store, list, client };
}

describe("mounted dedicated team API with actual scoped store", () => {
  it("lets a delegated manager CRUD with minimal DTOs and persisted GET readback", async () => {
    const { client, rows } = await setup();
    const initial = await client.get("/api/teams").expect(200);
    expect(initial.headers["cache-control"]).toBe("no-store");
    expect(initial.body).toEqual({
      teams: [
        { id: 10, name: "Granted team", orgUnitId: 10, orgUnitName: "Granted", canManage: true },
        { id: 30, name: "Reporting team", orgUnitId: 99, orgUnitName: "Other", canManage: false },
        { id: 40, name: "PRIVATE_SENTINEL", orgUnitId: 99, orgUnitName: "Other", canManage: false },
      ],
      departments: [
        { id: 10, name: "Granted" },
        { id: 11, name: "Child" },
      ],
    });
    const created = (
      await client.post("/api/teams").send({ name: " New ", orgUnitId: 11 }).expect(201)
    ).body;
    expect(created).toEqual({
      id: 41,
      name: "New",
      orgUnitId: 11,
      orgUnitName: "Child",
      canManage: true,
    });
    await client
      .patch(`/api/teams/${created.id}`)
      .send({ name: "Renamed", orgUnitId: 10 })
      .expect(200);
    expect((await client.get("/api/teams").expect(200)).body.teams).toContainEqual({
      ...created,
      name: "Renamed",
      orgUnitId: 10,
      orgUnitName: "Granted",
    });
    await client.delete(`/api/teams/${created.id}`).expect(204);
    expect(
      (await client.get("/api/teams").expect(200)).body.teams.some(
        (row: { id: number }) => row.id === created.id
      )
    ).toBe(false);
    expect(rows.audit_events?.map((row) => row.action)).toEqual(["created", "updated", "deleted"]);
  });
  it.each(["user", "recruiter"] as const)(
    "lets %s read organisation-wide minimal metadata but denies all writes",
    async (role) => {
      const { client, rows } = await setup({ username: role, role });
      const actor = rows.employees!.find((row) => row.namecode === role)!;
      rows.employee_org_scope_grants!.push({
        employeeId: actor.id,
        orgUnitId: 99,
        includeDescendants: true,
      });
      const before = structuredClone(rows);
      const result = await client.get("/api/teams").expect(200);
      expect(result.body).toEqual({
        teams: [
          { id: 10, name: "Granted team", orgUnitId: 10, orgUnitName: "Granted", canManage: false },
          { id: 30, name: "Reporting team", orgUnitId: 99, orgUnitName: "Other", canManage: false },
          {
            id: 40,
            name: "PRIVATE_SENTINEL",
            orgUnitId: 99,
            orgUnitName: "Other",
            canManage: false,
          },
        ],
        departments: [],
      });
      await client.head("/api/teams").expect(200);
      await client.post("/api/teams").send({ name: "Denied", orgUnitId: 99 }).expect(403);
      await client.patch("/api/teams/40").send({ name: "Denied", orgUnitId: 99 }).expect(403);
      await client.delete("/api/teams/40").expect(403);
      expect(rows).toEqual(before);
    }
  );
  it.each([null] as const)("refuses role %s before any store reader", async (role) => {
    const { client, list, rows } = await setup({ role });
    await client.get("/api/teams").expect(403);
    await client.get("/api/teams/30/members").expect(403);
    await client.post("/api/teams").send({ name: "Denied", orgUnitId: 10 }).expect(403);
    await client.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 10 }).expect(403);
    await client.delete("/api/teams/10").expect(403);
    expect(list).not.toHaveBeenCalled();
    expect(rows.audit_events).toEqual([]);
  });
  it("serves basic employee names and current job titles for just the requested team", async () => {
    const { client } = await setup({ username: "user", role: "user" });
    await client
      .get("/api/teams/30/members")
      .expect(200, [{ id: 2, firstName: "Taylor", lastName: "West", title: "Software Engineer" }]);
    await client.get("/api/teams/10/members").expect(200, []);
    await client.get("/api/teams/999/members").expect(404);
    await client.get("/api/teams/0/members").expect(400);
    await client.get("/api/teams/30/members?includeInactive=true").expect(400);
  });
  it("requires authentication", async () => {
    const { client, list } = await setup({ authenticated: false });
    await client.get("/api/teams").expect(401);
    expect(list).not.toHaveBeenCalled();
  });

  it.each(["manager ", "mánager", "missing"])(
    "rejects non-case identity alias %s despite a permissive route role",
    async (username) => {
      const { client, rows } = await setup({ username });
      await client.get("/api/teams").expect(403);
      await client.get("/api/teams/30/members").expect(403);
      await client.post("/api/teams").send({ name: "Denied", orgUnitId: 10 }).expect(403);
      await client.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 10 }).expect(403);
      await client.delete("/api/teams/10").expect(403);
      expect(rows.audit_events).toEqual([]);
    }
  );
  it.each(["disabled", "roleless"])(
    "rejects a current %s actor despite a stale permissive route role",
    async (state) => {
      const { client, rows } = await setup();
      if (state === "disabled") rows.employees![0]!.disabled = true;
      else rows.employees![0]!.securityRole = null;
      const before = structuredClone(rows);
      await client.get("/api/teams").expect(403);
      await client.head("/api/teams").expect(403);
      await client.get("/api/teams/30/members").expect(403);
      await client.post("/api/teams").send({ name: "Denied", orgUnitId: 10 }).expect(403);
      await client.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 10 }).expect(403);
      await client.delete("/api/teams/10").expect(403);
      expect(rows).toEqual(before);
    }
  );
  it("keeps all teams readable after grant revocation without preserving writable choices", async () => {
    const { client, rows } = await setup();
    rows.employee_org_scope_grants = [];
    const response = await client.get("/api/teams").expect(200);
    expect(response.body.teams.map((row: { id: number }) => row.id)).toEqual([10, 30, 40]);
    expect(response.body.teams.every((row: { canManage: boolean }) => !row.canManage)).toBe(true);
    expect(response.body.departments).toEqual([]);
    await client.post("/api/teams").send({ name: "Denied", orgUnitId: 10 }).expect(403);
    await client.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 10 }).expect(404);
    await client.delete("/api/teams/10").expect(404);
    expect(rows.audit_events).toEqual([]);
  });
  it("masks reporting-only/outside/missing commands and preserves rows/audits", async () => {
    const { client, rows } = await setup();
    const before = structuredClone(rows);
    for (const id of [30, 40, 999]) {
      await client.patch(`/api/teams/${id}`).send({ name: "Denied", orgUnitId: 10 }).expect(404);
      await client.delete(`/api/teams/${id}`).expect(404);
    }
    await client.post("/api/teams").send({ name: "Denied", orgUnitId: 99 }).expect(403);
    await client.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 99 }).expect(403);
    expect(rows).toEqual(before);
  });
  it("rejects malformed IDs, body ownership hints and query hints without mutation", async () => {
    const { client, rows } = await setup();
    const before = structuredClone(rows);
    for (const id of ["0", "01", "-1", "1e1", "10junk", "4294967296"]) {
      await client.patch(`/api/teams/${id}`).send({ name: "Denied", orgUnitId: 10 }).expect(400);
      await client.delete(`/api/teams/${id}`).expect(400);
    }
    for (const body of [
      { name: "Invalid" },
      { name: "", orgUnitId: 10 },
      { name: "Invalid", orgUnitId: "10" },
      { name: "Invalid", orgUnitId: 10, canManage: true },
      { name: "Invalid", orgUnitId: 10, username: "admin" },
    ]) {
      await client.post("/api/teams").send(body).expect(400);
      await client.patch("/api/teams/10").send(body).expect(400);
    }
    await client.get("/api/teams?role=admin").expect(400);
    expect(rows).toEqual(before);
  });
  it("supports case-only accounts and administrator all-department authority", async () => {
    const { client, rows } = await setup({ username: "AdMiN", role: "admin" });
    expect((await client.get("/api/teams").expect(200)).body.teams).toHaveLength(3);
    const created = (
      await client.post("/api/teams").send({ name: "Admin team", orgUnitId: 99 }).expect(201)
    ).body;
    await client.delete(`/api/teams/${created.id}`).expect(204);
    expect(rows.audit_events?.map((row) => row.changedBy)).toEqual(["AdMiN", "AdMiN"]);
  });
  it("surfaces in-use and current actor revocation errors without write audits", async () => {
    const { client, rows } = await setup();
    rows.employee_team_history!.push({ id: 1, teamId: 10 });
    await client.delete("/api/teams/10").expect(409);
    rows.employees![0]!.securityRole = "recruiter";
    const read = await client.get("/api/teams").expect(200);
    expect(read.body.teams.every((row: { canManage: boolean }) => !row.canManage)).toBe(true);
    expect(read.body.departments).toEqual([]);
    await client.patch("/api/teams/10").send({ name: "Denied", orgUnitId: 10 }).expect(403);
    await client.delete("/api/teams/10").expect(403);
    expect(rows.audit_events).toEqual([]);
  });
});
