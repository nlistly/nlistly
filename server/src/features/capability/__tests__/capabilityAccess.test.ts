import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createDataTransferStore } from "../../../db/transfer/dataTransfer.js";
import { binaryParser, verifiedZipEntries } from "../../../__tests__/fixtures/csvZip.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
import { hasPermission, roleOrder } from "@nlistly/shared";
import * as access from "../capabilityAccess.js";

const employee = { id: 1, username: "alice", securityRole: "user" as const, disabled: false };

describe("capability record access", () => {
  it("requires an app-enabled employee for capability access", async () => {
    for (const role of roleOrder) expect(hasPermission(role, "view:capability")).toBe(true);
    expect(hasPermission(null, "view:capability")).toBe(false);
    await expect(access.resolveCapabilityActor("alice", async () => employee)).resolves.toEqual({
      employeeId: 1,
      username: "alice",
      securityRole: "user",
    });
    await expect(access.resolveCapabilityActor(null, async () => employee)).rejects.toMatchObject({
      status: 401,
    });
    for (const invalid of [
      undefined,
      { ...employee, disabled: true },
      { ...employee, securityRole: null },
    ]) {
      await expect(
        access.resolveCapabilityActor("alice", async () => invalid)
      ).rejects.toMatchObject({ status: 403, code: "capability_access_denied" });
    }
    await expect(
      access.resolveCapabilityActor("alice", async () => {
        throw new Error("private database failure");
      })
    ).rejects.toMatchObject({ status: 403, message: "Capability access denied" });
  });

  it("matches directory account names case-insensitively without changing the authenticated spelling", async () => {
    const lead = { ...employee, username: "SwHOD", securityRole: "manager" as const };
    const lookup = vi.fn(async () => lead);
    await expect(access.resolveCapabilityActor("SwHoD", lookup)).resolves.toEqual({
      employeeId: employee.id,
      username: "SwHoD",
      securityRole: "manager",
    });
    expect(lookup).toHaveBeenCalledWith("SwHoD");
    for (const invalid of [
      { ...lead, disabled: true },
      { ...lead, securityRole: null },
      { ...lead, username: null },
      { ...lead, username: "unrelated" },
      { ...lead, username: " SwHOD" },
      { ...lead, username: "SwHOD " },
      { ...lead, username: "SwHÓD" },
    ]) {
      await expect(
        access.resolveCapabilityActor("SwHoD", async () => invalid)
      ).rejects.toMatchObject({ status: 403, code: "capability_access_denied" });
    }
  });

  it("does not grant private reviews through settings or manager authority", () => {
    const review = {
      id: 10,
      employeeId: 1,
      reviewerEmployeeId: 2,
      approverEmployeeId: 3,
      competencyId: 100,
      frameworkVersionId: 200,
      state: "self_submitted" as const,
      version: 1,
      accidentalPrivateField: "NEVER RETURN THIS",
    };
    const draft = {
      id: 20,
      reviewId: 10,
      phase: "reviewer" as const,
      authorEmployeeId: 2,
      version: 1,
      answers: [
        {
          criterionId: 500,
          rank: 1,
          narrative: "PRIVATE DRAFT",
          links: ["https://private.example"],
        },
      ],
      submittedAt: null,
      supersededAt: null,
      internalAudit: "NEVER RETURN THIS",
    };
    for (const securityRole of ["manager", "admin"] as const) {
      expect(() =>
        access.projectCapabilityReview(
          { employeeId: 99, username: "outsider", securityRole },
          review,
          [draft]
        )
      ).toThrowError(expect.objectContaining({ status: 404, code: "not_found" }));
    }
    const subject = { employeeId: 1, username: "alice", securityRole: "user" as const };
    const projected = access.projectCapabilityReview(subject, review, [draft]);
    expect(projected.assessments).toEqual([]);
    expect(JSON.stringify(projected)).not.toMatch(/PRIVATE|NEVER|private.example/);
    const author = access.projectCapabilityReview({ ...subject, employeeId: 2 }, review, [draft]);
    expect(author.assessments[0]?.answers).toEqual(draft.answers);
    expect(JSON.stringify(author)).not.toContain("NEVER");
    const submitted = { ...draft, submittedAt: new Date("2026-11-01T00:00:00Z") };
    expect(
      access.projectCapabilityReview(subject, review, [submitted]).assessments[0]?.submittedAt
    ).toBe("2026-11-01T00:00:00.000Z");
    expect(
      access.projectCapabilityReview(subject, review, [{ ...submitted, supersededAt: new Date() }])
        .assessments
    ).toEqual([]);
    for (const state of ["approved", "rejected", "withdrawn"] as const) {
      const terminal = { ...review, state };
      expect(
        access.projectCapabilityReview(subject, terminal, [submitted]).assessments
      ).toHaveLength(1);
      expect(() =>
        access.projectCapabilityReview({ ...subject, employeeId: 4 }, terminal, [submitted])
      ).toThrowError(expect.objectContaining({ status: 404 }));
    }
    expect(() =>
      access.projectCapabilityReview(
        { ...subject, employeeId: 2 },
        { ...review, reviewerEmployeeId: 4 },
        [submitted]
      )
    ).toThrowError(expect.objectContaining({ status: 404 }));
  });
});

