import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { Duplex } from "node:stream";
import session from "express-session";
import { expect, it, vi } from "vitest";
import {
  graduateEnrolmentAction,
  graduatePlacementAction,
  graduateUpcomingRotationsAction,
  type OrgScopeSnapshot,
} from "@nlistly/shared";
import { createEmployeeStore } from "../../db/people/employees.js";
import type { HomeActionStore } from "../../db/recruitment/homeActions.js";
import type { GraduateStore } from "../../db/graduates/store.js";
import { withOperationalScope } from "../../db/scope/operationalScope.js";
import { createApp } from "../../http/app.js";

// Use Node's HTTP parser and the real mounted app without binding a listener or
// logging in. Sessions are pre-seeded only in this test's injected memory store.
async function send(
  app: ReturnType<typeof createApp>,
  path: string,
  options: { sid?: string; body?: unknown; expectedActor?: number } = {}
) {
  const server = createServer(app);
  const chunks: Buffer[] = [];
  const wire = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      done();
    },
  });
  const payload = options.body === undefined ? "" : JSON.stringify(options.body);
  const headers = [
    `${options.body === undefined ? "GET" : "POST"} ${path} HTTP/1.1`,
    "Host: fixture.test",
    "Connection: close",
  ];
  if (options.sid) {
    const signature = createHmac("sha256", process.env.SESSION_SECRET!)
      .update(options.sid)
      .digest("base64")
      .replace(/=+$/u, "");
    headers.push(`Cookie: connect.sid=${encodeURIComponent(`s:${options.sid}.${signature}`)}`);
  }
  if (payload)
    headers.push("Content-Type: application/json", `Content-Length: ${Buffer.byteLength(payload)}`);
  if (options.expectedActor !== undefined)
    headers.push(`X-Expected-Employee-Id: ${options.expectedActor}`);
  try {
    const done = new Promise<void>((resolve, reject) => {
      wire.once("finish", resolve);
      wire.once("error", reject);
    });
    server.emit("connection", wire);
    wire.push(Buffer.from([...headers, "", payload].join("\r\n")));
    await done;
    const [raw, body] = Buffer.concat(chunks).toString("utf8").split("\r\n\r\n", 2);
    return {
      status: Number(raw!.split(" ")[1]),
      headers: raw!.toLowerCase(),
      body: /content-type: application\/json/i.test(raw!) ? (JSON.parse(body!) as unknown) : body,
    };
  } finally {
    wire.destroy();
  }
}

