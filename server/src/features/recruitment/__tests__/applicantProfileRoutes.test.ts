import express, { type RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { ApplicantProfile, ApplicantProfileInput, EmployeeInput } from "@nlistly/shared";
import { applicantProfileRoutes } from "../applicantProfileRoutes.js";
import type { ApplicantProfileStore } from "../../../db/recruitment/applicantProfiles.js";
import { CapabilityError } from "../../capability/capabilityError.js";

const candidate: ApplicantProfile = {
  id: 11,
  firstName: "Ada",
  lastName: "Lovelace",
  employeeId: null,
  employeeName: null,
  applicationCount: 2,
};
const employee: EmployeeInput = {
  firstName: "Ada",
  lastName: "Lovelace",
  namecode: null,
  teamId: null,
  roleId: null,
  locationId: null,
};
function setup(access: "none" | "user" | "recruiter" | "manager" = "recruiter") {
  const store = {
    list: vi.fn(async () => [candidate]),
    get: vi.fn<ApplicantProfileStore["get"]>(async () => ({ ...candidate, applications: [] })),
    create: vi.fn(async (input: ApplicantProfileInput) => ({ ...candidate, ...input })),
    update: vi.fn<ApplicantProfileStore["update"]>(
      async (_id: number, input: ApplicantProfileInput) => ({ ...candidate, ...input })
    ),
    remove: vi.fn<ApplicantProfileStore["remove"]>(async () => "removed"),
    createOrLinkEmployee: vi.fn<ApplicantProfileStore["createOrLinkEmployee"]>(async () => ({
      status: "linked",
      candidate: { ...candidate, employeeId: 42, employeeName: "Ada Lovelace", applications: [] },
    })),
  } satisfies ApplicantProfileStore;
  const authenticate: RequestHandler = (req, res, next) => {
    if (access === "none") {
      res.sendStatus(401);
      return;
    }
    req.user = { uid: "actor" };
    next();
  };
  const candidates: RequestHandler = (_req, res, next) =>
    access === "user" ? void res.sendStatus(403) : next();
  const employees: RequestHandler = (_req, res, next) =>
    access !== "manager" ? void res.sendStatus(403) : next();
  const app = express();
  app.use(express.json());
  app.use(
    "/api/applicant-profiles",
    applicantProfileRoutes(store, authenticate, candidates, employees)
  );
  app.use(((error: Error, _req, res, _next) =>
    res.status(error instanceof CapabilityError ? error.status : 500).json({
      error: error.message,
      ...(error instanceof CapabilityError ? { code: error.code } : {}),
    })) as express.ErrorRequestHandler);
  return { client: request(app), store };
}

describe("applicant routes", () => {
  it.each([3, null, "legacy-department"])(
    "ignores retired applicant department metadata %j",
    async (orgUnitId) => {
      const { client, store } = setup();
      const input = { firstName: " Ada ", lastName: " Lovelace ", orgUnitId };
      await client.post("/api/applicant-profiles").send(input).expect(201);
      await client.patch("/api/applicant-profiles/11").send(input).expect(200);
      expect(store.create).toHaveBeenCalledWith(
        { firstName: "Ada", lastName: "Lovelace" },
        "actor"
      );
      expect(store.update).toHaveBeenCalledWith(
        11,
        { firstName: "Ada", lastName: "Lovelace" },
        "actor"
      );
    }
  );
  it("lists identities separately from employees and returns their application history", async () => {
    const { client, store } = setup();
    expect((await client.get("/api/applicant-profiles").expect(200)).body).toEqual([candidate]);
    expect((await client.get("/api/applicant-profiles/11").expect(200)).body).toEqual({
      ...candidate,
      applications: [],
    });
    expect(store.get).toHaveBeenCalledWith(11);
  });
  it.each(["none", "user"] as const)("blocks %s before any store access", async (access) => {
    const { client, store } = setup(access);
    for (const method of ["get", "post", "patch", "delete"] as const) {
      const path = method === "post" ? "/api/applicant-profiles" : "/api/applicant-profiles/11";
      await client[method](path)
        .send({ firstName: "Ada", lastName: "Lovelace" })
        .expect(access === "none" ? 401 : 403);
    }
    await client
      .post("/api/applicant-profiles/11/employee")
      .send({ employeeId: 42 })
      .expect(access === "none" ? 401 : 403);
    for (const fn of Object.values(store)) expect(fn).not.toHaveBeenCalled();
  });
  it("whitelists applicant names and never forwards staff or security fields", async () => {
    const { client, store } = setup();
    const injected = {
      firstName: " Ada ",
      lastName: " Lovelace ",
      employeeId: 99,
      employee: employee,
      securityRole: "admin",
      namecode: "admin",
      teamId: 1,
    };
    await client.post("/api/applicant-profiles").send(injected).expect(201);
    await client.patch("/api/applicant-profiles/11").send(injected).expect(200);
    expect(store.create).toHaveBeenCalledWith({ firstName: "Ada", lastName: "Lovelace" }, "actor");
    expect(store.update).toHaveBeenCalledWith(
      11,
      { firstName: "Ada", lastName: "Lovelace" },
      "actor"
    );
  });
  it.each([
    null,
    {},
    [],
    { firstName: "", lastName: "L" },
    { firstName: 1, lastName: "L" },
    { firstName: "A", lastName: "x".repeat(101) },
  ])("rejects invalid names %j", async (body) => {
    const { client, store } = setup();
    await client
      .post("/api/applicant-profiles")
      .send(body ?? {})
      .expect(400);
    await client
      .patch("/api/applicant-profiles/11")
      .send(body ?? {})
      .expect(400);
    expect(store.create).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
  });
  it.each(["0", "-1", "1.5", "1x", "9007199254740992"])("rejects unsafe ID %s", async (id) => {
    const { client, store } = setup("manager");
    await client.get(`/api/applicant-profiles/${id}`).expect(400);
    await client.patch(`/api/applicant-profiles/${id}`).send(candidate).expect(400);
    await client.delete(`/api/applicant-profiles/${id}`).expect(400);
    await client
      .post(`/api/applicant-profiles/${id}/employee`)
      .send({ employeeId: 42 })
      .expect(400);
    expect(store.get).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });
  it("returns 404 for a missing detail or update", async () => {
    const { client, store } = setup();
    store.get.mockResolvedValueOnce(undefined);
    store.update.mockResolvedValueOnce(undefined);
    await client.get("/api/applicant-profiles/11").expect(404);
    await client.patch("/api/applicant-profiles/11").send(candidate).expect(404);
  });
  it.each(["has_applications", "linked_employee", "not_found", "removed"] as const)(
    "maps deletion result %s",
    async (outcome) => {
      const { client, store } = setup();
      store.remove.mockResolvedValue(outcome);
      await client
        .delete("/api/applicant-profiles/11")
        .expect(outcome === "removed" ? 204 : outcome === "not_found" ? 404 : 409);
      expect(store.remove).toHaveBeenCalledWith(11, "actor");
    }
  );
  it("lets a recruiter manage identities but not create/link an employee", async () => {
    const { client, store } = setup();
    await client.post("/api/applicant-profiles/11/employee").send({ employeeId: 42 }).expect(403);
    await client.post("/api/applicant-profiles/11/employee").send({ employee }).expect(403);
    expect(store.createOrLinkEmployee).not.toHaveBeenCalled();
  });
  it("lets a manager explicitly link an existing employee by stable ID", async () => {
    const { client, store } = setup("manager");
    const result = await client
      .post("/api/applicant-profiles/11/employee")
      .send({ employeeId: 42 })
      .expect(200);
    expect(result.body).toMatchObject({ id: 11, employeeId: 42 });
    expect(store.createOrLinkEmployee).toHaveBeenCalledWith(11, { employeeId: 42 }, "actor");
  });
  it("forwards the active employee precondition for an existing employee link", async () => {
    const { client, store } = setup("manager");
    const input = { employeeId: 42, requireActiveEmployee: true };
    await client.post("/api/applicant-profiles/11/employee").send(input).expect(200);
    expect(store.createOrLinkEmployee).toHaveBeenCalledWith(11, input, "actor");
  });
  it("validates roleless employee input and rejects app-access injection", async () => {
    const { client, store } = setup("manager");
    await client
      .post("/api/applicant-profiles/11/employee")
      .send({ employee: { ...employee, securityRole: "admin", disabled: true, id: 100 } })
      .expect(400);
    expect(store.createOrLinkEmployee).not.toHaveBeenCalled();
    await client.post("/api/applicant-profiles/11/employee").send({ employee }).expect(200);
    expect(store.createOrLinkEmployee).toHaveBeenCalledWith(11, { employee }, "actor");
  });
  it.each([
    {},
    [],
    { employeeId: 0 },
    { employeeId: "42" },
    { employeeId: 9007199254740992 },
    { employeeId: 42, employee },
    { employeeId: 42, requireActiveEmployee: "true" },
    { employee, requireActiveEmployee: true },
    { employee: { ...employee, competencyId: -1 } },
    { employee: { firstName: "A" } },
  ])("rejects invalid employee union %j", async (body) => {
    const { client, store } = setup("manager");
    await client.post("/api/applicant-profiles/11/employee").send(body).expect(400);
    expect(store.createOrLinkEmployee).not.toHaveBeenCalled();
  });
  it.each(["not_found", "employee_not_found", "conflict", "invalid_employee"] as const)(
    "maps employee result %s",
    async (status) => {
      const { client, store } = setup("manager");
      store.createOrLinkEmployee.mockResolvedValue({ status });
      await client
        .post("/api/applicant-profiles/11/employee")
        .send({ employeeId: 42 })
        .expect(
          status === "not_found" || status === "employee_not_found"
            ? 404
            : status === "conflict"
              ? 409
              : 400
        );
    }
  );
});
