import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import { createPostgresqlFixture } from "../../../__tests__/fixtures/postgresqlFixture.js";
import { createFeedbackStore } from "../feedback.js";
import * as schema from "../../schema.js";
import type { db } from "../../index.js";
import type { FeedbackInput } from "@nlistly/shared";
vi.mock("../../index.js", () => ({ db: undefined }));
const explicit = process.env.POSTGRES_TEST_DATABASE_URL;
describe.skipIf(!explicit)("feedback on owned PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof createPostgresqlFixture>>;
  let database: typeof db;
  let employeeId: number;
  beforeEach(async () => {
    fixture = await createPostgresqlFixture(explicit!);
    database = drizzle(fixture.pool, { schema }) as typeof db;
    await migrate(database, {
      migrationsFolder: fileURLToPath(new URL("../../../../drizzle-postgresql", import.meta.url)),
    });
    const [unit] = await database
      .insert(schema.orgUnits)
      .values({ name: "Fictional feedback department" })
      .returning();
    const [employee] = await database
      .insert(schema.employees)
      .values({
        namecode: "fixture-user",
        firstName: "Verified",
        lastName: "Reporter",
        orgUnitId: unit.id,
        securityRole: "user",
      })
      .returning();
    employeeId = employee.id;
    await database.insert(schema.employees).values({
      namecode: "fixture-admin",
      firstName: "Fictional",
      lastName: "Admin",
      orgUnitId: unit.id,
      securityRole: "admin",
    });
  }, 120000);
  afterEach(async () => {
    await fixture?.close();
  }, 30000);
  function input(): FeedbackInput {
    return {
      submissionId: randomUUID(),
      notes: "A real suggestion\nwith two lines",
      pagePath: "/employees",
      themeName: "atlasDark",
      themeMode: "system",
      capturedAt: "2026-11-18T05:00:00.000Z",
    };
  }
  it("persists authoritative identity and context, returns newest reports and deletes without retaining notes in audit", async () => {
    const store = createFeedbackStore(database);
    const draft = input();
    const result = await store.submit(draft, "fixture-user");
    expect(result).toMatchObject({ status: "submitted", id: expect.any(Number) });
    const reports = await store.list();
    expect(reports).toMatchObject([
      { ...draft, submitterName: "Verified Reporter", employeeId, createdAt: expect.any(String) },
    ]);
    const persisted = await database.select().from(schema.userFeedback);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.createdAt.toISOString()).toBe(reports[0]!.createdAt);
    expect(await store.remove(reports[0]!.id, "fixture-user")).toBe("forbidden");
    expect(await store.remove(reports[0]!.id, "fixture-admin")).toBe("deleted");
    expect(await store.list()).toEqual([]);
    expect(await database.select().from(schema.userFeedback)).toEqual([]);
    expect(JSON.stringify(await database.select().from(schema.auditEvents))).not.toContain(
      draft.notes
    );
  });
  it("coalesces repeated submissions and rejects changed payloads under the same identifier", async () => {
    const store = createFeedbackStore(database),
      draft = input();
    const results = await Promise.all([
      store.submit(draft, "fixture-user"),
      store.submit(draft, "fixture-user"),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(await store.list()).toHaveLength(1);
    expect(await store.submit({ ...draft, notes: "Changed" }, "fixture-user")).toEqual({
      status: "conflict",
    });
    await database
      .update(schema.employees)
      .set({ securityRole: null })
      .where(eq(schema.employees.id, employeeId));
    expect(await store.submit(input(), "fixture-user")).toEqual({ status: "forbidden" });
    expect(await store.list()).toHaveLength(1);
  });
});
