import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { RequestHandler } from "express";
import type { SecurityRole } from "@nlistly/shared";
import { createApp } from "../../http/app.js";
import { delegatedSdgScopeFixture } from "../../__tests__/fixtures/organisationScope.js";

import { defaultEvent, defaultTemplate, EVENT_TYPES } from "../settings.js";
import type { NotificationApplicationRoutes } from "../application.js";
vi.mock("../../db/index.js", () => ({ db: {}, checkDatabase: async () => true }));
function fixture(role: SecurityRole = "admin") {
  const store = {
    read: vi.fn(async () => ({
      events: EVENT_TYPES.map(defaultEvent),
      template: defaultTemplate(),
    })),
    saveEvent: vi.fn(async (_type, input) => input),
    saveTemplate: vi.fn(async (input) => input),
  };
  const deliveries = { deliveries: vi.fn(async () => []) };
  const authenticate: RequestHandler = (req, _res, next) =>
    req.logIn({ uid: "email-admin", authorizedByGroupSearch: true }, next);
  const notifications: NotificationApplicationRoutes = {
    store,
    deliveries,
    services: {
      mode: "disabled",
      appUrl: "https://example.test",
      getTimeZone: async () => "Australia/Adelaide",
      clock: () => new Date("2026-11-01T00:00:00Z"),
    },
  };
  const app = createApp({
    notifications,
    organisationStore: delegatedSdgScopeFixture(42),
    roleLookup: async () => role,
    authenticate,
    employeeStore: {
      findByNamecode: async () => ({
        id: 42,
        firstName: "Synthetic",
        lastName: "Admin",
        securityRole: role,
      }),
    } as never,
  });
  return { app, store, deliveries };
}
async function logged(f: ReturnType<typeof fixture>) {
  const agent = request.agent(f.app);
  await agent
    .post("/api/auth/login")
    .send({ username: "email-admin", password: "fictional" })
    .expect(200);
  return agent;
}
describe("mounted email administration authority and parser boundary", () => {
  it("refuses unauthenticated and non-administrator requests before parsing input or touching stores", async () => {
    const f = fixture();
    await request(f.app).get("/api/admin/email/settings").expect(401);
    await request(f.app)
      .post("/api/admin/email/preview")
      .set("Content-Type", "application/json")
      .send("{" + "x".repeat(300000))
      .expect(401);
    expect(f.store.read).not.toHaveBeenCalled();
    const other = fixture("manager"),
      agent = await logged(other);
    await agent.get("/api/admin/email/settings").expect(403);
    await agent
      .post("/api/admin/email/preview")
      .set("Content-Type", "application/json")
      .send("{" + "x".repeat(300000))
      .expect(403);
    expect(other.store.read).not.toHaveBeenCalled();
    expect(other.store.saveEvent).not.toHaveBeenCalled();
  });

  it("mounts real settings, fictional preview, delivery listing and audited event writes for an administrator", async () => {
    const f = fixture(),
      agent = await logged(f);
    const settings = await agent.get("/api/admin/email/settings").expect(200);
    expect(settings.body).toMatchObject({ mode: "disabled", timeZone: "Australia/Adelaide" });
    const preview = await agent
      .post("/api/admin/email/preview")
      .send({ type: "panel_assigned" })
      .expect(200);
    expect(preview.body.html).toContain("Alex Example");
    expect(preview.body.text).toContain("Fictional");
    await agent.get("/api/admin/email/deliveries").expect(200);
    expect(f.deliveries.deliveries).toHaveBeenCalledWith(50);
    const event = { ...defaultEvent("panel_assigned"), enabled: true };
    await agent.put("/api/admin/email/events/panel_assigned").send(event).expect(200);
    expect(f.store.saveEvent).toHaveBeenCalledWith("panel_assigned", event, "email-admin");
  });
  it("accepts a bounded logo payload above 100kb only on email, and refuses bodies above 256kb", async () => {
    const f = fixture(),
      agent = await logged(f);
    const bytes = Buffer.alloc(120000);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
    bytes.write("IHDR", 12);
    bytes.writeUInt32BE(1, 16);
    bytes.writeUInt32BE(1, 20);
    bytes.write("IEND", bytes.length - 8);
    const template = {
      ...defaultTemplate(),
      logo: { mime: "image/png", base64: bytes.toString("base64"), alt: "Synthetic logo" },
    };
    await agent.put("/api/admin/email/template").send(template).expect(200);
    expect(f.store.saveTemplate).toHaveBeenCalledWith(template, "email-admin");
    await agent
      .post("/api/admin/email/preview")
      .send({
        type: "panel_assigned",
        event: { ...defaultEvent("panel_assigned"), bodyHtml: "x".repeat(270000) },
      })
      .expect(413);
    await agent
      .put("/api/me/theme")
      .send({ scheme: "x".repeat(110000), mode: "dark" })
      .expect(413);
  });
});
