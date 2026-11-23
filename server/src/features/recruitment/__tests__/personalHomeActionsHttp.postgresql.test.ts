import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import type { QueryResultRow as RowDataPacket } from "pg";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresSnapshotDatabase, type SnapshotDatabase } from "../../../db/readSnapshot.js";
import { createOrganisationStore } from "../../../db/organisation/organisation.js";
import * as s from "../../../db/schema.js";

const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../../db/index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const url = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!url)("personal Home HTTP on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
  let database: SnapshotDatabase;
  beforeAll(async () => {
    f = await createRecruitmentPostgresFixture(url!);
    const owned = new URL(url!);
    owned.pathname = `/${f.schemaName}`;
    database = createPostgresSnapshotDatabase(f.pool, () =>
      connectPostgres({ connectionString: owned.href, connectionTimeoutMillis: 5000 })
    );
    state.database = database;
    await database.insert(s.orgUnits).values({ id: 2, name: "HTTP sibling" }).returning();
    await database
      .insert(s.employees)
      .values([
        {
          id: 1,
          namecode: "http-recruiter",
          firstName: "HTTP",
          lastName: "Actor",
          securityRole: "recruiter",
        },
        {
          id: 2,
          namecode: "http-manager",
          firstName: "HTTP",
          lastName: "Actor",
          securityRole: "manager",
        },
        {
          id: 3,
          namecode: "http-admin",
          firstName: "HTTP",
          lastName: "Actor",
          securityRole: "admin",
        },
        {
          id: 4,
          namecode: "http-sibling",
          firstName: "HTTP",
          lastName: "Actor",
          securityRole: "manager",
          orgUnitId: 2,
        },
        {
          id: 5,
          namecode: "http-panel",
          firstName: "HTTP",
          lastName: "Actor",
          securityRole: "user",
          orgUnitId: 2,
        },
      ])
      .returning();
    await database.insert(s.payBands).values({ id: 1, name: "HTTP band" }).returning();
    await database.insert(s.disciplines).values({ id: 1000, name: "HTTP discipline" }).returning();
    await database
      .insert(s.competencies)
      .values({ id: 1000, name: "HTTP competency", disciplineId: 1000 })
      .returning();
    await database
      .insert(s.roles)
      .values({ id: 1, name: "HTTP role", title: "HTTP role", payBandId: 1, competencyId: 1000 })
      .returning();
    await database.insert(s.locations).values({ id: 1, name: "HTTP office" }).returning();
    await database
      .insert(s.rarStatuses)
      .values({ id: 1, name: "HTTP open", stage: "in_progress", sortOrder: 0 })
      .returning();
    await database
      .insert(s.employeeOrgScopeGrants)
      .values({ employeeId: 1, orgUnitId: 1, includeDescendants: false })
      .returning();
    await database
      .insert(s.rars)
      .values(
        [10, 11, 12].map((id) => ({
          id,
          req: `http-${id}`,
          link: `HTTP-${id}`,
          orgUnitId: id === 12 ? 2 : 1,
          hiringManagerEmployeeId: id === 10 ? 2 : 4,
          roleId: 1,
          quantity: 1,
          locationId: 1,
          statusId: 1,
          createdByEmployeeId: 3,
        }))
      )
      .returning();
    await database
      .insert(s.rarRecruiters)
      .values([{ rarId: 10, employeeId: 1 }])
      .returning();
    const workflows = await database.select().from(s.workflowStates);
    for (const [offset, name] of [
      [0, "New"],
      [100, "Final assessment"],
      [200, "Offer"],
      [300, "Technical interview"],
    ] as const) {
      const workflowStateId = workflows.find((row) => row.name === name)!.id;
      await database
        .insert(s.applicantProfiles)
        .values(
          [10, 11, 12].map((id) => ({
            id: id + offset,
            firstName: "HTTP",
            lastName: `Applicant-${id + offset}`,
          }))
        )
        .returning();
      await database
        .insert(s.rarApplicants)
        .values(
          [10, 11, 12].map((id) => ({
            id: id + offset,
            rarId: id,
            applicantProfileId: id + offset,
            workflowStateId,
          }))
        )
        .returning();
    }
    const { rows: metadata } = await f.pool.query<RowDataPacket>(
      "SELECT VERSION() AS version, (SELECT COUNT(*) FROM drizzle.__drizzle_migrations) AS migrations"
    );
    console.info("Owned personal HTTP engine", metadata[0]);
  }, 120000);
  beforeEach(async () => {
    await database.delete(s.interviewPanelMembers);
    await database.delete(s.interviews);
    await database
      .update(s.employees)
      .set({ securityRole: "recruiter", disabled: false })
      .where(eq(s.employees.id, 1));
    await database.delete(s.rarRecruiters);
    await database.insert(s.rarRecruiters).values({ rarId: 10, employeeId: 1 }).returning();
  });
  afterAll(async () => {
    if (!f) return;
    await f.cleanup();
    const config = new URL(url!);
    const verifier = await connectPostgres({
      database: config.pathname.slice(1),
      host: config.hostname,
      port: Number(config.port),
      user: decodeURIComponent(config.username),
      password: decodeURIComponent(config.password),
    });
    try {
      const { rows: rows } = await verifier.query<RowDataPacket>(
        "SELECT (SELECT COUNT(*)::integer FROM pg_database WHERE datname=$1) AS schemas_remaining, (SELECT COUNT(*)::integer FROM pg_stat_activity WHERE datname=$2) AS connections_remaining",
        [f.schemaName, f.schemaName]
      );
      expect(rows[0]).toMatchObject({ schemas_remaining: 0, connections_remaining: 0 });
      console.info("Owned personal HTTP cleanup", rows[0]);
    } finally {
      await verifier.end();
    }
  });
  function app(change?: () => Promise<void>) {
    const organisation = createOrganisationStore(database);
    return createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
      organisationStore: change
        ? {
            ...organisation,
            readSnapshot: (name, action, options) =>
              organisation.readSnapshot(
                name,
                async () => {
                  await change();
                  return action();
                },
                options
              ),
          }
        : organisation,
    });
  }
  async function login(name = "http-recruiter", application = app()) {
    const agent = request.agent(application);
    await agent.post("/api/auth/login").send({ username: name, password: "fictional" }).expect(200);
    return agent;
  }
  it("keeps visible broad but counts and lists mine only for the named recruiter on all three recruitment queues", async () => {
    const agent = await login();
    const visible = await agent.get("/api/home-actions").expect(200);
    const explicit = await agent.get("/api/home-actions?context=visible").expect(200);
    expect(explicit.body).toEqual(visible.body);
    const mine = await agent.get("/api/home-actions?context=mine").expect(200);
    for (const id of ["screen-cvs", "schedule-interviews", "offer-applicants"]) {
      expect(visible.body.actions.find((row: { id: string }) => row.id === id).count).toBe(2);
      expect(mine.body.actions.find((row: { id: string }) => row.id === id).count).toBe(1);
      const broadRows = await agent.get(`/api/home-actions/${id}/items`).expect(200);
      const ownRows = await agent.get(`/api/home-actions/${id}/items?context=mine`).expect(200);
      expect(broadRows.body.items).toHaveLength(2);
      expect(ownRows.body.items).toHaveLength(1);
      expect(ownRows.body.items[0]).toMatchObject(
        id === "screen-cvs"
          ? { id: 10, applicantCount: 1 }
          : { rarId: 10, applicantId: id === "offer-applicants" ? 210 : 310 }
      );
    }
  });
  it.each(["/api/home-actions", "/api/home-actions/screen-cvs/items"])(
    "rejects rather than broadens a trailing mine beyond the simple parser limit: %s",
    async (path) => {
      const agent = await login();
      const query = [...Array<string>(1000).fill("x=0"), "context=mine"].join("&");
      expect(Buffer.byteLength(query, "utf8")).toBe(4012);
      const result = await agent.get(`${path}?${query}`).expect(400);
      expect(result.body).toMatchObject({
        error: "Home action query exceeds 8192 UTF-8 bytes or 1000 pairs",
      });
    }
  );
  it.each(["context=visible", "context=unknown", "context%5B%5D=mine", "context%5Bx%5D=mine"])(
    "rejects a hidden duplicate or encoded bracket context after 1000 pairs: %s",
    async (tail) => {
      const agent = await login();
      const query = ["context=mine", ...Array<string>(999).fill("x=0"), tail].join("&");
      for (const path of ["/api/home-actions", "/api/home-actions/screen-cvs/items"]) {
        const result = await agent.get(`${path}?${query}`).expect(400);
        expect(result.body).toMatchObject({
          error: "Home action query exceeds 8192 UTF-8 bytes or 1000 pairs",
        });
      }
    }
  );
  it.each(["/api/home-actions", "/api/home-actions/screen-cvs/items"])(
    "keeps exact finite byte/pair boundaries and ignores unknown keys below budget: %s",
    async (path) => {
      const agent = await login();
      const mine = await agent.get(`${path}?context=mine`).expect(200);
      const atPairLimit = [...Array<string>(999).fill("x=0"), "context=mine"].join("&");
      const prefix = "context=mine&x=";
      const atByteLimit = prefix + "a".repeat(8192 - Buffer.byteLength(prefix, "utf8"));
      expect(Buffer.byteLength(atByteLimit, "utf8")).toBe(8192);
      for (const query of [
        atPairLimit,
        atByteLimit,
        "x=ignored&%63ontext=mine&employeeId=3&actorEmployeeId=3&role=admin&username=http-admin",
      ]) {
        expect((await agent.get(`${path}?${query}`).expect(200)).body).toEqual(mine.body);
      }
      await agent.get(`${path}?${atByteLimit}a`).expect(400);
      const visible = await agent.get(path).expect(200);
      expect(
        (await agent.get(`${path}?x=ignored&role=admin&employeeId=3`).expect(200)).body
      ).toEqual(visible.body);
      expect((await agent.get(`${path}?context=visible&x=ignored`).expect(200)).body).toEqual(
        visible.body
      );
    }
  );
  it("does not turn administrator visibility into named personal manager responsibility", async () => {
    const admin = await login("http-admin");
    const broad = await admin.get("/api/home-actions").expect(200);
    const own = await admin.get("/api/home-actions?context=mine").expect(200);
    expect(
      broad.body.actions.find((row: { id: string }) => row.id === "final-assessments").count
    ).toBe(3);
    expect(
      own.body.actions.find((row: { id: string }) => row.id === "final-assessments").count
    ).toBe(0);
    await admin
      .get("/api/home-actions/final-assessments/items?context=mine")
      .expect(200, { kind: "applicant", items: [] });
    const manager = await login("http-manager");
    const ownManager = await manager
      .get("/api/home-actions/final-assessments/items?context=mine")
      .expect(200);
    expect(ownManager.body.items.map((row: { id: number }) => row.id)).toEqual([10]);
  });
  it.each([
    "context=",
    "context=Mine",
    "context=%20mine",
    "context=unknown",
    "context=mine&context=visible",
    "context=mine&context=mine",
    "context[]=mine",
    "context[x]=mine",
    "context=mine&context[]=visible",
  ])("rejects exact malformed query %s on both authenticated APIs", async (query) => {
    const agent = await login();
    for (const path of ["/api/home-actions", "/api/home-actions/screen-cvs/items"]) {
      const response = await agent.get(`${path}?${query}`).expect(400);
      expect(response.body).toMatchObject({ error: "context must be visible or mine" });
    }
  });
  it("retains authentication, current active role and action gates", async () => {
    await request(app()).get("/api/home-actions?context=mine").expect(401);
    await request(app()).get("/api/home-actions/screen-cvs/items?context=mine").expect(401);
    const panel = await login("http-panel");
    await panel.get("/api/home-actions/screen-cvs/items?context=mine").expect(403);
    const recruiter = await login();
    await recruiter.get("/api/home-actions/final-assessments/items?context=mine").expect(403);
    await database.update(s.employees).set({ disabled: true }).where(eq(s.employees.id, 1));
    await recruiter.get("/api/home-actions?context=mine").expect(403);
  });
  it.each(["/api/home-actions?context=mine", "/api/home-actions/screen-cvs/items?context=mine"])(
    "keeps scope, actor and responsibility on the same real read snapshot: %s",
    async (path) => {
      let changed = false;
      const agent = await login(
        "http-recruiter",
        app(async () => {
          if (changed) return;
          changed = true;
          await f.database.delete(s.rarRecruiters).where(eq(s.rarRecruiters.employeeId, 1));
        })
      );
      const first = await agent.get(path).expect(200);
      if (path.includes("/items"))
        expect(first.body.items.map((row: { id: number }) => row.id)).toEqual([10]);
      else
        expect(
          first.body.actions.find((row: { id: string }) => row.id === "screen-cvs").count
        ).toBe(1);
      const next = await agent.get(path).expect(200);
      if (path.includes("/items")) expect(next.body.items).toEqual([]);
      else
        expect(next.body.actions.find((row: { id: string }) => row.id === "screen-cvs").count).toBe(
          0
        );
      expect(changed).toBe(true);
    }
  );

  it("mounts named-manager review and the narrow cross-department own-panel queues without private evidence", async () => {
    await database
      .insert(s.locationRooms)
      .values({ id: 1, locationId: 1, name: "HTTP room" })
      .returning();
    const typeId = (await database.select().from(s.interviewTypes)).find(
      (row) => row.name === "technical"
    )!.id;
    const softTypeId = (await database.select().from(s.interviewTypes)).find(
      (row) => row.name === "soft-skills"
    )!.id;
    await database
      .insert(s.interviews)
      .values(
        [
          { id: 20, rarApplicantId: 110, scheduledAt: new Date("2000-01-01T00:00:00Z") },
          { id: 21, rarApplicantId: 10, scheduledAt: new Date("2000-01-01T00:00:00Z") },
          { id: 22, rarApplicantId: 10, scheduledAt: new Date("2050-01-01T00:00:00Z") },
        ].map((row) => ({
          ...row,
          interviewTypeId: row.id === 22 ? softTypeId : typeId,
          roomId: 1,
        }))
      )
      .returning();
    await database
      .insert(s.interviewPanelMembers)
      .values(
        [20, 21, 22].map((interviewId) => ({
          interviewId,
          employeeId: 5,
          published: interviewId === 20,
          finalSummary: "PRIVATE_HTTP_EVIDENCE",
        }))
      )
      .returning();
    for (const [username, actionId, expected, ids] of [
      ["http-manager", "review-results", 1, [20]],
      ["http-admin", "review-results", 0, []],
      ["http-panel", "upcoming-interviews", 1, [22]],
      ["http-panel", "publish-notes", 1, [21]],
    ] as const) {
      const agent = await login(username);
      const count = await agent.get("/api/home-actions?context=mine").expect(200);
      expect(count.body.actions.find((row: { id: string }) => row.id === actionId).count).toBe(
        expected
      );
      const details = await agent
        .get(`/api/home-actions/${actionId}/items?context=mine`)
        .expect(200);
      expect(details.body.items.map((row: { id: number }) => row.id)).toEqual(ids);
      expect(JSON.stringify(details.body)).not.toMatch(/PRIVATE_HTTP_EVIDENCE|finalSummary|rating/);
      if (username === "http-panel") {
        const visible = await agent.get(`/api/home-actions/${actionId}/items`).expect(200);
        expect(details.body).toEqual(visible.body);
        await agent.get("/api/rars").expect(403);
        await agent.get("/api/rars/10/applicants").expect(403);
      }
    }
  });
});
