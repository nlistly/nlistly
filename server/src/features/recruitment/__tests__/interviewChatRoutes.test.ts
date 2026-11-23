import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../../../http/app.js";
import { delegatedSdgScopeFixture } from "../../../__tests__/fixtures/organisationScope.js";
import type { EmployeeStore } from "../../../db/people/employees.js";
import type { InterviewChatStore } from "../../../db/recruitment/interviewChat.js";
import { CapabilityError } from "../../capability/capabilityError.js";
import { randomUUID } from "node:crypto";

vi.mock("../../../db/index.js", () => ({ db: undefined, checkDatabase: async () => true }));
vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));

const state = { messages: [], lastReadMessageId: 0, unreadCount: 0, canSend: true, hasMore: false };
function harness() {
  const store = {
    list: vi.fn<InterviewChatStore["list"]>(async () => state),
    send: vi.fn<InterviewChatStore["send"]>(),
    markRead: vi.fn<InterviewChatStore["markRead"]>(),
  };
  const options = { interviewChatStore: store };
  const app = createApp({
    ...options,
    organisationStore: delegatedSdgScopeFixture(),
    authenticate: (req, _res, next) =>
      req.logIn(
        { uid: "chat-user", memberOf: ["cn=nlistly-users"], authorizedByGroupSearch: true },
        next
      ),
    roleLookup: async () => "user",
    employeeStore: {
      findByNamecode: async () => ({
        id: 1,
        firstName: "Synthetic",
        lastName: "Panel",
        securityRole: "user",
      }),
    } as unknown as EmployeeStore,
  });
  return { app, store };
}

describe("private interview chat HTTP wiring", () => {
  it("mounts an authenticated incremental read using session identity and no-store", async () => {
    const { app, store } = harness();
    const agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    const result = await agent.get("/api/interviews/12/chat?after=0");
    expect(result.status).toBe(200);
    expect(result.body).toEqual(state);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(store.list).toHaveBeenCalledWith(12, "chat-user", 0);
  });

  it("blocks signed-out reads, sends and read markers before calling stores", async () => {
    const { app, store } = harness();
    await request(app).get("/api/interviews/12/chat").expect(401);
    for (const suffix of ["", "/read"])
      await request(app).post(`/api/interviews/12/chat${suffix}`).send({}).expect(401);
    expect(store.list).not.toHaveBeenCalled();
    expect(store.send).not.toHaveBeenCalled();
    expect(store.markRead).not.toHaveBeenCalled();
  });
  it.each(["0", "01", "12x", "1e2", "4294967296"])(
    "rejects noncanonical interview ID %s on GET/HEAD/POST",
    async (id) => {
      const { app, store } = harness(),
        agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username: "synthetic", password: "synthetic" })
        .expect(200);
      for (const method of ["get", "head", "post"] as const)
        await agent[method](`/api/interviews/${id}/chat`).expect(400);
      expect(store.list).not.toHaveBeenCalled();
      expect(store.send).not.toHaveBeenCalled();
    }
  );
  it.each([
    "after=-1",
    "after=01",
    "after=1e2",
    "after=1&after=2",
    "after[]=1",
    "employeeId=99",
    "interviewId=99",
  ])("rejects ambiguous/identity-changing cursor query %s", async (query) => {
    const { app, store } = harness(),
      agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    await agent.get(`/api/interviews/12/chat?${query}`).expect(400);
    expect(store.list).not.toHaveBeenCalled();
  });
  it.each([
    {},
    { body: " " },
    { body: "x".repeat(2001) },
    { body: 12 },
    { body: "\u0000" },
    { body: "x", employeeId: 99 },
    { body: "x", interviewId: 99 },
  ])("rejects invalid or impersonating message payload %j", async (fields) => {
    const { app, store } = harness(),
      agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    await agent
      .post("/api/interviews/12/chat")
      .send({ clientMessageId: randomUUID(), ...fields })
      .expect(400);
    expect(store.send).not.toHaveBeenCalled();
  });
  it("rejects cross-site and non-JSON writes, but sends with server-resolved identity", async () => {
    const { app, store } = harness(),
      agent = request.agent(app);
    await agent
      .post("/api/auth/login")
      .send({ username: "synthetic", password: "synthetic" })
      .expect(200);
    const payload = { body: "Follow up", clientMessageId: randomUUID() };
    await agent
      .post("/api/interviews/12/chat")
      .set("sec-fetch-site", "cross-site")
      .send(payload)
      .expect(403);
    await agent
      .post("/api/interviews/12/chat")
      .type("text")
      .send(JSON.stringify(payload))
      .expect(400);
    expect(store.send).not.toHaveBeenCalled();
    store.send.mockRejectedValueOnce(new CapabilityError(409, "chat_read_only", "Notes complete"));
    const refused = await agent.post("/api/interviews/12/chat").send(payload).expect(409);
    expect(refused.body.code).toBe("chat_read_only");
    expect(store.send).toHaveBeenCalledWith(12, "chat-user", payload);
  });
  it.each([{}, { messageId: 0 }, { messageId: "1" }, { messageId: 1, employeeId: 99 }])(
    "rejects an invalid/impersonating read marker %j",
    async (payload) => {
      const { app, store } = harness(),
        agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ username: "synthetic", password: "synthetic" })
        .expect(200);
      await agent.post("/api/interviews/12/chat/read").send(payload).expect(400);
      expect(store.markRead).not.toHaveBeenCalled();
    }
  );
});
