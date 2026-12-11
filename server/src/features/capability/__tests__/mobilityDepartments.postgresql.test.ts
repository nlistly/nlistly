import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { createCapabilityHomeReader } from "../../../db/capability/capabilityHomeActions.js";

vi.mock("../../../db/index.js", () => ({ db: undefined }));
const url = process.env.POSTGRES_TEST_DATABASE_URL;
const interests = "/api/capability/mobility/interests";

describe.skipIf(!url)("mobility coordinator department scope", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  beforeAll(async () => {
    f = await createReviewFixture(url!);
  }, 30000);
  afterAll(async () => f?.cleanup());

  it("scopes private reads, decisions and Home counts to the submitter’s current exact department", async () => {
    await f.pool.query(`INSERT INTO org_units (id, name, "parentId") VALUES
      (20, 'Design', 1), (21, 'Design operations', 20), (30, 'Delivery', 1)`);
    await f.pool.query(`UPDATE employees SET "orgUnitId" = CASE id
      WHEN 1 THEN 20 WHEN 2 THEN 21 ELSE 30 END WHERE id IN (1, 2, 5)`);
    const target = await f.target();
    await f.pool.query("INSERT INTO pay_bands (id,name) VALUES (10,'Fixture band')");
    await f.pool.query(
      "INSERT INTO roles (id,name,title,\"payBandId\",\"competencyId\") VALUES (10,'Role','Title',10,$1)",
      [target.competencyId]
    );
    const admin = await f.agent("admin");
    const lead = await f.agent("lead");
    const subject = await f.agent("subject");
    const reviewer = await f.agent("reviewer");
    const replacement = await f.agent("replacement");
    const home = createCapabilityHomeReader(f.database);
    const appoint = (expected: number[], selected: number[]) =>
      admin.patch("/api/employees/3/security-role").send({
        securityRole: "user",
        expected: { securityRole: "user", specialistAssignments: [] },
        mobilityCoordinator: { expected, selected },
      });
    const a = (
      await subject.post(interests).send({ roleId: 10, message: "Design plan" }).expect(201)
    ).body;
    const b = (
      await reviewer
        .post(interests)
        .send({ roleId: 10, message: "Private child department plan" })
        .expect(201)
    ).body;
    const c = (
      await replacement.post(interests).send({ roleId: 10, message: "Delivery plan" }).expect(201)
    ).body;
    const visibleIds = async () =>
      (await lead.get(interests).query({ scope: "inbox" }).expect(200)).body.map(
        (row: { id: number }) => row.id
      );
    await appoint([], [30, 20]).expect(200);
    expect(await visibleIds()).toEqual([c.id, a.id]);
    expect((await home(3, new Date())).interests).toBe(2);
    for (const command of ["acknowledge", "close"])
      await lead
        .post(`${interests}/${b.id}/${command}`)
        .send({ version: b.version, note: "Outside scope" })
        .expect(404);
    expect((await reviewer.get(interests).expect(200)).body[0]).toMatchObject({
      id: b.id,
      state: "submitted",
      version: b.version,
    });
    await lead
      .post(`${interests}/${c.id}/acknowledge`)
      .send({ version: c.version, note: "In scope" })
      .expect(200);
    expect((await home(3, new Date())).interests).toBe(1);
    await appoint([20, 30], [20]).expect(200);
    await appoint([20, 30], [21]).expect(409);
    expect(await visibleIds()).toEqual([a.id]);
    await lead
      .post(`${interests}/${c.id}/close`)
      .send({ version: c.version + 1, note: "Revoked" })
      .expect(404);

    // Transfer the subject while a coordinator command is waiting for the employee lock.
    const transfer = await f.pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await transfer.query("BEGIN");
      await transfer.query('UPDATE employees SET "orgUnitId"=21 WHERE id=1');
      pending = lead
        .post(`${interests}/${a.id}/close`)
        .send({ version: a.version, note: "Transferred" })
        .expect(404)
        .then(() => undefined);
      const pid = (await transfer.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      await expect
        .poll(
          async () =>
            (
              await f.pool.query(
                "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
                [pid]
              )
            ).rows[0].waiting
        )
        .toBe(true);
      await transfer.query("COMMIT");
      await pending;
    } finally {
      await transfer.query("ROLLBACK");
      transfer.release();
      await pending;
    }
    expect(await visibleIds()).toEqual([]);
    expect((await home(3, new Date())).interests).toBe(0);
    expect((await subject.get(interests).expect(200)).body[0]).toMatchObject({
      id: a.id,
      state: "submitted",
    });
    await subject.post(`${interests}/${a.id}/withdraw`).send({ version: a.version }).expect(200);
    await appoint([20], []).expect(200);
    await lead.get(interests).query({ scope: "inbox" }).expect(404);
  });
});
