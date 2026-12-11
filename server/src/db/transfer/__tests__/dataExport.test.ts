import { describe, expect, it, vi } from "vitest";
import { createDataTransferStore } from "../dataTransfer.js";
import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import * as schema from "../../schema.js";
import request from "supertest";
import { execFileSync } from "node:child_process";
import { drizzle } from "drizzle-orm/node-postgres";
import { createReviewFixture } from "../../../__tests__/fixtures/capabilityReviewFixture.js";
import { binaryParser, verifiedZipEntries } from "../../../__tests__/fixtures/csvZip.js";
import { stringifyCsv } from "../../../features/transfer/csv.js";

const { readTables } = vi.hoisted(() => ({ readTables: [] as unknown[] }));
vi.mock("../../index.js", () => ({
  db: {
    select: () => ({
      from: async (table: unknown) => {
        readTables.push(table);
        return [];
      },
    }),
  },
}));

describe("complete identity-separated data export", () => {
  it("exports every application table once with complete empty headers", async () => {
    readTables.length = 0;
    const datasets = await createDataTransferStore().exportAll();
    const allTables = Object.values(schema).filter(isTable);
    expect(datasets.map((dataset) => dataset.filename).sort()).toEqual(
      allTables.map((table) => `${getTableName(table)}.csv`).sort()
    );
    expect(readTables).toHaveLength(allTables.length);
    expect(new Set(readTables)).toEqual(new Set(allTables));
    for (const table of allTables) {
      expect(datasets.find((dataset) => dataset.filename === `${getTableName(table)}.csv`)).toEqual(
        {
          filename: `${getTableName(table)}.csv`,
          columns: Object.keys(getTableColumns(table)),
          rows: [],
        }
      );
    }
    expect(
      datasets.find((dataset) => dataset.filename === "graduate_templates.csv")?.columns
    ).toContain("orgUnitId");
    expect(datasets.find((dataset) => dataset.filename === "graduates.csv")?.columns).toContain(
      "programmeOrgUnitId"
    );
    expect(datasets.find((dataset) => dataset.filename === "employees.csv")!.columns).toEqual(
      expect.arrayContaining([
        "competencyId",
        "lineManagerId",
        "roleAssignmentRevision",
        "specialistAssignments",
      ])
    );
    expect(datasets.find((dataset) => dataset.filename === "roles.csv")!.columns).toEqual([
      "id",
      "name",
      "title",
      "payBandId",
      "competencyId",
    ]);
    expect(
      datasets.find((dataset) => dataset.filename === "role_capability_settings.csv")!.columns
    ).toEqual([
      "roleId",
      "competencyRequirementRevision",
      "analyticsBenchmarkFrameworkVersionId",
      "analyticsBenchmarkRevision",
      "analyticsBenchmarkSettings",
    ]);
    expect(datasets.find((dataset) => dataset.filename === "disciplines.csv")!.columns).toContain(
      "leadEmployeeId"
    );
    expect(
      datasets.find((dataset) => dataset.filename === "capability_employee_skills.csv")!.columns
    ).toEqual(["id", "employeeId", "itemId", "relationship", "createdAt"]);
    expect(
      datasets.find((dataset) => dataset.filename === "capability_skill_items.csv")!.columns
    ).toEqual([
      "id",
      "categoryId",
      "name",
      "description",
      "active",
      "version",
      "createdAt",
      "updatedAt",
      "createdByEmployeeId",
    ]);
    expect(
      datasets.find((dataset) => dataset.filename === "capability_skill_requests.csv")!.columns
    ).toEqual([
      "id",
      "employeeId",
      "categoryId",
      "name",
      "reason",
      "state",
      "itemId",
      "supersededByRequestId",
      "decisionReason",
      "decidedByEmployeeId",
      "createdAt",
      "decidedAt",
      "version",
    ]);
  });
});

