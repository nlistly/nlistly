import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import request from "supertest";
import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { SecurityRole, FeedbackInput, UserFeedback } from "@nlistly/shared";
vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => false }));
const input: FeedbackInput = {
  submissionId: "4016f9cd-3056-4f9e-a686-3903bb163a54",
  notes: "Improve the menu",
  pagePath: "/employees",
  themeName: "dark",
  themeMode: "system",
  capturedAt: "2026-11-18T05:00:00.000Z",
};
const authenticate: RequestHandler = (req, _res, next) =>
  req.logIn({ uid: "feedback-author", authorizedByGroupSearch: true }, (error) =>
    next(error ?? undefined)
  );
async function client(role: SecurityRole | null) {
  let rows: UserFeedback[] = [];
  const store = {
    submit: vi.fn(async (value: FeedbackInput, _username: string) => {
      rows = [
        {
          ...value,
          id: 1,
          employeeId: 42,
          submitterName: "Verified Employee",
          createdAt: "2026-11-18T05:01:00.000Z",
        },
      ];
      return { status: "submitted" as const, id: 1 };
    }),
    list: vi.fn(async () => structuredClone(rows)),
    remove: vi.fn(async (_id: number, _username: string) => {
      rows = [];
      return "deleted" as const;
    }),
  };
  const app = createApp({
    organisationStore: delegatedSdgScopeFixture(),
    authenticate,
    roleLookup: async () => role,
    feedbackStore: store,
    employeeStore: { findByNamecode: async () => undefined } as unknown as EmployeeStore,
  });
  const agent = request.agent(app);
  await agent
    .post("/api/auth/login")
    .send({ username: "feedback-author", password: "fixture" })
    .expect(200);
  return { app, agent, store };
}
describe("user feedback HTTP boundary", () => {
  it.each(["user", "recruiter", "manager", "admin"] as const)(
    "lets %s submit but returns no private collection",
    async (role) => {
      const { agent, store } = await client(role);
      await agent.post("/api/feedback").send(input).expect(201, { id: 1 });
      expect(store.submit).toHaveBeenCalledWith(input, "feedback-author");
      if (role !== "admin") {
        await agent.get("/api/admin/feedback").expect(403);
        await agent.delete("/api/admin/feedback/1").expect(403);
        expect(store.list).not.toHaveBeenCalled();
        expect(store.remove).not.toHaveBeenCalled();
      }
    }
  );
  it("allows only administrators to read and delete submitted feedback", async () => {
    const { agent } = await client("admin");
    await agent.post("/api/feedback").send(input).expect(201);
    const listed = await agent.get("/api/admin/feedback").expect(200);
    expect(listed.body).toMatchObject([{ notes: input.notes, submitterName: "Verified Employee" }]);
    await agent.delete("/api/admin/feedback/1").expect(204);
    await agent.get("/api/admin/feedback").expect(200, []);
  });
  it("requires authentication and rejects roleless submissions", async () => {
    const { app, agent, store } = await client(null);
    await agent.post("/api/feedback").send(input).expect(403);
    await request(app).post("/api/feedback").send(input).expect(401);
    await request(app).get("/api/admin/feedback").expect(401);
    await request(app).delete("/api/admin/feedback/1").expect(401);
    expect(store.submit).not.toHaveBeenCalled();
  });
  it("rejects spoofed identity and invalid notes before persistence", async () => {
    const { agent, store } = await client("admin");
    for (const invalid of [
      { submitterName: "Spoofed" },
      { employeeId: 99 },
      { notes: "  " },
      { pagePath: "/?secret=x" },
      { themeName: "invalid" },
    ])
      await agent
        .post("/api/feedback")
        .send({ ...input, ...invalid })
        .expect(400);
    await agent.delete("/api/admin/feedback/nope").expect(400);
    expect(store.submit).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });
});
