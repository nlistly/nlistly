import request from "supertest";
import { expect, it, vi } from "vitest";
import type { SecurityRole } from "@nlistly/shared";
import { createApp } from "../../../http/app.js";
import { createEmployeeStore } from "../../../db/people/employees.js";
import type { EmployeeImportStore } from "../../../db/transfer/employeeImport.js";
import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const input = {
  csv: "Namecode,First name,Last name,Department\nada,Ada,Lovelace,Engineering",
  mapping: { namecode: 0, firstName: 1, lastName: 2, department: 3 },
};
const preview = { rows: [], total: 1, ready: 1, valid: true };
async function agent(role: SecurityRole | null, store: EmployeeImportStore) {
  const client = request.agent(
    createApp({
      authenticate: (req, _res, next) =>
        req.logIn({ uid: "fixture", authorizedByGroupSearch: true }, (error) =>
          next(error ?? undefined)
        ),
      roleLookup: async () => role,
      organisationStore: delegatedSdgScopeFixture(4),
      employeeImportStore: store,
      employeeStore: {
        ...createEmployeeStore(),
        findByNamecode: async () => ({
          id: 4,
          firstName: "Fixture",
          lastName: "Actor",
          securityRole: role,
          themeScheme: "corporate",
          themeMode: "system",
        }),
      },
    })
  );
  await client
    .post("/api/auth/login")
    .send({ username: "fixture", password: "synthetic-only" })
    .expect(200);
  return client;
}
it("makes every employee import endpoint admin-only, including direct requests", async () => {
  const store = {
    preview: vi.fn(async () => preview),
    import: vi.fn(async () => ({ status: "imported" as const, created: 1 })),
  };
  for (const role of ["user", "recruiter", "manager", null] as const) {
    const client = await agent(role, store);
    await client.get("/api/data-transfer/employees/template").expect(403);
    await client
      .post("/api/data-transfer/employees/inspect")
      .type("text/csv")
      .send(input.csv)
      .expect(403);
    for (const action of ["preview", "import"])
      await client.post(`/api/data-transfer/employees/${action}`).send(input).expect(403);
  }
  expect(store.preview).not.toHaveBeenCalled();
  expect(store.import).not.toHaveBeenCalled();
  const client = await agent("admin", store);
  const template = await client.get("/api/data-transfer/employees/template").expect(200);
  expect(template.text).toContain("Namecode");
  expect(template.headers["cache-control"]).toBe("no-store");
  const inspection = await client
    .post("/api/data-transfer/employees/inspect")
    .type("text/csv")
    .send(input.csv)
    .expect(200);
  expect(inspection.body).toMatchObject({ rowCount: 1, mapping: input.mapping });
  await client.post("/api/data-transfer/employees/preview").send(input).expect(200, preview);
  await client
    .post("/api/data-transfer/employees/import")
    .send(input)
    .expect(201, { status: "imported", created: 1 });
  expect(store.import).toHaveBeenCalledWith(input, "fixture");
});
it("rejects invalid request fields and returns the revalidated ledger when an import becomes invalid", async () => {
  const invalid = { ...preview, valid: false, ready: 0 };
  const store = {
    preview: vi.fn(async () => preview),
    import: vi.fn(async () => ({ status: "invalid" as const, preview: invalid })),
  };
  const client = await agent("admin", store);
  for (const body of [
    { ...input, securityRole: "admin" },
    { ...input, mapping: { ...input.mapping, securityRole: 0 } },
    { ...input, mapping: { ...input.mapping, department: -1 } },
  ]) {
    await client.post("/api/data-transfer/employees/import").send(body).expect(400);
  }
  expect(store.import).not.toHaveBeenCalled();
  const response = await client.post("/api/data-transfer/employees/import").send(input).expect(400);
  expect(response.body).toMatchObject({ status: "invalid", preview: invalid });
});