describe.skipIf(!process.env.POSTGRES_TEST_DATABASE_URL)(
  "sensitive backup custody on actual PostgreSQL",
  () => {
    it("audits full sensitive capability export without the removed legacy roster", async () => {
      const f = await createReviewFixture(process.env.POSTGRES_TEST_DATABASE_URL!);
      try {
        await f.pool.query("INSERT INTO teams (id,name) VALUES (77,'Historical roster only')");
        await f.database.insert(schema.capabilityMobilityCoordinators).values({
          employeeId: 1,
          createdByEmployeeId: 4,
        });
        await f.database.insert(schema.capabilityMobilityCoordinatorDepartments).values({
          employeeId: 1,
          orgUnitId: 1,
        });
        const review = await f.reviewerSubmitted(1);
        const [band] = await f.database
          .insert(schema.payBands)
          .values({ name: "Fixture band" })
          .returning();
        const role = {
          name: "Fixture role",
          title: "Fixture title",
          payBandId: band!.id,
          competencyId: review.competencyId,
        };
        const [job] = await f.database.insert(schema.roles).values(role).returning();
        const retained = {
          roleId: job!.id,
          competencyRequirementRevision: 5,
          analyticsBenchmarkFrameworkVersionId: review.frameworkVersionId,
          analyticsBenchmarkRevision: 7,
          analyticsBenchmarkSettings: [{ criterionId: f.criterion.id, targetRank: 2 }],
        };
        await f.database.insert(schema.roleCapabilitySettings).values(retained);
        const privateEvidence = "Synthetic private evidence";
        const store = createDataTransferStore(f.database);
        const app = f.app("admin", undefined, { dataTransferStore: store });
        const admin = request.agent(app);
        await admin
          .post("/api/auth/login")
          .send({ username: "admin", password: "fixture" })
          .expect(200);
        expect(
          (await admin.get("/api/capability/appointments").expect(200)).body.teamLeads
        ).toEqual([]);
        await (await f.agent("manager")).get("/api/capability/teams/77").expect(404);
        await admin.get(`/api/capability/reviews/${review.id}`).expect(404);
        const next = await f.target();
        const roleEdit = await admin
          .patch(`/api/admin/roles/${job!.id}`)
          .send({ ...role, competencyId: next.competencyId })
          .expect(200);
        expect(roleEdit.body.competencyRequirementRevision).toBe(6);
        expect(
          Object.keys(roleEdit.body).filter((key) => key.startsWith("analyticsBenchmark"))
        ).toEqual([]);
        const response = await admin
          .get("/api/data-transfer/export")
          .buffer()
          .parse(binaryParser)
          .expect(200);
        expect(response.headers["cache-control"]).toBe("no-store");
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        const auditId = Number(response.headers["x-export-audit-id"]);
        expect(auditId).toBeGreaterThan(0);
        const archive = verifiedZipEntries(response.body as Buffer);
        const tables = Object.values(schema).filter(isTable);
        expect(tables.map(getTableName)).toEqual(
          expect.arrayContaining(["general_settings", "workday_import_control"])
        );
        expect(archive.size).toBe(tables.length + 2);
        expect(
          [...archive.keys()]
            .filter((name) => !["manifest.csv", "export_info.csv"].includes(name))
            .sort()
        ).toEqual(tables.map((table) => `${getTableName(table)}.csv`).sort());
        expect(archive.get("competency_assessments.csv")).toContain(privateEvidence);
        expect(await f.database.select().from(schema.roleCapabilitySettings)).toEqual([
          { ...retained, competencyRequirementRevision: 6 },
        ]);
        expect(archive.has("capability_team_leads.csv")).toBe(false);
        const allAudits = await f.database.select().from(schema.auditEvents);
        const event = allAudits.find((row) => row.id === auditId)!;
        expect(event).toMatchObject({
          entityType: "data_export",
          entityId: 0,
          action: "sensitive_full_export",
          changedBy: "admin",
          changedByEmployeeId: 4,
        });
        const details = event.details as {
          generatedAt: string;
          manifest: Array<{ filename: string; rows: number; columns: string[] }>;
        };
        expect(event.changedAt.toISOString()).toBe(details.generatedAt);
        expect(details.manifest).toHaveLength(tables.length);
        expect(JSON.stringify(details)).not.toContain(privateEvidence);
        for (const table of tables) {
          const filename = `${getTableName(table)}.csv`;
          const entry = details.manifest.find((row) => row.filename === filename)!;
          expect(entry.columns).toEqual(Object.keys(getTableColumns(table)));
          const rows = await f.database.select().from(table);
          const expectedRows =
            filename === "audit_events.csv"
              ? rows.filter((row) => "id" in row && row.id !== auditId)
              : rows;
          expect(entry.rows).toBe(expectedRows.length);
          expect(archive.get(filename)).toBe(stringifyCsv(expectedRows, entry.columns));
        }
        expect(archive.get("manifest.csv")).toBe(
          stringifyCsv(
            details.manifest.map((entry) => ({ file: entry.filename, rows: entry.rows })),
            ["file", "rows"]
          )
        );
        expect(archive.get("export_info.csv")).toContain(details.generatedAt);
        expect(archive.get("export_info.csv")).toContain("admin");
        expect(archive.get("export_info.csv")).toContain(String(auditId));
        expect(archive.get("audit_events.csv")).not.toContain("sensitive_full_export");
        const before = await f.database.select().from(schema.auditEvents);
        await f.pool.query(
          "CREATE OR REPLACE FUNCTION export_audit_failure_function() RETURNS trigger LANGUAGE plpgsql AS $fixture$ BEGIN RAISE EXCEPTION USING MESSAGE='PRIVATE EVIDENCE INSERT failure', ERRCODE='P0001'; RETURN NEW; END $fixture$; CREATE TRIGGER export_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION export_audit_failure_function()"
        );
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          const failed = await admin.get("/api/data-transfer/export").expect(500);
          expect(failed.body).toEqual({
            code: "export_failed",
            error: "Unable to create the sensitive backup.",
          });
          expect(failed.headers["content-type"]).not.toContain("zip");
          expect(failed.headers["content-disposition"]).toBeUndefined();
          expect(await f.database.select().from(schema.auditEvents)).toEqual(before);
          expect(log).not.toHaveBeenCalled();
        } finally {
          log.mockRestore();
          await f.pool.query("DROP TRIGGER export_audit_failure ON audit_events");
        }
        for (const username of ["subject", "manager", "disabled", "roleless", "missing"])
          await expect(store.exportSensitive(username)).rejects.toMatchObject({ status: 403 });
        expect(await f.database.select().from(schema.auditEvents)).toEqual(before);
      } finally {
        await f.cleanup();
      }
    }, 120000);

    it("uses one repeatable-read snapshot and the injected connection for every backup reader", async () => {
      const explicitUrl = process.env.POSTGRES_TEST_DATABASE_URL!;
      const f = await createReviewFixture(explicitUrl);
      try {
        await f.pool.query("INSERT INTO teams (id,name) VALUES (1,'Before snapshot')");
        await f.pool.query('UPDATE employees SET "teamId"=1 WHERE id=1');
        const ownedUrl = new URL(explicitUrl);
        ownedUrl.pathname = `/${f.schemaName}`;
        let committed = false,
          selects = 0;
        const timedDatabase = drizzle(f.pool, {
          schema,
          logger: {
            logQuery(query) {
              if (query.startsWith("select")) selects++;
              if (committed || !query.includes('from "teams"')) return;
              committed = true;
              execFileSync(
                process.execPath,
                [
                  "--input-type=module",
                  "-e",
                  `import { Client } from 'pg'; const c = new Client({ connectionString: process.argv[1] }); await c.connect(); try { await c.query("BEGIN"); await c.query("UPDATE teams SET name='After snapshot' WHERE id=1"); await c.query("UPDATE employees SET \\"lastName\\"='After snapshot' WHERE id=1"); await c.query("COMMIT"); } finally { await c.end(); }`,
                  ownedUrl.href,
                ],
                { cwd: process.cwd(), stdio: "pipe", timeout: 10000 }
              );
            },
          },
        });
        const result = await createDataTransferStore(timedDatabase).exportSensitive("admin");
        const { rows: exportActors } = await f.pool.query(
          'SELECT "changedByEmployeeId" FROM audit_events WHERE id=$1',
          [result.auditId]
        );
        expect(exportActors).toEqual([{ changedByEmployeeId: 4 }]);
        expect(committed).toBe(true);
        expect(selects).toBe(Object.values(schema).filter(isTable).length + 1);
        expect(result.datasets.find((row) => row.filename === "teams.csv")!.rows[0]!.name).toBe(
          "Before snapshot"
        );
        expect(
          result.datasets
            .find((row) => row.filename === "employees.csv")!
            .rows.find((row) => row.id === 1)!.lastName
        ).toBe("Subject");
        const next = await createDataTransferStore(f.database).exportSensitive("admin");
        expect(next.datasets.find((row) => row.filename === "teams.csv")!.rows[0]!.name).toBe(
          "After snapshot"
        );
        expect(
          next.datasets
            .find((row) => row.filename === "employees.csv")!
            .rows.find((row) => row.id === 1)!.lastName
        ).toBe("After snapshot");
      } finally {
        await f.cleanup();
      }
    }, 120000);
  }
);
