import { createOrganisationStore } from "../../../db/organisation/organisation.js";
import type { RequestHandler } from "express";
import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import { createCapabilityPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";
import { employees } from "../../../db/schema.js";
import * as frameworks from "../../../db/capability/capabilityFrameworks.js";
import { createCapabilityAppointmentStore } from "../../../db/capability/capabilityAppointments.js";
import { createCapabilityCatalogueStore } from "../../../db/capability/capabilityCatalogue.js";
import { postgresPoolConfiguration } from "../../../db/poolConfiguration.js";
vi.mock("../../../db/index.js", () => ({ db: undefined }));
const explicitUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const levels = [
  { rank: 1, label: "With support" },
  { rank: 2, label: "Independently" },
];
describe.skipIf(!explicitUrl)("capability frameworks on PostgreSQL and authenticated HTTP", () => {
  let fixture: Awaited<ReturnType<typeof createCapabilityPostgresFixture>>;
  let store: ReturnType<typeof frameworks.createCapabilityFrameworkStore>;
  async function agent(username: string) {
    const authenticate: RequestHandler = (req, _res, next) =>
      req.logIn({ uid: username, authorizedByGroupSearch: true }, (error) =>
        next(error ?? undefined)
      );
    const employeeStore = createEmployeeStore(fixture.database);
    const app = createApp({
      organisationStore: createOrganisationStore(fixture.database),
      authenticate,
      employeeStore,
      databaseCheck: async () => true,
      capabilityFrameworkStore: store,
      capabilityAppointmentStore: createCapabilityAppointmentStore(fixture.database),
      capabilityCatalogueStore: createCapabilityCatalogueStore(fixture.database),
    });
    const client = request.agent(app);
    await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
    return client;
  }
  beforeAll(async () => {
    fixture = await createCapabilityPostgresFixture(explicitUrl!);
    await fixture.database
      .insert(employees)
      .values([
        {
          id: 1,
          firstName: "Fixture",
          lastName: "Admin",
          namecode: "admin",
          securityRole: "admin",
        },
        { id: 2, firstName: "Fixture", lastName: "Lead", namecode: "lead", securityRole: "user" },
        {
          id: 3,
          firstName: "Fixture",
          lastName: "Manager",
          namecode: "manager",
          securityRole: "manager",
        },
        {
          id: 4,
          firstName: "Fixture",
          lastName: "Admin2",
          namecode: "admin2",
          securityRole: "admin",
        },
      ])
      .returning();
    await fixture.pool.query(
      "INSERT INTO disciplines (id,name,\"leadEmployeeId\") VALUES (10,'Fixture discipline',2),(20,'Other discipline',NULL)"
    );
    await fixture.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (101,'Fixture qualification',10),(102,'Other qualification',20),(103,'Later qualification',10)"
    );
    store = frameworks.createCapabilityFrameworkStore(fixture.database);
  }, 30000);
  afterAll(async () => fixture?.cleanup());

  async function publishedScale() {
    const draft = await store.createScale({ levels }, "admin");
    return store.publishScale(draft.id, { version: draft.version }, "admin");
  }

  it("limits criterion authoring to the named discipline lead", async () => {
    const scale = await publishedScale();
    const lead = await agent("lead");
    const input = {
      code: "fixture_design",
      name: "Fixture design",
      description: "Explain decisions",
      scaleVersionId: scale.id,
      anchors: [
        { rank: 1, text: "Explains with support" },
        { rank: 2, text: "Explains independently" },
      ],
    };
    for (const username of ["manager", "admin"]) {
      const client = await agent(username);
      await client.post("/api/capability/disciplines/10/criteria").send(input).expect(404);
      await client.get("/api/capability/disciplines/10/criteria").expect(404);
    }
    await lead.post("/api/capability/disciplines/20/criteria").send(input).expect(404);
    const created = (
      await lead.post("/api/capability/disciplines/10/criteria").send(input).expect(201)
    ).body;
    expect(created).toMatchObject({
      ...input,
      disciplineId: 10,
      revision: 1,
      version: 1,
      archivedAt: null,
    });
    await lead.post("/api/capability/disciplines/10/criteria").send(input).expect(409);
    const rows = (await lead.get("/api/capability/disciplines/10/criteria").expect(200)).body;
    expect(rows).toContainEqual(created);
    expect(JSON.stringify(rows)).not.toMatch(/createdBy|securityRole|assessments/);
  });

  it("discovers every published scale without exposing administrator drafts", async () => {
    const first = await publishedScale();
    const second = await publishedScale();
    const secret = await store.createScale(
      {
        levels: [
          { rank: 1, label: "PRIVATE_DRAFT" },
          { rank: 2, label: "SECRET" },
        ],
      },
      "admin"
    );
    const user = await agent("manager");
    const result = await user.get("/api/capability/scales/published").expect(200);
    expect(result.body).toEqual(expect.arrayContaining([first, second]));
    expect(result.body.every((row: { state: string }) => row.state === "published")).toBe(true);
    expect(result.body.some((row: { id: number }) => row.id === secret.id)).toBe(false);
    expect(JSON.stringify(result.body)).not.toMatch(/PRIVATE_DRAFT|SECRET|createdBy|assessments/);
    await user.get("/api/capability/scales").expect(403);
  });

  it("lets an administrator publish a configurable proficiency scale", async () => {
    const initial = (await store.listScales("admin"))[0]?.revision ?? 0;
    const admin = await agent("admin");
    const manager = await agent("manager");
    await manager.post("/api/capability/scales").send({ levels }).expect(403);
    for (const invalid of [
      [],
      [levels[0]],
      [
        { rank: 2, label: "A" },
        { rank: 3, label: "B" },
      ],
      [
        { rank: 1, label: "A" },
        { rank: 2, label: "a" },
      ],
      [{ rank: 1, label: " " }, levels[1]],
      [...levels].reverse(),
    ]) {
      await admin.post("/api/capability/scales").send({ levels: invalid }).expect(400);
    }
    const draft = (await admin.post("/api/capability/scales").send({ levels }).expect(201)).body;
    expect(draft).toMatchObject({ state: "draft", version: 1, revision: initial + 1, levels });
    await manager.get("/api/capability/scales").expect(403);
    expect((await admin.get("/api/capability/scales").expect(200)).body).toContainEqual(draft);
    await admin.put(`/api/capability/scales/${draft.id}`).send({ levels }).expect(400);
    const updated = (
      await admin.put(`/api/capability/scales/${draft.id}`).send({ levels, version: 1 }).expect(200)
    ).body;
    await admin
      .post(`/api/capability/scales/${draft.id}/publish`)
      .send({ version: 1 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("stale_version"));
    const published = (
      await admin
        .post(`/api/capability/scales/${draft.id}/publish`)
        .send({ version: updated.version })
        .expect(200)
    ).body;
    expect(published).toMatchObject({ state: "published", levels, version: 3 });
    await admin.put(`/api/capability/scales/${draft.id}`).send({ levels, version: 3 }).expect(409);
    const results = await Promise.all([
      store.createScale({ levels }, "admin"),
      store.createScale({ levels }, "admin2"),
    ]);
    expect(results.map((row) => row.revision).sort()).toEqual([initial + 2, initial + 3]);
    await Promise.all(
      results.map((row, index) =>
        store.publishScale(row.id, { version: row.version }, index ? "admin2" : "admin")
      )
    );
    expect((await store.currentScale("lead"))?.revision).toBe(initial + 3);
    const { rows: rows } = await fixture.pool.query(
      "SELECT revision,state,levels FROM capability_scale_versions ORDER BY revision"
    );
    expect(rows).toHaveLength(initial + 3);
  });

  it("requires an anchor for every proficiency level", async () => {
    const scale = await publishedScale();
    const lead = await agent("lead");
    const input = {
      code: "complete_anchors",
      name: "Fixture anchors",
      description: "Definition",
      scaleVersionId: scale.id,
      anchors: [
        { rank: 1, text: "Supported" },
        { rank: 2, text: "Independent" },
      ],
    };
    for (const anchors of [
      [],
      [input.anchors[0]],
      [input.anchors[0], input.anchors[0]],
      [{ rank: 1, text: "" }, input.anchors[1]],
      [...input.anchors, { rank: 3, text: "Foreign" }],
    ]) {
      await lead
        .post("/api/capability/disciplines/10/criteria")
        .send({ ...input, anchors })
        .expect(400);
    }
    const created = (
      await lead.post("/api/capability/disciplines/10/criteria").send(input).expect(201)
    ).body;
    const changed = (
      await lead
        .put(`/api/capability/criteria/${created.id}`)
        .send({ ...input, description: "Changed meaning", version: 1 })
        .expect(200)
    ).body;
    expect(changed).toMatchObject({ revision: 2, version: 2 });
    await lead
      .put(`/api/capability/criteria/${created.id}`)
      .send({ ...input, version: 1 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("stale_version"));
    await lead
      .put(`/api/capability/criteria/${created.id}`)
      .send({ ...input, code: "reused", version: 2 })
      .expect(409);
    await lead
      .put(`/api/capability/criteria/${created.id}`)
      .send({ ...input, disciplineId: 20, version: 2 })
      .expect(400);
    await (
      await agent("admin")
    )
      .put(`/api/capability/criteria/${created.id}`)
      .send({ ...input, version: 2 })
      .expect(404);
    await lead.post(`/api/capability/criteria/${created.id}/archive`).send({}).expect(400);
    const archived = (
      await lead
        .post(`/api/capability/criteria/${created.id}/archive`)
        .send({ version: 2 })
        .expect(200)
    ).body;
    expect(archived).toMatchObject({ revision: 2, version: 3 });
    expect(archived.archivedAt).toBeTruthy();
    await lead
      .put(`/api/capability/criteria/${created.id}`)
      .send({ ...input, version: 3 })
      .expect(409);
    await lead.post("/api/capability/disciplines/10/criteria").send(input).expect(409);
  });

  it("builds a trusted framework snapshot from reusable criteria", async () => {
    const scale = await publishedScale();
    const lead = await agent("lead");
    const criterion = await store.createCriterion(
      10,
      {
        code: "trusted_source",
        name: "Trusted name",
        description: "Trusted definition",
        scaleVersionId: scale.id,
        anchors: [
          { rank: 1, text: "Trusted one" },
          { rank: 2, text: "Trusted two" },
        ],
      },
      "lead"
    );
    const input = {
      scaleVersionId: scale.id,
      criteria: [{ criterionId: criterion.id, targetRank: 2 }],
    };
    for (const criteria of [
      [],
      [input.criteria[0], input.criteria[0]],
      [{ criterionId: 999, targetRank: 2 }],
      [{ criterionId: criterion.id, targetRank: 3 }],
      [{ ...input.criteria[0], name: "Forged" }],
    ]) {
      await lead
        .post("/api/capability/competencies/101/frameworks")
        .send({ ...input, criteria })
        .expect(400);
    }
    await lead
      .post("/api/capability/competencies/101/frameworks")
      .send({ ...input, snapshot: { competencyName: "Forged" } })
      .expect(400);
    await (
      await agent("manager")
    )
      .post("/api/capability/competencies/101/frameworks")
      .send(input)
      .expect(404);
    await lead.post("/api/capability/competencies/102/frameworks").send(input).expect(404);
    const otherScale = await publishedScale();
    await lead
      .post("/api/capability/competencies/101/frameworks")
      .send({ ...input, scaleVersionId: otherScale.id })
      .expect(400);
    const created = (
      await lead.post("/api/capability/competencies/101/frameworks").send(input).expect(201)
    ).body;
    expect(created).toMatchObject({
      state: "draft",
      revision: 1,
      version: 1,
      snapshot: {
        competencyId: 101,
        competencyName: "Fixture qualification",
        disciplineId: 10,
        disciplineName: "Fixture discipline",
        scaleVersionId: scale.id,
        levels,
        criteria: [
          {
            criterionId: criterion.id,
            criterionRevision: 1,
            name: criterion.name,
            description: criterion.description,
            anchors: criterion.anchors,
            targetRank: 2,
          },
        ],
      },
    });
    await lead.get(`/api/capability/frameworks/${created.id}`).expect(200, created);
    expect(
      (await lead.get("/api/capability/competencies/101/frameworks").expect(200)).body
    ).toContainEqual(created);
    await (await agent("admin")).get("/api/capability/competencies/101/frameworks").expect(404);
    await (await agent("admin")).get(`/api/capability/frameworks/${created.id}`).expect(404);
    await lead.post("/api/capability/competencies/101/frameworks").send(input).expect(409);
    expect(
      (
        await Promise.allSettled([
          store.createFramework(103, input, "lead"),
          store.createFramework(103, input, "lead"),
        ])
      )
        .map((result) => result.status)
        .sort()
    ).toEqual(["fulfilled", "rejected"]);
  });

  it("does not mutate a published framework or a pinned review", async () => {
    await fixture.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (104,'Immutable fixture',10)"
    );
    const scale = await publishedScale();
    const lead = await agent("lead");
    const definition = {
      code: "immutable_source",
      name: "Original",
      description: "Original definition",
      scaleVersionId: scale.id,
      anchors: [
        { rank: 1, text: "One" },
        { rank: 2, text: "Two" },
      ],
    };
    const criterion = await store.createCriterion(10, definition, "lead");
    const input = {
      scaleVersionId: scale.id,
      criteria: [{ criterionId: criterion.id, targetRank: 2 }],
    };
    const draft = await store.createFramework(104, input, "lead");
    await store.updateCriterion(
      criterion.id,
      { ...definition, description: "Revised definition", version: 1 },
      "lead"
    );
    await lead
      .post(`/api/capability/frameworks/${draft.id}/publish`)
      .send({ version: 1 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe("source_changed"));
    const refreshed = (
      await lead
        .put(`/api/capability/frameworks/${draft.id}`)
        .send({ ...input, version: 1 })
        .expect(200)
    ).body;
    expect(refreshed.snapshot.criteria[0]).toMatchObject({
      criterionRevision: 2,
      description: "Revised definition",
    });
    const published = (
      await lead
        .post(`/api/capability/frameworks/${draft.id}/publish`)
        .send({ version: refreshed.version })
        .expect(200)
    ).body;
    await (
      await agent("admin")
    )
      .get(`/api/capability/frameworks/${draft.id}`)
      .expect(200, published);
    expect(published).not.toHaveProperty("createdBy");
    await fixture.pool.query(
      'INSERT INTO competency_reviews (id,"employeeId","competencyId","frameworkVersionId","createdByEmployeeId") VALUES (500,3,104,$1,3)',
      [draft.id]
    );
    const { rows: reviews } = await fixture.pool.query(
      "SELECT * FROM competency_reviews WHERE id=500"
    );
    await lead
      .put(`/api/capability/frameworks/${draft.id}`)
      .send({ ...input, version: published.version })
      .expect(409);
    await lead
      .post(`/api/capability/frameworks/${draft.id}/publish`)
      .send({ version: published.version })
      .expect(409);
    const next = await store.createFramework(
      104,
      { ...input, criteria: [{ criterionId: criterion.id, targetRank: 1 }] },
      "lead"
    );
    expect(next.revision).toBe(2);
    const outcomes = await Promise.allSettled([
      store.publishFramework(next.id, { version: 1 }, "lead"),
      store.publishFramework(next.id, { version: 1 }, "lead"),
    ]);
    expect(outcomes.map((row) => row.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await store.latestFramework(104, "manager"))?.id).toBe(next.id);
    await lead.get(`/api/capability/frameworks/${draft.id}`).expect(200, published);
    const { rows: after } = await fixture.pool.query(
      "SELECT * FROM competency_reviews WHERE id=500"
    );
    expect(after).toEqual(reviews);
    const current = await store.getFramework(next.id, "lead");
    await lead
      .post(`/api/capability/frameworks/${next.id}/retire`)
      .send({ version: current.version })
      .expect(200);
    expect(await store.latestFramework(104, "manager")).toBeNull();
    expect((await store.getFramework(next.id, "manager")).snapshot).toEqual(next.snapshot);
  });

  it("serialises first scale revisions across independent PostgreSQL pools with an advisory lock", async () => {
    const isolated = await createCapabilityPostgresFixture(explicitUrl!);
    const workerPools = Array.from(
      { length: 2 },
      () =>
        new Pool(
          postgresPoolConfiguration({
            DATABASE_URL: isolated.connectionString,
            DATABASE_CONNECTION_LIMIT: "1",
          })
        )
    );
    const blocker = await isolated.pool.connect();
    const pending: Array<ReturnType<typeof store.createScale>> = [];
    try {
      await isolated.database
        .insert(employees)
        .values([
          { firstName: "First", lastName: "Admin", namecode: "first", securityRole: "admin" },
          { firstName: "Second", lastName: "Admin", namecode: "second", securityRole: "admin" },
        ])
        .returning();
      // A non-RC deployment default must not make revision allocation reuse a
      // pre-wait snapshot. Each writer has its own single-connection pool.
      const workerPids = await Promise.all(
        workerPools.map(async (pool) => {
          await pool.query("SET default_transaction_isolation TO 'REPEATABLE READ'");
          return (await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
        })
      );
      const blockerPid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]!.pid;
      expect(new Set([...workerPids, blockerPid]).size).toBe(3);
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock(730031, 1)");
      async function waitForWriters(count: number) {
        let rows: Array<{ pid: number; blockerPids: number[]; waitEvent: string; mode: string }> =
          [];
        for (let attempt = 0; attempt < 150; attempt++) {
          ({ rows } = await isolated.pool.query<(typeof rows)[number]>(
            `
            SELECT waiting.pid, pg_blocking_pids(waiting.pid) AS "blockerPids",
                   waiting.wait_event AS "waitEvent", lock.mode
            FROM pg_locks lock JOIN pg_stat_activity waiting ON waiting.pid=lock.pid
            WHERE waiting.datname=$1 AND lock.database=(SELECT oid FROM pg_database WHERE datname=$1)
              AND lock.locktype='advisory' AND lock.classid=730031 AND lock.objid=1 AND lock.objsubid=2
              AND NOT lock.granted AND waiting.wait_event_type='Lock' AND waiting.pid=ANY($2::int[])
            ORDER BY waiting.pid`,
            [isolated.schemaName, workerPids]
          ));
          if (rows.length === count) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return rows;
      }
      const stores = workerPools.map((pool) =>
        frameworks.createCapabilityFrameworkStore(isolated.snapshotDatabase(pool))
      );
      pending.push(stores[0]!.createScale({ levels }, "first"));
      void pending[0]!.catch(() => undefined);
      expect(await waitForWriters(1)).toEqual([
        {
          pid: workerPids[0],
          blockerPids: [blockerPid],
          waitEvent: "advisory",
          mode: "ExclusiveLock",
        },
      ]);
      pending.push(stores[1]!.createScale({ levels }, "second"));
      void pending[1]!.catch(() => undefined);
      const waiters = await waitForWriters(2);
      expect(waiters.map((row) => row.pid)).toEqual([...workerPids].sort((a, b) => a - b));
      for (const row of waiters) {
        expect(row).toMatchObject({ waitEvent: "advisory", mode: "ExclusiveLock" });
        expect(row.blockerPids).toContain(blockerPid);
        expect(row.blockerPids.every((pid) => [blockerPid, workerPids[0]].includes(pid))).toBe(
          true
        );
      }
      expect((await isolated.pool.query("SELECT * FROM capability_scale_versions")).rows).toEqual(
        []
      );
      expect((await isolated.pool.query("SELECT * FROM audit_events")).rows).toEqual([]);
      await blocker.query("COMMIT");
      const results = await Promise.all(pending);
      expect(results.map((row) => ({ revision: row.revision, version: row.version }))).toEqual([
        { revision: 1, version: 1 },
        { revision: 2, version: 1 },
      ]);
      const { rows: persisted } = await isolated.pool.query(
        "SELECT id,revision,version FROM capability_scale_versions ORDER BY revision"
      );
      expect(persisted).toEqual(
        results.map(({ id, revision, version }) => ({ id, revision, version }))
      );
      const { rows: audits } = await isolated.pool.query(
        'SELECT "entityId","changedBy",action,details FROM audit_events WHERE "entityType"=\'capability_scale\' ORDER BY id'
      );
      expect(audits).toEqual(
        results.map((row, index) => ({
          entityId: row.id,
          changedBy: index ? "second" : "first",
          action: "created",
          details: { revision: index + 1 },
        }))
      );
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(pending);
      try {
        await Promise.all(workerPools.map((pool) => pool.end()));
      } finally {
        await isolated.cleanup();
      }
    }
  }, 30000);

  it("rolls back framework publication and scale creation when metadata audit fails", async () => {
    await fixture.pool.query(
      "INSERT INTO competencies (id,name,\"disciplineId\") VALUES (105,'Rollback fixture',10)"
    );
    const scale = await publishedScale();
    const criterion = await store.createCriterion(
      10,
      {
        code: "rollback_source",
        name: "Rollback",
        description: "Definition",
        scaleVersionId: scale.id,
        anchors: [
          { rank: 1, text: "One" },
          { rank: 2, text: "Two" },
        ],
      },
      "lead"
    );
    const draft = await store.createFramework(
      105,
      { scaleVersionId: scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
      "lead"
    );
    const scaleDraft = await store.createScale({ levels }, "admin");
    const { rows: scales } = await fixture.pool.query(
      "SELECT * FROM capability_scale_versions ORDER BY id"
    );
    const { rows: frameworkRows } = await fixture.pool.query(
      "SELECT * FROM competency_framework_versions ORDER BY id"
    );
    const { rows: audits } = await fixture.pool.query("SELECT * FROM audit_events ORDER BY id");
    await fixture.pool.query(
      "CREATE OR REPLACE FUNCTION fixture_fail_framework_audit_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN IF NEW.\"entityType\" IN ('capability_framework','capability_scale') THEN RAISE EXCEPTION USING MESSAGE='fixture audit failure', ERRCODE='P0001'; END IF; RETURN NEW; END $fixture$; CREATE TRIGGER fixture_fail_framework_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fixture_fail_framework_audit_function()"
    );
    try {
      const auditFailure = { cause: { code: "P0001", message: "fixture audit failure" } };
      await expect(store.publishFramework(draft.id, { version: 1 }, "lead")).rejects.toMatchObject(
        auditFailure
      );
      await expect(
        store.updateFramework(
          draft.id,
          {
            scaleVersionId: scale.id,
            criteria: [{ criterionId: criterion.id, targetRank: 1 }],
            version: 1,
          },
          "lead"
        )
      ).rejects.toMatchObject(auditFailure);
      expect(await store.getFramework(draft.id, "lead")).toEqual(draft);
      await expect(
        store.updateScale(scaleDraft.id, { levels, version: 1 }, "admin")
      ).rejects.toMatchObject(auditFailure);
      await expect(store.createScale({ levels }, "admin")).rejects.toMatchObject(auditFailure);
      const { rows: afterScales } = await fixture.pool.query(
        "SELECT * FROM capability_scale_versions ORDER BY id"
      );
      expect(afterScales).toEqual(scales);
      const { rows: afterFrameworks } = await fixture.pool.query(
        "SELECT * FROM competency_framework_versions ORDER BY id"
      );
      expect(afterFrameworks).toEqual(frameworkRows);
      const { rows: afterAudits } = await fixture.pool.query(
        "SELECT * FROM audit_events ORDER BY id"
      );
      expect(afterAudits).toEqual(audits);
    } finally {
      await fixture.pool.query("DROP TRIGGER fixture_fail_framework_audit ON audit_events");
    }
  });
});
