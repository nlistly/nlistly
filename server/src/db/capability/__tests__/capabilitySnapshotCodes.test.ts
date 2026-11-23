import { PgDialect } from "drizzle-orm/pg-core";
import { getTableName, type SQL, type Table } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { FrameworkSnapshot } from "@nlistly/shared";
import type { db } from "../../index.js";
import { createCapabilityFrameworkStore } from "../capabilityFrameworks.js";
import { createCapabilityReviewStore } from "../capabilityReviews.js";
import { createCapabilityDevelopmentStore } from "../capabilityDevelopment.js";
import { createCapabilityMobilityStore } from "../capabilityMobility.js";
import { createCapabilityBenchmarkStore } from "../../settings/admin.js";
import { createHistoricalCapabilityStore } from "../../transfer/historicalCapability.js";
import { enrichFrameworkSnapshots } from "../capabilitySnapshotCodes.js";
import { memoryDatabase } from "../../../__tests__/fixtures/recruitmentTestDatabase.js";

vi.mock("../../index.js", () => ({ db: undefined }));

const snapshot: FrameworkSnapshot = {
  competencyId: 10,
  competencyName: "Pinned qualification",
  disciplineId: 20,
  disciplineName: "Discipline",
  scaleVersionId: 30,
  levels: [
    { rank: 1, label: "Starting" },
    { rank: 2, label: "Ready" },
  ],
  criteria: [
    {
      criterionId: 40,
      criterionRevision: 1,
      name: "Pinned name",
      description: "Pinned description",
      anchors: [
        { rank: 1, text: "Start" },
        { rank: 2, text: "Ready" },
      ],
      targetRank: 2,
    },
  ],
};
function fixture(state = "published", archivedAt: Date | null = new Date()) {
  const memory = memoryDatabase({
    employees: [{ id: 1, namecode: "lead", securityRole: "user", disabled: false }],
    disciplines: [{ id: 20, name: "Discipline", leadEmployeeId: 1 }],
    competencies: [{ id: 10, disciplineId: 20, name: "Pinned qualification" }],
    capability_scale_versions: [{ id: 30, state: "published", levels: snapshot.levels }],
    capability_criteria: [
      {
        id: 40,
        code: "REAL-40",
        name: "Current renamed definition",
        description: "Pinned description",
        disciplineId: 20,
        scaleVersionId: 30,
        revision: 1,
        anchors: snapshot.criteria[0]!.anchors,
        archivedAt,
      },
      { id: 99, code: "PRIVATE-99", archivedAt: null },
    ],
    competency_framework_versions: [
      { id: 50, competencyId: 10, revision: 1, state, version: 1, snapshot },
    ],
  });
  return {
    ...memory,
    store: createCapabilityFrameworkStore(memory.database as unknown as typeof db),
  };
}

