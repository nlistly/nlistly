import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import { inflateRawSync } from "node:zlib";
import type { Response as SuperagentResponse } from "superagent";
import type { RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { SecurityRole, WorkdayImportPreview } from "@nlistly/shared";
import { verifiedZipEntries } from "../../../__tests__/fixtures/csvZip.js";
import { createApp } from "../../../http/app.js";
import type { DataTransferStore } from "../../../db/transfer/dataTransfer.js";
import type { EmployeeStore } from "../../../db/people/employees.js";

const authenticatedUser: RequestHandler = (request, _response, next) => {
  request.logIn({ uid: "jdoe", displayName: "Jane Doe", memberOf: ["cn=nlistly-users"] }, (error) =>
    next(error ?? undefined)
  );
};

const preview: WorkdayImportPreview = {
  requisitions: 2,
  applicants: 3,
  newRequisitions: 1,
  existingRequisitions: 1,
  newApplicants: 2,
  existingApplicants: 1,
  issues: [],
};

function fakeStore() {
  const importWorkday = vi.fn<DataTransferStore["importWorkday"]>(async () => ({
    status: "imported",
    summary: {
      requisitions: preview.requisitions,
      applicants: preview.applicants,
      newRequisitions: preview.newRequisitions,
      existingRequisitions: preview.existingRequisitions,
      newApplicants: preview.newApplicants,
      existingApplicants: preview.existingApplicants,
    },
  }));
  return {
    previewWorkday: vi.fn(async () => preview),
    importWorkday,
    exportSensitive: vi.fn<DataTransferStore["exportSensitive"]>(async (actor) => ({
      datasets: [{ filename: "rars.csv", columns: ["id", "req"], rows: [{ id: 1, req: "REQ-1" }] }],
      manifest: [{ filename: "rars.csv", columns: ["id", "req"], rows: 1 }],
      actor,
      generatedAt: "2026-11-09T12:00:00.000Z",
      auditId: 42,
    })),
    exportAll: vi.fn(async () => [
      {
        filename: "rars.csv",
        columns: ["id", "req"],
        rows: [{ id: 1, req: "REQ-1" }],
      },
    ]),
  } satisfies DataTransferStore;
}

function appFor(role: SecurityRole, store: DataTransferStore = fakeStore()) {
  return createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate: authenticatedUser,
    roleLookup: async () => role,
    dataTransferStore: store,
    employeeStore: { findByNamecode: async () => undefined } as unknown as EmployeeStore,
  });
}

async function agentFor(role: SecurityRole, store: DataTransferStore = fakeStore()) {
  const agent = request.agent(appFor(role, store));
  await agent.post("/api/auth/login").send({ username: "jdoe", password: "secret" }).expect(200);
  return agent;
}

function binaryParser(
  response: SuperagentResponse,
  callback: (error: Error | null, body: Buffer) => void
) {
  const chunks: Buffer[] = [];
  response.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
  response.on("end", () => callback(null, Buffer.concat(chunks)));
  response.on("error", (error: Error) => callback(error, Buffer.alloc(0)));
}

