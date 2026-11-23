import express from "express";
import request from "supertest";
import { describe, it, expect, vi } from "vitest";
import { createNotificationRouter } from "../notificationRoutes.js";
import { defaultEvent, defaultTemplate } from "../settings.js";
import { EmailSettingConflict, EmailSettingForbidden } from "../settingsStore.js";
function setup() {
  const settings = {
    events: [defaultEvent("panel_assigned"), defaultEvent("screen_cvs")],
    template: defaultTemplate(),
  };
  const store = {
    read: vi.fn(async () => settings),
    saveEvent: vi.fn(async (_type, value) => ({ ...value, version: 2 })),
    saveTemplate: vi.fn(async (value) => ({ ...value, version: 2 })),
  };
  const app = express();
  app.use(express.json());
  app.use(
    createNotificationRouter({
      guards: [
        (req, res, next) =>
          req.get("X-Fixture-Admin") === "yes"
            ? next()
            : void res.status(403).json({ error: "Forbidden" }),
      ],
      writeGuards: [
        (req, res, next) =>
          req.get("X-Fixture-Write-Blocked")
            ? void res.status(403).json({ error: "Forbidden" })
            : next(),
      ],
      username: () => "fixture.admin",
      store,
      deliveries: { deliveries: async () => [] },
      services: {
        mode: "disabled",
        appUrl: "https://nlistly.example",
        getTimeZone: async () => "Australia/Adelaide",
        clock: () => new Date("2026-11-01Z"),
      },
    })
  );
  return { app, store, settings };
}
describe("injected administrator email routes", () => {
  it("applies supplied guards, keeps transport secrets out and previews only fictional content without sending", async () => {
    const f = setup();
    expect((await request(f.app).get("/api/admin/email/settings")).status).toBe(403);
    const response = await request(f.app)
      .get("/api/admin/email/settings")
      .set("X-Fixture-Admin", "yes");
    expect(response.body.timeZone).toBe("Australia/Adelaide");
    expect(response.body.mode).toBe("disabled");
    expect(response.text).not.toContain("clientSecret");
    const preview = await request(f.app)
      .post("/api/admin/email/preview")
      .set("X-Fixture-Admin", "yes")
      .send({ type: "panel_assigned" });
    expect(preview.status).toBe(200);
    expect(preview.body.text).toContain("Alex Example");
    expect(preview.body.html).not.toContain("<script");
    expect(
      (
        await request(f.app)
          .post("/api/admin/email/send")
          .set("X-Fixture-Admin", "yes")
          .send({ to: "anywhere@example.test" })
      ).status
    ).toBe(404);
  });
  it("versions/audits saves using injected actor, returns conflicts, and rejects bad event/cadence/headers", async () => {
    const f = setup();
    const path = "/api/admin/email/events/panel_assigned";
    const response = await request(f.app)
      .put(path)
      .set("X-Fixture-Admin", "yes")
      .send(f.settings.events[0]);
    expect(response.status).toBe(200);
    expect(f.store.saveEvent).toHaveBeenCalledWith(
      "panel_assigned",
      f.settings.events[0],
      "fixture.admin"
    );
    f.store.saveEvent.mockRejectedValueOnce(new EmailSettingConflict());
    expect(
      (await request(f.app).put(path).set("X-Fixture-Admin", "yes").send(f.settings.events[0]))
        .status
    ).toBe(409);
    expect(
      (
        await request(f.app)
          .put(path)
          .set("X-Fixture-Admin", "yes")
          .set("X-Fixture-Write-Blocked", "yes")
          .send(f.settings.events[0])
      ).status
    ).toBe(403);
    expect(
      (
        await request(f.app)
          .put(path)
          .set("X-Fixture-Admin", "yes")
          .send({ ...f.settings.events[0], subject: "x\r\nBcc:y" })
      ).status
    ).toBe(400);
    expect(
      (
        await request(f.app)
          .put("/api/admin/email/events/unknown")
          .set("X-Fixture-Admin", "yes")
          .send(f.settings.events[0])
      ).status
    ).toBe(400);
  });
  it.each(["event", "template"] as const)(
    "returns safe 403 for fresh %s store denial but never exposes arbitrary database errors",
    async (kind) => {
      const f = setup(),
        path =
          kind === "event" ? "/api/admin/email/events/panel_assigned" : "/api/admin/email/template";
      const method = kind === "event" ? f.store.saveEvent : f.store.saveTemplate;
      const body = kind === "event" ? f.settings.events[0] : f.settings.template;
      method.mockRejectedValueOnce(new EmailSettingForbidden());
      const denied = await request(f.app).put(path).set("X-Fixture-Admin", "yes").send(body);
      expect(denied.status).toBe(403);
      expect(denied.body).toEqual({
        error: "Administrator access is required to change email settings.",
      });
      method.mockRejectedValueOnce(
        Object.assign(new Error("SQL SELECT credential FROM private_fixture"), { status: 403 })
      );
      const failure = await request(f.app).put(path).set("X-Fixture-Admin", "yes").send(body);
      expect(failure.status).toBe(500);
      expect(failure.body).toEqual({ error: "Unable to process email settings. Try again." });
      expect(failure.text).not.toMatch(/SELECT|credential|private_fixture/);
    }
  );
});
