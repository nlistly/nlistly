import { createOrganisationStore } from "../../../db/organisation/organisation.js";

import request from "supertest";
import type { RequestHandler } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import { createCapabilityAppointmentStore } from "../../../db/capability/capabilityAppointments.js";
import { createCapabilityFrameworkStore } from "../../../db/capability/capabilityFrameworks.js";
import { createCapabilityCatalogueStore } from "../../../db/capability/capabilityCatalogue.js";
import { createCapabilityReviewStore } from "../../../db/capability/capabilityReviews.js";

import { createCapabilityPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { employees } from "../../../db/schema.js";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));

describe.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)(
  "mounted capability HTTP boundaries on PostgreSQL",
  () => {
    let fixture: Awaited<ReturnType<typeof createCapabilityPostgresFixture>>;
    beforeAll(async () => {
      fixture = await createCapabilityPostgresFixture(process.env.POSTGRES_TEST_DATABASE_URL!);
      await fixture.pool.query("INSERT INTO teams (id,name) VALUES (10,'Fixture team')");
      await fixture.pool.query(
        "INSERT INTO disciplines (id,name,\"leadEmployeeId\") VALUES (10,'Fixture discipline',NULL)"
      );
      await fixture.pool.query(
        "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (101,'Fixture qualification',10)"
      );
      await fixture.pool.query("INSERT INTO pay_bands (id,name) VALUES (1,'Private pay band')");
      await fixture.pool.query(
        "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (1,'Fixture role','Fixture title',1,101)"
      );
      await fixture.database
        .insert(employees)
        .values([
          {
            id: 1,
            firstName: "Fixture",
            lastName: "User",
            namecode: "user",
            securityRole: "user",
            teamId: 10,
            roleId: 1,
          },
          { id: 2, firstName: "Fixture", lastName: "Lead", namecode: "lead", securityRole: "user" },
          {
            id: 3,
            firstName: "Fixture",
            lastName: "Admin",
            namecode: "admin",
            securityRole: "admin",
          },
          {
            id: 4,
            firstName: "Fixture",
            lastName: "Roleless",
            namecode: "roleless",
            securityRole: null,
          },
          {
            id: 5,
            firstName: "Fixture",
            lastName: "Disabled",
            namecode: "disabled",
            securityRole: "user",
            disabled: true,
          },
          {
            id: 6,
            firstName: "Fixture",
            lastName: "Manager",
            namecode: "manager",
            securityRole: "manager",
          },
        ])
        .returning();
    }, 30000);
    afterAll(async () => fixture?.cleanup());
    function app(username = "user") {
      const authenticate: RequestHandler = (req, _res, next) =>
        req.logIn({ uid: username, authorizedByGroupSearch: true }, (error) =>
          next(error ?? undefined)
        );
      return createApp({
        organisationStore: createOrganisationStore(fixture.database),
        authenticate,
        employeeStore: createEmployeeStore(fixture.database),
        capabilityAppointmentStore: createCapabilityAppointmentStore(fixture.database),
        capabilityFrameworkStore: createCapabilityFrameworkStore(fixture.database),
        capabilityCatalogueStore: createCapabilityCatalogueStore(fixture.database),
        capabilityReviewStore: createCapabilityReviewStore(fixture.database),
      });
    }
    async function agent(username: string) {
      const client = request.agent(app(username));
      await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
      return client;
    }
    it("mounts capability under existing authentication and appointment authority", async () => {
      const paths = [
        "/context",
        "/catalogue",
        "/directory",
        "/appointments",
        "/frameworks/1",
        "/disciplines/10/criteria",
      ];
      for (const path of paths)
        await request(app())
          .get(`/api/capability${path}`)
          .expect(401)
          .expect(({ body }) => expect(body.code).toBe("authentication_required"));
      for (const username of ["roleless", "disabled", "missing"]) {
        const client = await agent(username);
        for (const path of paths) await client.get(`/api/capability${path}`).expect(403);
      }
      const user = await agent("user");
      const admin = await agent("admin");
      const lead = await agent("lead");
      const context = (await user.get("/api/capability/context").expect(200)).body;
      expect(context).toMatchObject({
        employeeId: 1,
        employee: { id: 1, firstName: "Fixture", lastName: "User", lineManagerId: null },
        disciplineIds: [],
        teamIds: [],
        mobilityCoordinator: false,
        canManageSettings: false,
      });
      expect(context.routingBlockers).toContainEqual({ code: "line_manager_missing" });
      expect(context.routingBlockers).toContainEqual({ code: "scale_missing" });
      const catalogue = (await user.get("/api/capability/catalogue").expect(200)).body;
      expect(catalogue).toMatchObject({
        disciplines: [{ id: 10, name: "Fixture discipline" }],
        competencies: [
          { id: 101, name: "Fixture qualification", disciplineId: 10, framework: null },
        ],
        scale: null,
        roles: [{ id: 1, name: "Fixture role", title: "Fixture title", competencyId: 101 }],
      });
      const directory = (await user.get("/api/capability/directory").expect(200)).body;
      expect(directory).toContainEqual({
        id: 1,
        firstName: "Fixture",
        lastName: "User",
        team: { id: 10, name: "Fixture team" },
        role: { id: 1, name: "Fixture role", title: "Fixture title" },
        awards: [],
      });
      expect(JSON.stringify({ context, catalogue, directory })).not.toMatch(
        /securityRole|namecode|assessment|narrative|payBand|createdBy|themeScheme/
      );
      expect(directory.some((row: { id: number }) => row.id === 5)).toBe(false);
      await user.get("/api/capability/appointments").expect(403);
      await user
        .put("/api/capability/appointments/disciplines/10")
        .send({ employeeId: 2 })
        .expect(403);
      await admin
        .put("/api/capability/appointments/disciplines/01")
        .send({ employeeId: 2 })
        .expect(400);
      await admin
        .put("/api/capability/appointments/disciplines/10")
        .send({ employeeId: 2, role: "admin" })
        .expect(400);
      await admin
        .put("/api/capability/appointments/disciplines/10")
        .send({ employeeId: 2 })
        .expect(400);
      await admin
        .put("/api/capability/appointments/disciplines/10")
        .send({ employeeId: 2, expectedLeadEmployeeId: null })
        .expect(200);
      await admin
        .put("/api/capability/appointments/disciplines/10")
        .send({ employeeId: null, expectedLeadEmployeeId: null })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe("discipline_lead_conflict"));
      await admin
        .put("/api/capability/appointments/teams/10")
        .send({ employeeIds: [2] })
        .expect(404);
      await fixture.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=1');
      await admin
        .patch("/api/employees/2/security-role")
        .send({
          securityRole: "user",
          expected: { securityRole: "user", specialistAssignments: [] },
          mobilityCoordinator: { expected: [], selected: [1] },
        })
        .expect(200);
      expect((await lead.get("/api/capability/context")).body).toMatchObject({
        disciplineIds: [10],
        teamIds: [10],
        mobilityCoordinator: true,
      });
      expect((await admin.get("/api/capability/context")).body.canManageSettings).toBe(true);
      expect((await admin.get("/api/capability/appointments").expect(200)).body).toEqual({
        disciplineLeads: [{ disciplineId: 10, employeeId: 2 }],
        teamLeads: [{ teamId: 10, employeeId: 2 }],
        mobilityCoordinatorIds: [2],
        mobilityCoordinators: [
          { employeeId: 2, name: "Fixture Lead", appEnabled: true, departmentIds: [1] },
        ],
      });
      await admin
        .put("/api/capability/appointments/disciplines/10")
        .send({ employeeId: null, expectedLeadEmployeeId: 2 })
        .expect(204);
      await admin
        .put("/api/capability/appointments/teams/10")
        .send({ employeeIds: [] })
        .expect(404);
      await fixture.pool.query('UPDATE employees SET "lineManagerId"=NULL WHERE id=1');
      await admin
        .patch("/api/employees/2/security-role")
        .send({
          securityRole: "user",
          expected: { securityRole: "user", specialistAssignments: [] },
          mobilityCoordinator: { expected: [1], selected: [] },
        })
        .expect(200);
      expect((await lead.get("/api/capability/context")).body).toMatchObject({
        disciplineIds: [],
        teamIds: [],
        mobilityCoordinator: false,
      });
      await user
        .get("/api/capability/context?role=admin&employeeId=3")
        .set("X-Role", "admin")
        .expect(200)
        .expect(({ body }) => expect(body.employeeId).toBe(1));
    });

    it("returns safe capability error codes for malformed transport and storage failure", async () => {
      const admin = await agent("admin");
      await admin
        .post("/api/capability/scales")
        .set("Content-Type", "application/json")
        .send('{"levels":')
        .expect(400)
        .expect(({ body }) =>
          expect(body).toEqual({ error: "Invalid capability input", code: "invalid_input" })
        );
      await admin
        .get("/api/capability/frameworks/%E0%A4%A")
        .expect(400)
        .expect(({ body }) => expect(body.code).toBe("invalid_input"));
      const levels = [
        { rank: 1, label: "One" },
        { rank: 2, label: "Two" },
      ];
      await fixture.pool.query(
        "CREATE OR REPLACE FUNCTION fixture_fail_scale_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='private storage detail', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_fail_scale BEFORE INSERT ON capability_scale_versions FOR EACH ROW EXECUTE FUNCTION fixture_fail_scale_function()"
      );
      try {
        const response = await admin.post("/api/capability/scales").send({ levels }).expect(500);
        expect(response.body.code).toBe("capability_unavailable");
        expect(JSON.stringify(response.body)).not.toMatch(/private storage|SQL|query/);
      } finally {
        await fixture.pool.query("DROP TRIGGER fixture_fail_scale ON capability_scale_versions");
      }
    });

    it("refuses forged bearer claims", async () => {
      const privateApp = createApp({
        organisationStore: createOrganisationStore(fixture.database),
        databaseCheck: async () => true,
        employeeStore: createEmployeeStore(fixture.database),
      });
      await request(privateApp)
        .get("/api/capability/context")
        .set("Authorization", "Bearer admin.9999999999999.forged")
        .set("X-Role", "admin")
        .expect(401);
    });

    it("discovers every active scoped award including disabled subjects without inheriting private history", async () => {
      const appointments = createCapabilityAppointmentStore(fixture.database);
      await appointments.replaceDisciplineLead(10, 2, "admin");
      await fixture.pool.query(
        "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (102,'Inactive subject qualification',10)"
      );
      const definitions = createCapabilityFrameworkStore(fixture.database);
      const scale = await definitions.createScale(
        {
          levels: [
            { rank: 1, label: "One" },
            { rank: 2, label: "Two" },
          ],
        },
        "admin"
      );
      await definitions.publishScale(scale.id, { version: scale.version }, "admin");
      const criterion = await definitions.createCriterion(
        10,
        {
          code: "disabled_award",
          name: "Public criterion",
          description: "Public description",
          scaleVersionId: scale.id,
          anchors: [
            { rank: 1, text: "One" },
            { rank: 2, text: "Two" },
          ],
        },
        "lead"
      );
      const draft = await definitions.createFramework(
        102,
        { scaleVersionId: scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
        "lead"
      );
      const published = await definitions.publishFramework(
        draft.id,
        { version: draft.version },
        "lead"
      );
      await fixture.pool.query(
        'INSERT INTO competency_reviews (id,"employeeId","competencyId","frameworkVersionId","reviewerEmployeeId","approverEmployeeId",state,"decisionReason","createdByEmployeeId") VALUES (150,5,102,$1,1,6,\'approved\',\'PRIVATE_OLD_REASON\',5)',
        [published.id]
      );
      await fixture.pool.query(
        'INSERT INTO employee_competency_awards (id,"employeeId","competencyId","reviewId","awardedAt","awardedByEmployeeId","createdByEmployeeId") VALUES (150,5,102,150,CURRENT_TIMESTAMP,6,6)'
      );
      await fixture.pool.query('UPDATE employees SET "competencyId"=102 WHERE id=5');
      const lead = await agent("lead"),
        admin = await agent("admin"),
        user = await agent("user");
      expect(
        (await user.get("/api/capability/directory")).body.some((p: { id: number }) => p.id === 5)
      ).toBe(false);
      for (const client of [admin, user])
        await client.get("/api/capability/disciplines/10/awards").expect(404);
      const rows = (await lead.get("/api/capability/disciplines/10/awards").expect(200)).body;
      expect(rows.find((p: { id: number }) => p.id === 5).awards).toEqual([
        {
          id: 150,
          competencyId: 102,
          competencyName: "Inactive subject qualification",
          disciplineId: 10,
          disciplineName: "Fixture discipline",
          primary: true,
          version: 1,
        },
      ]);
      expect(JSON.stringify(rows)).not.toMatch(
        /PRIVATE_OLD_REASON|reviewId|assessment|securityRole|disabled|namecode|decision/
      );
      await lead.get("/api/capability/reviews/150").expect(404);
      await lead
        .post("/api/capability/awards/150/revoke")
        .send({ reason: "Explicit current lead revocation", replacementAwardId: null, version: 1 })
        .expect(200);
      expect(
        (await lead.get("/api/capability/disciplines/10/awards")).body.some(
          (p: { id: number }) => p.id === 5
        )
      ).toBe(false);
      await lead.get("/api/capability/reviews/150").expect(404);
    });

    it("projects only published catalogue summaries and active public awards", async () => {
      const appointments = createCapabilityAppointmentStore(fixture.database);
      await appointments.replaceDisciplineLead(10, 2, "admin");
      const store = createCapabilityFrameworkStore(fixture.database);
      const scaleDraft = await store.createScale(
        {
          levels: [
            { rank: 1, label: "One" },
            { rank: 2, label: "Two" },
          ],
        },
        "admin"
      );
      const scale = await store.publishScale(scaleDraft.id, { version: 1 }, "admin");
      const input = {
        code: "public_source",
        name: "Public expectations",
        description: "Published description",
        scaleVersionId: scale.id,
        anchors: [
          { rank: 1, text: "One" },
          { rank: 2, text: "Two" },
        ],
      };
      const criterion = await store.createCriterion(10, input, "lead");
      const selection = {
        scaleVersionId: scale.id,
        criteria: [{ criterionId: criterion.id, targetRank: 2 }],
      };
      const draft = await store.createFramework(101, selection, "lead");
      const published = await store.publishFramework(draft.id, { version: 1 }, "lead");
      await store.updateCriterion(
        criterion.id,
        { ...input, description: "DRAFT_SECRET", version: 1 },
        "lead"
      );
      const nextDraft = await store.createFramework(101, selection, "lead");
      await fixture.pool.query(
        'INSERT INTO competency_reviews (id,"employeeId","competencyId","frameworkVersionId",state,"createdByEmployeeId") VALUES (100,1,101,$1,\'approved\',1),(101,2,101,$2,\'approved\',2)',
        [published.id, published.id]
      );
      await fixture.pool.query(
        "INSERT INTO competency_assessments (\"reviewId\",phase,\"authorEmployeeId\",answers,\"createdByEmployeeId\") VALUES (100,'self',1,jsonb_build_array(jsonb_build_object('narrative','PRIVATE_ASSESSMENT_SECRET')),1)"
      );
      await fixture.pool.query(
        'INSERT INTO employee_competency_awards (id,"employeeId","competencyId","reviewId","awardedAt","awardedByEmployeeId","revokedAt","createdByEmployeeId") VALUES (100,1,101,100,CURRENT_TIMESTAMP,2,NULL,2),(101,2,101,101,CURRENT_TIMESTAMP,2,CURRENT_TIMESTAMP,2)'
      );
      await fixture.pool.query('UPDATE employees SET "competencyId"=101 WHERE id=1');
      const user = await agent("user");
      const catalogue = (await user.get("/api/capability/catalogue").expect(200)).body;
      expect(catalogue.competencies[0].framework).toEqual({
        id: published.id,
        revision: 1,
        scaleVersionId: scale.id,
        publishedAt: published.publishedAt,
      });
      await user.get(`/api/capability/frameworks/${nextDraft.id}`).expect(404);
      const directory = (await user.get("/api/capability/directory").expect(200)).body;
      expect(directory.find((row: { id: number }) => row.id === 1).awards).toEqual([
        {
          id: 100,
          competencyId: 101,
          competencyName: "Fixture qualification",
          disciplineId: 10,
          disciplineName: "Fixture discipline",
          primary: true,
          version: 1,
        },
      ]);
      const leadDirectory = (
        await (await agent("lead")).get("/api/capability/directory").expect(200)
      ).body;
      expect(leadDirectory.find((row: { id: number }) => row.id === 2).awards).toEqual([]);
      const context = (await user.get("/api/capability/context").expect(200)).body;
      expect(JSON.stringify({ context, catalogue, directory })).not.toMatch(
        /DRAFT_SECRET|PRIVATE_ASSESSMENT_SECRET|assessment|answers|securityRole|payBand|createdBy|decidedBy|reviewId|revocationReason/
      );
      await store.retireFramework(published.id, { version: published.version }, "lead");
      expect(
        (await user.get("/api/capability/catalogue")).body.competencies[0].framework
      ).toBeNull();
      expect(
        (await user.get("/api/capability/directory")).body.find(
          (row: { id: number }) => row.id === 1
        ).awards
      ).toHaveLength(1);
    });
  }
);
