import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { connectPostgres } from "../../../__tests__/fixtures/postgresFixture.js";
import { eq } from "drizzle-orm";
import { createApp } from "../../../http/app.js";
import { createRecruitmentPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { createPostgresSnapshotDatabase } from "../../../db/readSnapshot.js";
import { createDataTransferStore } from "../../../db/transfer/dataTransfer.js";
import * as s from "../../../db/schema.js";
const state = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("../../../db/index.js", () => ({
  get db() {
    return state.database;
  },
  checkDatabase: async () => true,
}));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)(
  "employee-owned applicant notes through real HTTP and PostgreSQL",
  () => {
    let f: Awaited<ReturnType<typeof createRecruitmentPostgresFixture>>;
    let app: ReturnType<typeof createApp>;
    let application: number;
    let recruiter: number;
    let administrator: number;
    const insert = async (query: PromiseLike<Array<{ id: number }>>) => Number((await query)[0].id);
    beforeAll(async () => {
      const target = new URL(explicit!);
      if (target.hostname !== "127.0.0.1") throw new Error("Owned loopback engine required");
      f = await createRecruitmentPostgresFixture(explicit!);
      target.pathname = `/${f.schemaName}`;
      state.database = createPostgresSnapshotDatabase(f.pool, () =>
        connectPostgres({ connectionString: target.href, connectionTimeoutMillis: 5000 })
      );
      const db = f.database;
      const band = await insert(
        db.insert(s.payBands).values({ name: "Synthetic band" }).returning()
      );
      const discipline = await insert(
        db.insert(s.disciplines).values({ name: "Synthetic discipline" }).returning()
      );
      const competency = await insert(
        db
          .insert(s.competencies)
          .values({ name: "Synthetic qualification", disciplineId: discipline })
          .returning()
      );
      const role = await insert(
        db
          .insert(s.roles)
          .values({
            name: "Synthetic role",
            title: "Synthetic role",
            competencyId: competency,
            payBandId: band,
          })
          .returning()
      );
      const location = await insert(
        db.insert(s.locations).values({ name: "Synthetic office" }).returning()
      );
      const status = await insert(
        db
          .insert(s.rarStatuses)
          .values({ name: "Open", stage: "in_progress", sortOrder: 1 })
          .returning()
      );
      for (const securityRole of ["user", "recruiter", "manager", "admin"] as const) {
        const id = await insert(
          db
            .insert(s.employees)
            .values({
              namecode: `note-${securityRole}`,
              firstName: "Synthetic",
              lastName: securityRole,
              securityRole,
              orgUnitId: 1,
            })
            .returning()
        );
        if (securityRole === "recruiter") recruiter = id;
        if (securityRole === "admin") administrator = id;
        await db
          .insert(s.employeeOrgScopeGrants)
          .values({ employeeId: id, orgUnitId: 1, includeDescendants: false })
          .returning();
      }
      const rar = await insert(
        db
          .insert(s.rars)
          .values({
            link: "SYNTHETIC-NOTES",
            roleId: role,
            locationId: location,
            statusId: status,
            quantity: 1,
            createdByEmployeeId: administrator,
            orgUnitId: 1,
          })
          .returning()
      );
      const profile = await insert(
        db
          .insert(s.applicantProfiles)
          .values({ firstName: "Synthetic", lastName: "Applicant" })
          .returning()
      );
      const [workflow] = await db.select().from(s.workflowStates).limit(1);
      application = await insert(
        db
          .insert(s.rarApplicants)
          .values({ rarId: rar, applicantProfileId: profile, workflowStateId: workflow!.id })
          .returning()
      );
      app = createApp({
        authenticate: (req, _res, next) =>
          req.logIn({ uid: String(req.body.username), authorizedByGroupSearch: true }, next),
      });
    }, 120000);
    afterAll(async () => f?.cleanup());
    async function login(username: string) {
      const agent = request.agent(app);
      await agent.post("/api/auth/login").send({ username, password: "synthetic" }).expect(200);
      return agent;
    }
    it.each(["recruiter", "manager", "admin"])(
      "lets %s create/edit/delete only their own notes with server-resolved employee identity",
      async (role) => {
        const client = await login(`note-${role}`);
        const me = (await client.get("/api/auth/me").expect(200)).body;
        const created = (
          await client
            .post(`/api/applicants/${application}/notes`)
            .send({ body: "  Synthetic note  ", employeeId: -1, author: "forged" })
            .expect(201)
        ).body;
        expect(created).toMatchObject({
          applicantId: application,
          body: "Synthetic note",
          employeeId: me.employeeId,
          authorName: `Synthetic ${role}`,
        });
        expect(created).not.toHaveProperty("author");
        expect(
          (
            await f.database
              .select()
              .from(s.applicantNotes)
              .where(eq(s.applicantNotes.id, created.id))
          )[0]
        ).toMatchObject({ employeeId: me.employeeId, body: "Synthetic note" });
        const other = await login(role === "admin" ? "note-manager" : "note-admin");
        await other
          .patch(`/api/applicant-notes/${created.id}`)
          .send({ body: "Not mine" })
          .expect(403);
        await other.delete(`/api/applicant-notes/${created.id}`).expect(403);
        await client
          .patch(`/api/applicant-notes/${created.id}`)
          .send({ body: "Updated" })
          .expect(200);
        await client.delete(`/api/applicant-notes/${created.id}`).expect(204);
        expect(
          await f.database
            .select()
            .from(s.applicantNotes)
            .where(eq(s.applicantNotes.id, created.id))
        ).toEqual([]);
      }
    );
    it("does not let an ordinary app user write recruitment notes", async () => {
      const client = await login("note-user");
      const before = await f.database.select().from(s.applicantNotes);
      await client
        .post(`/api/applicants/${application}/notes`)
        .send({ body: "Denied" })
        .expect(403);
      expect(await f.database.select().from(s.applicantNotes)).toEqual(before);
    });
    it("retains ownership after an account rename and denies a new employee reusing the old namecode", async () => {
      const client = await login("note-recruiter");
      const created = (
        await client
          .post(`/api/applicants/${application}/notes`)
          .send({ body: "Persistent identity" })
          .expect(201)
      ).body;
      await f.database
        .update(s.employees)
        .set({ namecode: "note-renamed", firstName: "Renamed" })
        .where(eq(s.employees.id, recruiter));
      const replacement = await insert(
        f.database
          .insert(s.employees)
          .values({
            namecode: "note-recruiter",
            firstName: "Different",
            lastName: "Employee",
            securityRole: "recruiter",
            orgUnitId: 1,
          })
          .returning()
      );
      await f.database
        .insert(s.employeeOrgScopeGrants)
        .values({ employeeId: replacement, orgUnitId: 1, includeDescendants: false })
        .returning();
      const reused = await login("note-recruiter");
      await reused
        .patch(`/api/applicant-notes/${created.id}`)
        .send({ body: "Hijacked" })
        .expect(403);
      await reused.delete(`/api/applicant-notes/${created.id}`).expect(403);
      const renamed = await login("NOTE-RENAMED");
      expect(
        (await renamed.get(`/api/applicants/${application}/notes`).expect(200)).body
      ).toContainEqual(
        expect.objectContaining({
          id: created.id,
          employeeId: recruiter,
          authorName: "Renamed recruiter",
        })
      );
      await renamed
        .patch(`/api/applicant-notes/${created.id}`)
        .send({ body: "Still owned" })
        .expect(200);
      const admin = await login("note-admin");
      const denied = await admin.delete(`/api/employees/${recruiter}`).expect(409);
      expect(denied.body.error).toMatch(/applicant note author/);
      const datasets = await createDataTransferStore(f.database).exportAll();
      const notes = datasets.find((data) => data.filename === "applicant_notes.csv")!;
      expect(notes.columns).toContain("employeeId");
      expect(notes.columns).not.toContain("author");
      expect(notes.rows).toContainEqual(
        expect.objectContaining({ id: created.id, employeeId: recruiter })
      );
      await renamed.delete(`/api/applicant-notes/${created.id}`).expect(204);
      expect(administrator).not.toBe(recruiter);
    });
    it("enforces the restrictive author FK and a safe display fallback even without a name or app access", async () => {
      const employeeId = await insert(
        f.database
          .insert(s.employees)
          .values({ firstName: "", lastName: "", orgUnitId: 1 })
          .returning()
      );
      const id = await insert(
        f.database
          .insert(s.applicantNotes)
          .values({ rarApplicantId: application, employeeId, body: "Retained author" })
          .returning()
      );
      await expect(
        f.pool.query("DELETE FROM employees WHERE id=$1", [employeeId])
      ).rejects.toMatchObject({ code: "23001" });
      await expect(
        f.pool.query(
          'INSERT INTO applicant_notes ("rarApplicantId","employeeId",body) VALUES ($1,999999,\'Invalid\')',
          [application]
        )
      ).rejects.toMatchObject({ code: "23503" });
      const admin = await login("note-admin");
      expect(
        (await admin.get(`/api/applicants/${application}/notes`).expect(200)).body
      ).toContainEqual(
        expect.objectContaining({ id, employeeId, authorName: `Employee #${employeeId}` })
      );
      await admin.patch(`/api/applicant-notes/${id}`).send({ body: "Admin override" }).expect(403);
    });
  }
);