describe("criterion codes on framework responses", () => {
  it("uses destination catalogue codes in historical detail, preserving source evidence", async () => {
    const sourceRows = [{ code: "OLD-SOURCE", name: "Original source name" }];
    const record = {
      id: 90,
      employeeId: 1,
      competencyId: 10,
      frameworkVersionId: 50,
      importedAt: new Date(),
      assessmentDate: "2020-01-01",
      assessorEmployeeId: null,
      selfAnswers: [],
      assessorAnswers: [],
      sourceRows,
    };
    const catalogueQueries: unknown[][] = [];
    const reader = {
      select() {
        let table = "";
        const query = {
          from(value: Table) {
            table = getTableName(value);
            return query;
          },
          innerJoin() {
            return query;
          },
          where(predicate: SQL) {
            if (table === "capability_criteria")
              catalogueQueries.push(new PgDialect().sqlToQuery(predicate).params);
            return query;
          },
          orderBy() {
            return query;
          },
          then(resolve: (rows: unknown[]) => unknown) {
            return Promise.resolve(
              resolve(
                table === "employees"
                  ? [{ id: 1, namecode: "lead", securityRole: "user", disabled: false }]
                  : table === "historical_competency_assessments"
                    ? [{ record, snapshot, firstName: "Synthetic", lastName: "Lead" }]
                    : table === "capability_criteria"
                      ? [{ id: 40, code: "REAL-40" }]
                      : []
              )
            );
          },
        };
        return query;
      },
    };
    const detail = await createHistoricalCapabilityStore(reader as unknown as typeof db).get(
      90,
      "lead"
    );
    expect(detail.framework.criteria[0]).toEqual({ ...snapshot.criteria[0], code: "REAL-40" });
    expect(detail.sourceRows).toEqual(sourceRows);
    expect(detail.selfAnswers).toEqual([]);
    expect(detail.assessorAnswers).toEqual([]);
    expect(catalogueQueries).toEqual([[40]]);
    expect(snapshot.criteria[0]).not.toHaveProperty("code");
  });
  it("scopes and deduplicates catalogue lookup, skips empty snapshots and never invents codes", async () => {
    const f = fixture();
    const database = f.database as unknown as typeof db;
    const predicates: unknown[][] = [];
    const originalSelect = f.database.select.bind(f.database);
    vi.spyOn(f.database, "select").mockImplementation((fields) => {
      const query = originalSelect(fields);
      const where = query.where.bind(query);
      vi.spyOn(query, "where").mockImplementation((predicate) => {
        predicates.push(new PgDialect().sqlToQuery(predicate).params);
        return where(predicate);
      });
      return query;
    });
    const empty = { ...snapshot, criteria: [] };
    expect(await enrichFrameworkSnapshots(database, [empty])).toEqual([empty]);
    expect(f.operations).toEqual([]);
    const missing = {
      ...snapshot,
      criteria: [{ ...snapshot.criteria[0]!, criterionId: 123, code: "UNTRUSTED" }],
    };
    const values = await enrichFrameworkSnapshots(database, [snapshot, snapshot, missing]);
    expect(values[0]!.criteria[0]).toMatchObject({ code: "REAL-40" });
    expect(values[2]!.criteria[0]).not.toHaveProperty("code");
    expect(f.operations).toHaveLength(1);
    expect(predicates).toEqual([[40, 123]]);
    const select = vi.spyOn(f.database, "select");
    select.mockClear();
    await enrichFrameworkSnapshots(database, []);
    expect(select).not.toHaveBeenCalled();
  });

  it.each(["review", "development", "mobility", "benchmark", "historical context"])(
    "enriches the actual %s response",
    async (consumer) => {
      const f = fixture();
      const database = f.database as unknown as typeof db;
      Object.assign(f.rows.employees![0]!, {
        firstName: "Synthetic",
        lastName: "Lead",
        competencyId: null,
      });
      f.rows.roles = [{ id: 60, competencyId: 10, name: "Role", title: "Title" }];
      let returned: FrameworkSnapshot | undefined;
      if (consumer === "review") {
        f.rows.competency_reviews = [
          {
            id: 70,
            employeeId: 1,
            reviewerEmployeeId: null,
            approverEmployeeId: null,
            frameworkVersionId: 50,
            competencyId: 10,
            state: "draft",
            version: 1,
            belowTargetCriterionIds: [],
          },
        ];
        returned = (await createCapabilityReviewStore(database).getReview(70, "lead")).framework
          .snapshot;
      } else if (consumer === "development") {
        f.rows.capability_career_targets = [
          { id: 80, employeeId: 1, competencyId: 10, state: "active", version: 1 },
        ];
        returned = (await createCapabilityDevelopmentStore(database).me("lead")).targets[0]!
          .expectations.framework?.snapshot;
      } else if (consumer === "mobility") {
        returned = (await createCapabilityMobilityStore(database).listRoles("lead"))[0]!
          .expectations.framework?.snapshot;
      } else if (consumer === "benchmark") {
        f.rows.employees![0]!.securityRole = "admin";
        f.rows.role_capability_settings = [
          {
            roleId: 60,
            analyticsBenchmarkFrameworkVersionId: 50,
            analyticsBenchmarkRevision: 1,
            analyticsBenchmarkSettings: [],
          },
        ];
        returned = (await createCapabilityBenchmarkStore(database).getBenchmark(60, "lead"))
          .framework?.snapshot;
      } else {
        returned = (await createHistoricalCapabilityStore(database).context("lead")).frameworks[0]!
          .snapshot;
      }
      expect(returned?.criteria[0]).toEqual({ ...snapshot.criteria[0], code: "REAL-40" });
      expect(f.rows.competency_framework_versions![0]!.snapshot).toEqual(snapshot);
    }
  );
  it("does not read criterion codes before draft or participant authorisation", async () => {
    const f = fixture("draft");
    f.rows.employees!.push({ id: 2, namecode: "outsider", securityRole: "admin", disabled: false });
    f.rows.competency_reviews = [
      {
        id: 70,
        employeeId: 1,
        reviewerEmployeeId: null,
        approverEmployeeId: null,
        frameworkVersionId: 50,
      },
    ];
    await expect(f.store.getFramework(50, "outsider")).rejects.toMatchObject({ status: 404 });
    await expect(
      createCapabilityReviewStore(f.database as unknown as typeof db).getReview(70, "outsider")
    ).rejects.toMatchObject({ status: 404 });
    expect(f.operations.filter((o) => o.table === "capability_criteria")).toEqual([]);
  });

  it("batches list responses and leaves storage suitable for unchanged publication", async () => {
    const f = fixture("draft", null);
    Object.assign(f.rows.capability_criteria![0]!, { name: "Pinned name" });
    f.rows.competency_framework_versions!.push({
      ...f.rows.competency_framework_versions![0]!,
      id: 51,
      state: "retired",
      revision: 0,
    });
    const listed = await f.store.listFrameworks(10, "lead");
    expect(listed).toHaveLength(2);
    expect(listed.every((row) => row.snapshot.criteria[0]!.code === "REAL-40")).toBe(true);
    expect(listed[0]!.snapshot.criteria[0]).toMatchObject({ code: "REAL-40" });
    expect(
      f.operations.filter((o) => o.kind === "select" && o.table === "capability_criteria")
    ).toHaveLength(1);
    const published = await f.store.publishFramework(50, { version: 1 }, "lead");
    expect(published).toMatchObject({
      state: "published",
      version: 2,
      snapshot: { criteria: [{ ...snapshot.criteria[0], code: "REAL-40" }] },
    });
    expect(f.rows.competency_framework_versions![0]!.snapshot as FrameworkSnapshot).toEqual(
      snapshot
    );
    expect(
      f.operations
        .filter((o) => o.kind === "update")
        .every((o) => !JSON.stringify(o.values).includes('"code"'))
    ).toBe(true);
  });

  it("still rejects changed definitions at publication and performs no display lookup", async () => {
    const f = fixture("draft", null);
    await expect(f.store.publishFramework(50, { version: 1 }, "lead")).rejects.toMatchObject({
      code: "source_changed",
    });
    expect(f.operations.filter((o) => o.kind === "update")).toEqual([]);
  });

  it("enriches legacy archived criteria on actual reads without changing pinned storage", async () => {
    const f = fixture();
    const before = structuredClone(f.rows.competency_framework_versions);
    const result = await f.store.getFramework(50, "lead");
    expect(result.snapshot.criteria[0]).toEqual({ ...snapshot.criteria[0], code: "REAL-40" });
    expect(result.snapshot).not.toBe(f.rows.competency_framework_versions![0]!.snapshot);
    expect(f.rows.competency_framework_versions).toEqual(before);
    expect(f.operations.filter((o) => o.table === "capability_criteria")).toEqual([
      expect.objectContaining({
        kind: "select",
        sql: expect.stringContaining('"capability_criteria"."id" in'),
      }),
    ]);
  });
});