const fixtureUrl = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!fixtureUrl)(
  "consolidated current-database role and privacy release matrix",
  () => {
    let f: Awaited<ReturnType<typeof createReviewFixture>>;
    beforeAll(async () => {
      f = await createReviewFixture(fixtureUrl!);
      await f.pool.query(
        "INSERT INTO employees (id,\"firstName\",\"lastName\",namecode,\"securityRole\") VALUES (9,'Synthetic','Unrelated','unrelated','user'),(10,'Synthetic','Team lead','teamlead','user'),(11,'Synthetic','Coordinator','coordinator','user'),(12,'Synthetic','Recruiter','recruiter','recruiter'),(13,'Synthetic','Invalid role','invalid','not-a-role')"
      );
      await f.pool.query("INSERT INTO teams (id,name) VALUES (10,'Line-managed team')");
      await f.pool.query('UPDATE employees SET "teamId"=10 WHERE id=1');
      await f.pool.query(
        'INSERT INTO employees (id,"firstName","lastName","teamId","lineManagerId") VALUES (15,\'Synthetic\',\'Direct report\',10,10)'
      );
      await f.appointments.replaceMobilityCoordinators(
        [{ employeeId: 11, departmentIds: [1] }],
        "admin"
      );
    }, 30000);
    afterAll(async () => f?.cleanup());

    it("reconciles participant reads drafts appointments public facts and administrator custody for every named actor", async () => {
      const framework = await f.target();
      const subject = await f.agent("subject"),
        reviewer = await f.agent("reviewer");
      let review = (
        await subject
          .post("/api/capability/reviews")
          .send({ competencyId: framework.competencyId })
          .expect(201)
      ).body;
      const path = `/api/capability/reviews/${review.id}`;
      review = (
        await subject
          .put(`${path}/self`)
          .send({ version: review.version, answers: f.answers(1, "SUBMITTED_SELF_SENTINEL") })
          .expect(200)
      ).body;
      review = (
        await subject.post(`${path}/self/submit`).send({ version: review.version }).expect(200)
      ).body;
      review = (
        await reviewer
          .put(`${path}/reviewer`)
          .send({ version: review.version, answers: f.answers(1, "AUTHOR_ONLY_DRAFT_SENTINEL") })
          .expect(200)
      ).body;
      await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (10,'Synthetic')");
      await f.pool.query(
        "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (10,'Synthetic','Synthetic',10,$1)",
        [framework.competencyId]
      );
      await subject
        .post("/api/capability/mobility/interests")
        .send({ roleId: 10, message: "PRIVATE_INTEREST_SENTINEL" })
        .expect(201);
      const actors = [
        { name: "subject", participant: true, draft: false },
        { name: "reviewer", participant: true, draft: true },
        { name: "lead", participant: true, draft: false },
        { name: "unrelated", participant: false, draft: false },
        { name: "manager", participant: false, draft: false },
        { name: "teamlead", participant: false, draft: false },
        { name: "coordinator", participant: false, draft: false },
        { name: "admin", participant: false, draft: false },
        { name: "recruiter", participant: false, draft: false },
      ];
      const verified: string[] = [];
      for (const actor of actors) {
        const client = await f.agent(actor.name);
        const privateRead = await client
          .get(`${path}?employeeId=1&role=admin`)
          .set("X-Role", "admin")
          .expect(actor.participant ? 200 : 404);
        const json = JSON.stringify(privateRead.body);
        expect(json.includes("SUBMITTED_SELF_SENTINEL")).toBe(actor.participant);
        expect(json.includes("AUTHOR_ONLY_DRAFT_SENTINEL")).toBe(actor.draft);
        for (const publicPath of ["/catalogue", "/directory", `/frameworks/${framework.id}`]) {
          const response = await client.get(`/api/capability${publicPath}`).expect(200);
          expect(JSON.stringify(response.body)).not.toMatch(
            /SENTINEL|answers|assessments|securityRole/
          );
        }
        const queue = await client.get("/api/capability/reviews").expect(200);
        expect(JSON.stringify(queue.body)).not.toMatch(/SENTINEL|answers|assessments/);
        const teams = await client.get("/api/capability/teams").expect(200);
        expect(teams.body).toEqual(
          ["reviewer", "teamlead", "admin"].includes(actor.name)
            ? [{ id: 10, name: "Line-managed team" }]
            : []
        );
        const team = await client
          .get("/api/capability/teams/10")
          .expect(["reviewer", "teamlead", "admin"].includes(actor.name) ? 200 : 404);
        expect(JSON.stringify(team.body)).not.toMatch(/SENTINEL|narrative|assessmentId/);
        const inbox = await client
          .get("/api/capability/mobility/interests?scope=inbox")
          .expect(actor.name === "coordinator" ? 200 : 404);
        expect(JSON.stringify(inbox.body).includes("PRIVATE_INTEREST_SENTINEL")).toBe(
          actor.name === "coordinator"
        );
        const own = await client.get("/api/capability/mobility/interests").expect(200);
        expect(JSON.stringify(own.body).includes("PRIVATE_INTEREST_SENTINEL")).toBe(
          actor.name === "subject"
        );
        const config = await client
          .get("/api/capability/appointments")
          .expect(actor.name === "admin" ? 200 : 403);
        expect(JSON.stringify(config.body)).not.toMatch(/SENTINEL|answers|assessments/);
        await client
          .put(`${path}/reviewer`)
          .send({ version: review.version, employeeId: 2, role: "admin", answers: f.answers() })
          .expect(400);
        const attempted = await client
          .put(`${path}/reviewer`)
          .send({ version: review.version, answers: f.answers(1, "AUTHOR_ONLY_DRAFT_SENTINEL") })
          .expect(actor.name === "reviewer" ? 200 : 404);
        if (actor.name === "reviewer") review = attempted.body;
        verified.push(actor.name);
      }
      expect(verified.sort()).toEqual(
        [
          "subject",
          "reviewer",
          "lead",
          "unrelated",
          "manager",
          "teamlead",
          "coordinator",
          "admin",
          "recruiter",
        ].sort()
      );
      const custodian = request.agent(
        f.app("admin", undefined, { dataTransferStore: createDataTransferStore(f.database) })
      );
      await custodian
        .post("/api/auth/login")
        .send({ username: "admin", password: "fixture" })
        .expect(200);
      const backup = await custodian
        .get("/api/data-transfer/export")
        .buffer()
        .parse(binaryParser)
        .expect(200);
      expect(verifiedZipEntries(backup.body as Buffer).get("competency_assessments.csv")).toContain(
        "AUTHOR_ONLY_DRAFT_SENTINEL"
      );
      await custodian.get(path).expect(404);
      for (const username of ["roleless", "invalid", "disabled"]) {
        const client = await f.agent(username);
        for (const suffix of [
          "/context",
          "/catalogue",
          "/directory",
          `/reviews/${review.id}`,
          "/teams",
          "/mobility/interests?scope=inbox",
        ])
          await client.get(`/api/capability${suffix}`).expect(403);
      }
      await f.pool.query("UPDATE employees SET disabled=TRUE WHERE id=2");
      try {
        await reviewer.get(path).expect(403);
        await reviewer
          .put(`${path}/reviewer`)
          .send({ version: review.version, answers: f.answers() })
          .expect(403);
      } finally {
        await f.pool.query("UPDATE employees SET disabled=FALSE WHERE id=2");
      }
      await f.pool.query('UPDATE employees SET "lineManagerId"=NULL WHERE id=15');
      await (await f.agent("teamlead")).get("/api/capability/teams/10").expect(404);
      await f.appointments.replaceMobilityCoordinators([], "admin");
      await (
        await f.agent("coordinator")
      )
        .get("/api/capability/mobility/interests?scope=inbox")
        .expect(404);
    }, 30000);

    it("keeps mixed-case directory sessions on the same employee and discipline authority through HTTP and locked writes", async () => {
      const framework = await f.target();
      await f.pool.query("UPDATE employees SET namecode='SwHOD' WHERE id=3");
      try {
        const lead = await f.agent("SwHoD");
        const me = (await lead.get("/api/auth/me").expect(200)).body;
        expect(me).toMatchObject({ username: "SwHoD", employeeId: 3, role: "user" });
        expect((await lead.get("/api/capability/context").expect(200)).body).toMatchObject({
          employeeId: 3,
          disciplineIds: [10],
          canManageSettings: false,
        });
        await lead
          .get(`/api/capability/competencies/${framework.competencyId}/frameworks`)
          .expect(200);
        const created = (
          await lead
            .post("/api/capability/disciplines/10/criteria")
            .send({
              code: "mixed-case",
              name: "Mixed-case authoring",
              description: "Synthetic case-match regression",
              scaleVersionId: f.scale.id,
              anchors: [
                { rank: 1, text: "Supported example" },
                { rank: 2, text: "Independent example" },
              ],
            })
            .expect(201)
        ).body;
        const { rows: persisted } = await f.pool.query(
          'SELECT id FROM capability_criteria WHERE id=$1 AND "disciplineId"=10',
          [created.id]
        );
        expect(persisted).toEqual([{ id: created.id }]);
        await lead.get("/api/capability/disciplines/20/criteria").expect(404);
        await lead.get("/api/capability/appointments").expect(403);
        for (const username of ["DISABLED", "ROLELESS"]) {
          await (await f.agent(username)).get("/api/capability/context").expect(403);
        }
      } finally {
        await f.pool.query("UPDATE employees SET namecode='lead' WHERE id=3");
      }
    });
  }
);
