import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCapabilityPostgresFixture } from "../../../__tests__/fixtures/recruitmentPostgres.js";

const url = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!url)("skills catalogue forward schema on owned PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createCapabilityPostgresFixture>>;
  beforeAll(async () => {
    fixture = await createCapabilityPostgresFixture(url!);
    await fixture.pool.query(
      `INSERT INTO employees (id,"firstName","lastName",namecode,"securityRole") VALUES
        (91,'Synthetic','Owner','skills-owner','user'), (92,'Other','Owner','skills-other','user')`
    );
  }, 30000);
  afterAll(async () => fixture?.cleanup());

  it("installs the four retained catalogue/profile/request tables and nullable action target", async () => {
    const names = [
      "capability_skill_categories",
      "capability_skill_items",
      "capability_employee_skills",
      "capability_skill_requests",
    ];
    const result = await fixture.pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename = ANY($1::text[]) ORDER BY tablename",
      [names]
    );
    expect(result.rows.map((row) => row.tablename)).toEqual([...names].sort());
    const column = await fixture.pool.query(
      "SELECT is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='capability_development_actions' AND column_name='skillItemId'"
    );
    expect(column.rows).toEqual([{ is_nullable: "YES", column_default: null }]);
    expect(
      (
        await fixture.pool.query(
          "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND table_name = ANY($1::text[]) AND column_name='kind'",
          [names]
        )
      ).rows
    ).toEqual([]);
  });

  it("enforces global catalogue identity, per-employee relationships and private action context", async () => {
    const category = (
      await fixture.pool.query(
        `INSERT INTO capability_skill_categories (name,"createdByEmployeeId") VALUES ('Engineering',91) RETURNING id`
      )
    ).rows[0].id;
    await expect(
      fixture.pool.query(
        `INSERT INTO capability_skill_categories (name,"createdByEmployeeId") VALUES ('enginéering',91)`
      )
    ).rejects.toMatchObject({ code: "23505" });
    const item = (
      await fixture.pool.query(
        `INSERT INTO capability_skill_items ("categoryId",name,description,"createdByEmployeeId") VALUES ($1,'TypeScript','Typed development',91) RETURNING id`,
        [category]
      )
    ).rows[0].id;
    const otherCategory = (
      await fixture.pool.query(
        `INSERT INTO capability_skill_categories (name,"createdByEmployeeId") VALUES ('Programming languages',91) RETURNING id`
      )
    ).rows[0].id;
    await expect(
      fixture.pool.query(
        `INSERT INTO capability_skill_items ("categoryId",name,description,"createdByEmployeeId") VALUES ($1,'týpescript','Duplicate across categories',91)`,
        [otherCategory]
      )
    ).rejects.toMatchObject({ code: "23505", constraint: "capability_skill_items_name_unique" });
    const association = (
      await fixture.pool.query(
        'INSERT INTO capability_employee_skills ("employeeId","itemId") VALUES (91,$1) RETURNING id,relationship',
        [item]
      )
    ).rows[0];
    expect(association.relationship).toBe("skill");
    await fixture.pool.query(
      `INSERT INTO capability_employee_skills ("employeeId","itemId",relationship) VALUES (92,$1,'interest')`,
      [item]
    );
    await expect(
      fixture.pool.query(
        `INSERT INTO capability_employee_skills ("employeeId","itemId",relationship) VALUES (91,$1,'interest')`,
        [item]
      )
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      fixture.pool.query(
        `UPDATE capability_employee_skills SET relationship='language' WHERE id=$1`,
        [association.id]
      )
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "capability_employee_skills_relationship",
    });
    await expect(
      fixture.pool.query(
        'INSERT INTO capability_employee_skills ("employeeId","itemId") VALUES (999,$1)',
        [item]
      )
    ).rejects.toMatchObject({ code: "23503" });
    await fixture.pool.query("DELETE FROM capability_employee_skills WHERE id=$1", [
      association.id,
    ]);
    const readded = (
      await fixture.pool.query(
        `INSERT INTO capability_employee_skills ("employeeId","itemId",relationship) VALUES (91,$1,'interest') RETURNING id`,
        [item]
      )
    ).rows[0];
    expect(readded.id).not.toBe(association.id);
    expect(
      (
        await fixture.pool.query("DELETE FROM capability_employee_skills WHERE id=$1", [
          association.id,
        ])
      ).rowCount
    ).toBe(0);
    await fixture.pool.query(
      `INSERT INTO capability_development_actions ("employeeId","proposedByEmployeeId",title,description,"createdByEmployeeId","skillItemId") VALUES (91,91,'Learn TypeScript','Private development',91,$1)`,
      [item]
    );
    await expect(
      fixture.pool.query(
        `INSERT INTO capability_development_actions ("employeeId","proposedByEmployeeId",title,description,"createdByEmployeeId","skillItemId","reviewId") VALUES (91,91,'Mixed context','Invalid',91,$1,999)`,
        [item]
      )
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "capability_development_actions_skill_context",
    });
    await expect(
      fixture.pool.query("DELETE FROM capability_skill_items WHERE id=$1", [item])
    ).rejects.toMatchObject({ code: "23001" });
    await expect(
      fixture.pool.query("DELETE FROM capability_skill_categories WHERE id=$1", [category])
    ).rejects.toMatchObject({ code: "23001" });
  });

  it("retains decisions and superseded requests only with distinct same-owner request references", async () => {
    const pending = async (owner: number, name: string) =>
      (
        await fixture.pool.query(
          `INSERT INTO capability_skill_requests ("employeeId",name,reason) VALUES ($1,$2,'Private request') RETURNING id`,
          [owner, name]
        )
      ).rows[0].id;
    const request = await pending(91, "Rust");
    await expect(pending(91, "Rúst")).rejects.toMatchObject({
      code: "23505",
      constraint: "capability_skill_requests_pending_unique",
    });
    const otherOwner = await pending(92, "RUST");
    await expect(
      fixture.pool.query(
        `UPDATE capability_skill_requests SET state='approved',"itemId"=999,"decidedByEmployeeId"=91,"decidedAt"=CURRENT_TIMESTAMP,"decisionReason"='' WHERE id=$1`,
        [request]
      )
    ).rejects.toMatchObject({ code: "23503", constraint: "skill_requests_item_fk" });
    await expect(
      fixture.pool.query(
        `UPDATE capability_skill_requests SET state='rejected',"decidedByEmployeeId"=91,"decidedAt"=CURRENT_TIMESTAMP,"decisionReason"=NULL WHERE id=$1`,
        [request]
      )
    ).rejects.toMatchObject({ code: "23514", constraint: "capability_skill_requests_decision" });
    await fixture.pool.query(
      `UPDATE capability_skill_requests SET state='rejected',"decidedByEmployeeId"=91,"decidedAt"=CURRENT_TIMESTAMP,"decisionReason"='Use the existing catalogue' WHERE id=$1`,
      [request]
    );
    const retained = await pending(91, "RUST");
    const duplicate = await pending(91, "Old duplicate");
    for (const link of [null, duplicate])
      await expect(
        fixture.pool.query(
          `UPDATE capability_skill_requests SET state='superseded',"supersededByRequestId"=$1 WHERE id=$2`,
          [link, duplicate]
        )
      ).rejects.toMatchObject({ code: "23514", constraint: "capability_skill_requests_decision" });
    await expect(
      fixture.pool.query(
        `UPDATE capability_skill_requests SET state='superseded',"supersededByRequestId"=$1 WHERE id=$2`,
        [otherOwner, duplicate]
      )
    ).rejects.toMatchObject({ code: "23503", constraint: "skill_requests_superseded_owner_fk" });
    await expect(
      fixture.pool.query(
        `UPDATE capability_skill_requests SET state='superseded',"supersededByRequestId"=4294967296 WHERE id=$1`,
        [duplicate]
      )
    ).rejects.toMatchObject({ code: "23514", constraint: "capability_skill_requests_unsigned" });
    await expect(
      fixture.pool.query(
        `UPDATE capability_skill_requests SET "supersededByRequestId"=$1 WHERE id=$2`,
        [retained, duplicate]
      )
    ).rejects.toMatchObject({ code: "23514", constraint: "capability_skill_requests_decision" });
    await fixture.pool.query(
      `UPDATE capability_skill_requests SET state='superseded',"supersededByRequestId"=$1 WHERE id=$2`,
      [retained, duplicate]
    );
    for (const assignment of [
      `"decidedByEmployeeId"=91`,
      `"decidedAt"=CURRENT_TIMESTAMP`,
      `"decisionReason"='Not a real decision'`,
      `"itemId"=(SELECT min(id) FROM capability_skill_items)`,
    ])
      await expect(
        fixture.pool.query(`UPDATE capability_skill_requests SET ${assignment} WHERE id=$1`, [
          duplicate,
        ])
      ).rejects.toMatchObject({ code: "23514", constraint: "capability_skill_requests_decision" });
    await expect(
      fixture.pool.query("DELETE FROM capability_skill_requests WHERE id=$1", [retained])
    ).rejects.toMatchObject({ code: "23001" });
    const item = (await fixture.pool.query("SELECT min(id) AS id FROM capability_skill_items"))
      .rows[0].id;
    await fixture.pool.query(
      `UPDATE capability_skill_requests SET state='approved',"itemId"=$1,"decidedByEmployeeId"=91,"decidedAt"=CURRENT_TIMESTAMP,"decisionReason"='' WHERE id=$2`,
      [item, retained]
    );
    expect(
      (
        await fixture.pool.query(
          'SELECT state,"supersededByRequestId","itemId","decidedAt","decidedByEmployeeId","decisionReason" FROM capability_skill_requests WHERE id=$1',
          [duplicate]
        )
      ).rows
    ).toEqual([
      {
        state: "superseded",
        supersededByRequestId: retained,
        itemId: null,
        decidedAt: null,
        decidedByEmployeeId: null,
        decisionReason: null,
      },
    ]);
  });
});