describe("data transfer routes", () => {
  it("reserves sensitive backups for administrators", async () => {
    const store = fakeStore();
    for (const role of ["user", "recruiter", "manager"] as const) {
      await (await agentFor(role, store)).get("/api/data-transfer/export").expect(403);
    }
    expect(store.exportAll).not.toHaveBeenCalled();
    expect(store.exportSensitive).not.toHaveBeenCalled();
  });
  it.each(["user"] as const)("refuses a plain %s on every transfer endpoint", async (role) => {
    const agent = await agentFor(role);
    expect((await agent.get("/api/data-transfer/export")).status).toBe(403);
    expect((await agent.get("/api/data-transfer/workday/template")).status).toBe(403);
    expect(
      (
        await agent
          .post("/api/data-transfer/workday/preview")
          .set("Content-Type", "text/csv")
          .send("a,b")
      ).status
    ).toBe(403);
    expect(
      (
        await agent
          .post("/api/data-transfer/workday/import")
          .set("Content-Type", "text/csv")
          .send("a,b")
      ).status
    ).toBe(403);
  });

  it("lets a recruiter preview the exact raw CSV without importing", async () => {
    const store = fakeStore();
    const csv = "Requisition ID,Role,Location\r\nREQ-1,Engineer,Adelaide\r\n";
    const response = await (
      await agentFor("recruiter", store)
    )
      .post("/api/data-transfer/workday/preview")
      .set("Content-Type", "text/csv")
      .send(csv);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(preview);
    expect(store.previewWorkday).toHaveBeenCalledWith(csv);
    expect(store.importWorkday).not.toHaveBeenCalled();
  });

  it("lets a manager import and attributes the write to the signed-in user", async () => {
    const store = fakeStore();
    const response = await (
      await agentFor("manager", store)
    )
      .post("/api/data-transfer/workday/import")
      .set("Content-Type", "text/csv")
      .send("Requisition ID,Role,Location\nREQ-1,Engineer,Adelaide");
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ newRequisitions: 1, newApplicants: 2 });
    expect(store.importWorkday).toHaveBeenCalledWith(expect.stringContaining("REQ-1"), "jdoe");
  });

  it("returns all validation issues and no success status when revalidation fails", async () => {
    const store = fakeStore();
    store.importWorkday.mockResolvedValue({
      status: "invalid",
      preview: { ...preview, issues: [{ row: 2, message: "Unknown role." }] },
    });
    const response = await (
      await agentFor("recruiter", store)
    )
      .post("/api/data-transfer/workday/import")
      .set("Content-Type", "text/csv")
      .send("csv");
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ issues: [{ row: 2, message: "Unknown role." }] });
  });

  it("downloads a CSV template", async () => {
    const response = await (await agentFor("recruiter")).get("/api/data-transfer/workday/template");
    expect(response.status).toBe(200);
    expect(response.headers["content-disposition"]).toContain("workday-import-template.csv");
    expect(response.text).toContain("Requisition ID,Role,Location,Headcount");
  });

  it("audits full sensitive capability export", async () => {
    const store = fakeStore();
    const admin = await agentFor("admin", store);
    const response = await admin
      .get("/api/data-transfer/export?actor=forged")
      .set("X-Role", "admin")
      .buffer()
      .parse(binaryParser)
      .expect(200);
    expect(store.exportSensitive).toHaveBeenCalledExactlyOnceWith("jdoe");
    expect(store.exportAll).not.toHaveBeenCalled();
    const entries = verifiedZipEntries(response.body as Buffer);
    expect(entries.get("export_info.csv")).toContain("2026-11-09T12:00:00.000Z,jdoe,42");
    expect(response.headers["x-export-audit-id"]).toBe("42");
    store.exportSensitive.mockRejectedValue(new Error("INSERT PRIVATE ASSESSMENT SENTINEL"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failed = await admin.get("/api/data-transfer/export").expect(500);
      expect(failed.body).toEqual({
        code: "export_failed",
        error: "Unable to create the sensitive backup.",
      });
      expect(failed.headers["content-disposition"]).toBeUndefined();
      expect(failed.headers["content-type"]).not.toContain("zip");
      expect(log).not.toHaveBeenCalled();
      expect(store.exportAll).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("downloads a real ZIP with CSVs, a row-count manifest and export metadata", async () => {
    const response = await (
      await agentFor("admin")
    )
      .get("/api/data-transfer/export")
      .buffer()
      .parse(binaryParser);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/zip");
    expect(response.headers["content-disposition"]).toContain("nlistly-export-");
    const archive = response.body as Buffer;
    expect(archive.readUInt32LE(0)).toBe(0x04034b50);
    const compressedLength = archive.readUInt32LE(18);
    const nameLength = archive.readUInt16LE(26);
    const firstCsv = inflateRawSync(
      archive.subarray(30 + nameLength, 30 + nameLength + compressedLength)
    ).toString("utf8");
    expect(firstCsv).toContain("id,req");
    expect(firstCsv).toContain("1,REQ-1");
    expect(archive.includes(Buffer.from("manifest.csv"))).toBe(true);
    expect(archive.includes(Buffer.from("export_info.csv"))).toBe(true);
  });
});