it("protects managed graduate commands and rejects the retired review API", async () => {
  const sessions = new session.MemoryStore();
  const roles = {
    coord: "user",
    staff: "user",
    manager: "manager",
    admin: "admin",
    induction: "induction",
    recruiter: "recruiter",
    disabled: null,
  } as const;
  for (const sid of Object.keys(roles)) {
    const cookie = new session.Cookie();
    cookie.maxAge = 60000;
    sessions.set(
      sid,
      Object.assign(
        { cookie },
        { passport: { user: { version: 1, provider: "ldap", profile: { uid: sid } } } }
      )
    );
  }
  const workspace = vi.fn<GraduateStore["workspace"]>(async () => ({
    canConfigureTemplates: false,
    graduates: [],
    templates: [],
    employees: [],
    teams: [],
    cohorts: [],
    departments: [],
  }));
  const run = vi.fn<GraduateStore["run"]>(async () => 5);
  const scope = (username: string): OrgScopeSnapshot => ({
    actorEmployeeId: 77,
    orgUnitIds: username === "manager" ? [3] : [],
    employeeIds: [77],
    isAdministrator: false,
    specialistAssignments:
      username === "coord" ? [{ role: "graduate", scope: "organisation", departmentIds: [] }] : [],
  });
  const authenticate = vi.fn();
  const reminder = {
    graduateId: 12,
    graduateName: "Ari Graduate",
    rotationId: 20,
    title: "Systems",
    startsOn: "2027-01-25",
  };
  const enrolment = { graduateId: 12, graduateName: "Ari Graduate", needs: ["programme" as const] };
  const items = vi.fn<HomeActionStore["items"]>(async (id) => {
    if (id === graduateEnrolmentAction.id) return { kind: id, items: [enrolment] };
    if (id === graduatePlacementAction.id || id === graduateUpcomingRotationsAction.id)
      return { kind: id, items: [reminder] };
    throw new Error(`Unexpected queue ${id}`);
  });
  const app = createApp({
    authenticate,
    employeeStore: {
      ...createEmployeeStore(),
      findByNamecode: async (username) => ({
        id: 77,
        firstName: "Fixture",
        lastName: "Employee",
        securityRole: roles[username as keyof typeof roles],
        themeScheme: "corporate",
        themeMode: "system",
      }),
    },
    homeActionStore: { items, compute: async () => ({ role: "none", actions: [] }) },
    sessionStore: sessions,
    roleLookup: async (username) => roles[username as keyof typeof roles],
    organisationStore: {
      scope: async (username) => scope(username),
      readSnapshot: async (username, action) => withOperationalScope(scope(username), action),
    },
    graduateStore: { workspace, run },
  });

  const denied = await send(app, "/api/graduates");
  expect(denied.status).toBe(401);
  expect(denied.headers).toContain("cache-control: no-store");
  for (const sid of ["staff", "disabled"])
    expect((await send(app, "/api/graduates", { sid })).status).toBe(403);
  expect(workspace).not.toHaveBeenCalled();
  expect((await send(app, "/api/graduates", { sid: "coord", expectedActor: 77 })).status).toBe(200);
  expect(workspace).toHaveBeenCalledExactlyOnceWith("coord", 77);

  const review = { kind: "review", rotationId: 5, rating: 4, comment: null };
  const enrol = { kind: "enrol", employeeId: 78 };
  for (const body of [undefined, review]) {
    expect(
      (await send(app, "/api/graduates/reviews", { sid: "staff", body, expectedActor: 77 })).status
    ).toBe(404);
  }
  expect((await send(app, "/api/graduates/commands", { sid: "staff", body: enrol })).status).toBe(
    403
  );
  expect((await send(app, "/api/graduates/commands", { sid: "coord", body: review })).status).toBe(
    400
  );
  expect(run).not.toHaveBeenCalled();
  expect(
    (await send(app, "/api/graduates/commands", { sid: "coord", body: enrol, expectedActor: 77 }))
      .status
  ).toBe(200);
  expect(run).toHaveBeenLastCalledWith("coord", { ...enrol, inductionCohortId: undefined }, 77);
  const replacement = {
    kind: "template",
    template: {
      orgUnitId: 3,
      enabled: true,
      name: "Engineering",
      steps: [{ title: "First", months: 6 }],
    },
    expectedActive: { id: 9, revision: 4 },
  };
  const hitsBeforeReplacement = run.mock.calls.length;
  expect(
    (
      await send(app, "/api/graduates/commands", {
        sid: "admin",
        expectedActor: 77,
        body: { ...replacement, expectedActive: { id: 9 } },
      })
    ).status
  ).toBe(400);
  expect(run).toHaveBeenCalledTimes(hitsBeforeReplacement);
  expect(
    (
      await send(app, "/api/graduates/commands", {
        sid: "admin",
        expectedActor: 77,
        body: replacement,
      })
    ).status
  ).toBe(200);
  expect(run).toHaveBeenLastCalledWith("admin", replacement, 77);
  const withdrawal = { kind: "withdraw", id: 5, reason: "Duplicate enrolment" };
  for (const [sid, expectedActor] of [
    ["staff", 77],
    ["coord", 78],
  ] as const)
    expect(
      (await send(app, "/api/graduates/commands", { sid, body: withdrawal, expectedActor })).status
    ).toBe(403);
  expect(run).toHaveBeenCalledTimes(hitsBeforeReplacement + 1);
  expect(
    (
      await send(app, "/api/graduates/commands", {
        sid: "coord",
        body: withdrawal,
        expectedActor: 77,
      })
    ).status
  ).toBe(200);
  expect(run).toHaveBeenLastCalledWith("coord", withdrawal, 77);
  const cohort = { kind: "assign-induction-cohort", id: 5, inductionCohortId: 12 };
  run.mockClear();
  for (const sid of ["staff", "disabled", "induction", "recruiter"])
    expect(
      (await send(app, "/api/graduates/commands", { sid, body: cohort, expectedActor: 77 })).status
    ).toBe(403);
  expect(
    (
      await send(app, "/api/graduates/commands", {
        sid: "coord",
        body: { ...cohort, inductionId: 123 },
        expectedActor: 77,
      })
    ).status
  ).toBe(400);
  expect(
    (await send(app, "/api/graduates/reviews", { sid: "coord", body: cohort, expectedActor: 77 }))
      .status
  ).toBe(404);
  expect(run).not.toHaveBeenCalled();
  for (const sid of ["coord", "manager", "admin"]) {
    const response = await send(app, "/api/graduates/commands", {
      sid,
      body: cohort,
      expectedActor: 77,
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: 5 });
    expect(run).toHaveBeenLastCalledWith(sid, cohort, 77);
  }
  expect(
    (await send(app, "/api/graduates/commands", { sid: "coord", body: cohort, expectedActor: 78 }))
      .status
  ).toBe(403);
  expect((await send(app, "/api/induction", { sid: "coord" })).status).toBe(403);
  for (const action of [
    graduateEnrolmentAction,
    graduatePlacementAction,
    graduateUpcomingRotationsAction,
  ]) {
    items.mockClear();
    const queue = `/api/home-actions/${action.id}/items`;
    for (const sid of ["staff", "disabled"])
      expect((await send(app, queue, { sid })).status).toBe(403);
    expect(items).not.toHaveBeenCalled();
    for (const [sid, context] of [
      ["coord", "visible"],
      ["admin", "mine"],
    ] as const) {
      const response = await send(app, `${queue}?context=${context}`, { sid });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        kind: action.id,
        items: [action.id === graduateEnrolmentAction.id ? enrolment : reminder],
      });
      expect(items).toHaveBeenLastCalledWith(action.id, 77, undefined, context);
    }
  }
  expect(authenticate).not.toHaveBeenCalled();
});
